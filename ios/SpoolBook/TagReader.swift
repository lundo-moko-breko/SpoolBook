import CoreNFC
import Foundation

/// Reads and writes a spool's NFC chip ("runes").
///
/// Reading returns the chip's ID and kind, any NDEF records on it (OpenSpool,
/// OpenPrintTag, a SpoolBook link), and for NTAG / Ultralight chips the model
/// and the raw pages 4–31 (where the Anycubic ACE format lives).
///
/// Writing only goes to the chip the page asked for (`expectUid`), and only
/// what the page built: an NDEF message, or raw pages for the ACE format. It
/// never unlocks, clones or forges a maker's signed tag; a read-only chip is
/// refused.
final class TagReader: NSObject, NFCTagReaderSessionDelegate {
    static let shared = TagReader()
    private var session: NFCTagReaderSession?
    private var done: ((Result<[String: Any], Error>) -> Void)?
    private var job: WriteJob?

    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ s: String) { errorDescription = s }
    }

    /// What to write. `ndef` is an NDEF message (records only); `pages` is raw
    /// data written from `startPage`, 4 bytes per page.
    struct WriteJob {
        var expectUid: String?
        var ndef: Data?
        var startPage: Int = 4
        var pages: Data?
    }

    func read(_ done: @escaping (Result<[String: Any], Error>) -> Void) {
        start(nil, message: "Hold the top of your iPhone against the spool's chip (usually on the side of the spool).", done)
    }

    func write(_ job: WriteJob, _ done: @escaping (Result<[String: Any], Error>) -> Void) {
        guard job.ndef != nil || job.pages != nil else { return done(.failure(Failure("Nothing to write."))) }
        start(job, message: "Hold the sticker to the top of your iPhone to write it.", done)
    }

    private func start(_ job: WriteJob?, message: String, _ done: @escaping (Result<[String: Any], Error>) -> Void) {
        guard NFCTagReaderSession.readingAvailable else {
            return done(.failure(Failure("This device can't read NFC chips.")))
        }
        self.done = done
        self.job = job
        session = NFCTagReaderSession(pollingOption: [.iso14443, .iso15693], delegate: self, queue: nil)
        session?.alertMessage = message
        session?.begin()
    }

    private func finish(_ r: Result<[String: Any], Error>) {
        let d = done
        done = nil
        job = nil
        DispatchQueue.main.async { d?(r) }
    }

    private func fail(_ session: NFCTagReaderSession, _ message: String) {
        session.invalidate(errorMessage: message)
        finish(.failure(Failure(message)))
    }

    func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

    func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
        if let e = error as? NFCReaderError, e.code == .readerSessionInvalidationErrorUserCanceled || e.code == .readerSessionInvalidationErrorFirstNDEFTagRead {
            finish(.success(["cancelled": true]))
        } else {
            finish(.failure(error))
        }
        self.session = nil
    }

    func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
        guard let tag = tags.first else { return }
        session.connect(to: tag) { error in
            if let error {
                session.invalidate(errorMessage: "Couldn't reach that chip. Hold still and try again.")
                return self.finish(.failure(error))
            }
            var out: [String: Any] = [:]
            let ndef: NFCNDEFTag?
            var mifare: NFCMiFareTag?
            switch tag {
            case .miFare(let t):
                out["uid"] = t.identifier.hex
                out["kind"] = Self.family(t.mifareFamily)
                ndef = t
                // iOS reports Ultralight C clones (like Anycubic's ACE tags) as .unknown: try raw page reads on those too.
                if t.mifareFamily == .ultralight || t.mifareFamily == .unknown { mifare = t }
            case .iso15693(let t):
                out["uid"] = t.identifier.hex
                out["kind"] = "ISO 15693 (NFC-V)"
                ndef = t
            case .iso7816(let t):
                out["uid"] = t.identifier.hex
                out["kind"] = "ISO 7816"
                ndef = t
            case .feliCa(let t):
                out["uid"] = t.currentIDm.hex
                out["kind"] = "FeliCa"
                ndef = t
            @unknown default:
                ndef = nil
            }
            if let job = self.job {
                if let want = job.expectUid, let uid = out["uid"] as? String, want.caseInsensitiveCompare(uid) != .orderedSame {
                    return self.fail(session, "That's a different chip from the one you read. Use the same sticker.")
                }
                self.model(mifare) { model in
                    if let model { out["model"] = model }
                    self.write(job, session: session, ndef: ndef, mifare: mifare, out: out)
                }
                return
            }
            self.model(mifare) { model in
                if let model { out["model"] = model }
                self.readPages(mifare) { pages, pagesError in
                    if let pages { out["pages"] = pages.base64EncodedString() }
                    out["pagesRead"] = (pages?.count ?? 0) / 4
                    if let pagesError { out["pagesError"] = pagesError }
                    self.readNdef(session, ndef: ndef, out: out)
                }
            }
        }
    }

    // ---- reading ----

    private func debugLogStep(_ cmd: String, page: Int?, error: Error) {
        #if DEBUG
        let whereDesc = page.map { "page \($0)" } ?? "chip"
        print("[SpoolBook.NFC] cmd=\(cmd) \(whereDesc) failed: \(type(of: error))")
        #endif
    }

    private func readNdef(_ session: NFCTagReaderSession, ndef: NFCNDEFTag?, out: [String: Any]) {
        var out = out
        guard let ndef else {
            session.alertMessage = "Read."
            session.invalidate()
            return finish(.success(out))
        }
        ndef.queryNDEFStatus { status, capacity, error in
            if let error { self.debugLogStep("QUERY_NDEF", page: nil, error: error) }
            if capacity > 0 { out["capacity"] = capacity }
            out["writable"] = status == .readWrite
            guard status != .notSupported else {
                session.alertMessage = "Read the chip's ID."
                session.invalidate()
                return self.finish(.success(out))
            }
            ndef.readNDEF { message, readErr in
                if let readErr { self.debugLogStep("READ_NDEF", page: nil, error: readErr) }
                out["records"] = (message?.records ?? []).map(Self.record)
                session.alertMessage = "Read."
                session.invalidate()
                self.finish(.success(out))
            }
        }
    }

    /// NTAG213/215/216 answer GET_VERSION with their size; Ultralight C doesn't.
    private func model(_ t: NFCMiFareTag?, _ done: @escaping (String?) -> Void) {
        guard let t else { return done(nil) }
        t.sendMiFareCommand(commandPacket: Data([0x60])) { data, error in
            if let error {
                self.debugLogStep("GET_VERSION", page: nil, error: error)
                return done(nil)
            }
            guard data.count >= 7, data[2] == 0x04 else { return done(nil) }
            switch data[6] {
            case 0x0F: done("NTAG213")
            case 0x11: done("NTAG215")
            case 0x13: done("NTAG216")
            default: done(nil)
            }
        }
    }

    /// Pages 4–31, four at a time (READ returns 16 bytes), with 1 retry per group.
    /// Keeps any pages that did arrive and reports a short `pagesError` on failure.
    private func readPages(_ t: NFCMiFareTag?, _ done: @escaping (Data?, String?) -> Void) {
        guard let t else { return done(nil, nil) }
        var all = Data()
        func next(_ page: Int, attempt: Int) {
            guard page <= 28 else { return done(all, nil) }
            t.sendMiFareCommand(commandPacket: Data([0x30, UInt8(page)])) { data, error in
                if error == nil, data.count >= 16 {
                    all.append(data.prefix(16))
                    return next(page + 4, attempt: 0)
                }
                if let error { self.debugLogStep("READ", page: page, error: error) }
                if attempt < 1 {
                    return next(page, attempt: attempt + 1)
                }
                let reason = error.map { "\(type(of: $0))" } ?? "short read (\(data.count) bytes)"
                done(all.isEmpty ? nil : all, "page \(page): \(reason)")
            }
        }
        next(4, attempt: 0)
    }

    // ---- writing ----

    private func write(_ job: WriteJob, session: NFCTagReaderSession, ndef: NFCNDEFTag?, mifare: NFCMiFareTag?, out: [String: Any]) {
        if let pages = job.pages {
            guard let t = mifare else { return fail(session, "This chip can't take that format. Use an NTAG sticker.") }
            return writePages(t, start: job.startPage, data: pages) { error in
                if let error { return self.fail(session, "Writing stopped part way: \(error.localizedDescription). Try again.") }
                session.alertMessage = "Written."
                session.invalidate()
                self.finish(.success(out))
            }
        }
        guard let ndef, let bytes = job.ndef, let message = NFCNDEFMessage(data: bytes) else {
            return fail(session, "This chip can't hold NFC records.")
        }
        ndef.queryNDEFStatus { status, capacity, _ in
            switch status {
            case .readOnly: return self.fail(session, "This chip is locked, so it can't be written.")
            case .notSupported: return self.fail(session, "This chip isn't set up for NFC records.")
            default: break
            }
            if capacity > 0, message.length > capacity {
                return self.fail(session, "This chip holds \(capacity) bytes; this needs \(message.length).")
            }
            ndef.writeNDEF(message) { error in
                if let error { return self.fail(session, "Couldn't write: \(error.localizedDescription)") }
                session.alertMessage = "Written."
                session.invalidate()
                self.finish(.success(out))
            }
        }
    }

    /// WRITE (0xA2) one 4-byte page at a time.
    private func writePages(_ t: NFCMiFareTag, start: Int, data: Data, _ done: @escaping (Error?) -> Void) {
        let count = (data.count + 3) / 4
        func next(_ i: Int) {
            guard i < count else { return done(nil) }
            var chunk = Data(data[data.startIndex + i * 4 ..< min(data.startIndex + i * 4 + 4, data.endIndex)])
            while chunk.count < 4 { chunk.append(0) }
            t.sendMiFareCommand(commandPacket: Data([0xA2, UInt8(start + i)]) + chunk) { _, error in
                if let error { return done(error) }
                next(i + 1)
            }
        }
        next(0)
    }

    private static func record(_ r: NFCNDEFPayload) -> [String: Any] {
        var d: [String: Any] = [
            "tnf": Int(r.typeNameFormat.rawValue),
            "type": String(decoding: r.type, as: UTF8.self),
            "payload": r.payload.base64EncodedString(),
        ]
        if let uri = r.wellKnownTypeURIPayload() { d["uri"] = uri.absoluteString }
        if let text = r.wellKnownTypeTextPayload().0 { d["text"] = text }
        return d
    }

    private static func family(_ f: NFCMiFareFamily) -> String {
        switch f {
        case .ultralight: return "NTAG / MIFARE Ultralight"
        case .plus: return "MIFARE Plus"
        case .desfire: return "MIFARE DESFire"
        default: return "MIFARE"
        }
    }
}

private extension Data {
    var hex: String { map { String(format: "%02X", $0) }.joined() }
}
