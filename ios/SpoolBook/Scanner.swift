import SwiftUI
import VisionKit

/// The phone's own live scanner (VisionKit): the engine behind the Camera app's
/// code reading and Live Text. Reads barcodes and printed text at the same time.
enum Scanner {
    @MainActor static var available: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }
    @MainActor static var unavailableReason: String {
        DataScannerViewController.isSupported
            ? "SpoolBook isn't allowed to use the camera. Allow it in Settings › SpoolBook."
            : "This iPhone or iPad can't run the live scanner (it needs an A12 chip or newer)."
    }

    /// Everything currently in view, codes first.
    static func reading(_ items: [RecognizedItem]) -> Reading {
        var codes: [(String, String)] = []
        var lines: [String] = []
        for item in items {
            switch item {
            case .barcode(let b):
                if let text = b.payloadStringValue, !codes.contains(where: { $0.0 == text }) {
                    codes.append((text, b.observation.symbology.rawValue))
                }
            case .text(let t):
                lines += t.transcript.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            @unknown default:
                break
            }
        }
        // Top to bottom, as printed, is how the label reader on the computer returns lines too.
        return Reading(codes: codes.map { (text: $0.0, format: $0.1) }, lines: lines)
    }
}

struct DataScannerView: UIViewControllerRepresentable {
    var mode: ScanMode
    var onChange: ([RecognizedItem]) -> Void
    var onTap: (RecognizedItem) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        var types: Set<DataScannerViewController.RecognizedDataType> = [.barcode()]
        if mode != .qr { types.insert(.text()) }
        if mode == .qr { types = [.barcode(symbologies: [.qr])] }
        let vc = DataScannerViewController(
            recognizedDataTypes: types,
            qualityLevel: .accurate,
            recognizesMultipleItems: true,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: mode != .codes,
            isHighlightingEnabled: true
        )
        vc.delegate = context.coordinator
        DispatchQueue.main.async { try? vc.startScanning() }
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {
        context.coordinator.parent = self
    }

    static func dismantleUIViewController(_ vc: DataScannerViewController, coordinator: Coordinator) {
        vc.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var parent: DataScannerView
        init(_ parent: DataScannerView) { self.parent = parent }
        func dataScanner(_ s: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) { parent.onChange(allItems) }
        func dataScanner(_ s: DataScannerViewController, didUpdate updated: [RecognizedItem], allItems: [RecognizedItem]) { parent.onChange(allItems) }
        func dataScanner(_ s: DataScannerViewController, didRemove removed: [RecognizedItem], allItems: [RecognizedItem]) { parent.onChange(allItems) }
        func dataScanner(_ s: DataScannerViewController, didTapOn item: RecognizedItem) { parent.onTap(item) }
    }
}

/// The live scanner above the page. Each code that comes into view goes to the
/// page once (with the text around it, so the page can work out what the box is);
/// Read the label sends everything in view.
struct ScannerPanel: View {
    @EnvironmentObject var bridge: Bridge
    let mode: ScanMode
    @State private var items: [RecognizedItem] = []
    /// Codes in view now, and when each was last seen: a code counts again only after it has left the picture.
    @State private var inView: [String: Date] = [:]
    @State private var last: String?

    var body: some View {
        ZStack(alignment: .bottom) {
            DataScannerView(mode: mode, onChange: changed, onTap: tapped)
            HStack(spacing: 10) {
                if ServerStore.servers().count >= 2 {
                    Text(ServerStore.displayName(for: ServerStore.activeServer()))
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(.ultraThinMaterial, in: Capsule())
                }
                if let last {
                    Text(last).font(.footnote.monospaced()).lineLimit(1).padding(.horizontal, 10).padding(.vertical, 6)
                        .background(.ultraThinMaterial, in: Capsule())
                }
                Spacer()
                Button {
                    bridge.send(Scanner.reading(items), kind: "label")
                    bridge.haptic("tap")
                } label: {
                    Label("Read the label", systemImage: "text.viewfinder")
                }
                .buttonStyle(.borderedProminent)
                Button {
                    bridge.stopPanel()
                } label: {
                    Image(systemName: "xmark").padding(4)
                }
                .buttonStyle(.bordered)
                .tint(.white)
                .accessibilityLabel("Stop scanning")
            }
            .padding(10)
        }
        .background(.black)
        .clipped()
    }

    private func changed(_ all: [RecognizedItem]) {
        items = all
        let now = Date()
        let reading = Scanner.reading(all)
        for code in reading.codes {
            let seen = inView[code.text]
            inView[code.text] = now
            if let seen, now.timeIntervalSince(seen) < 2.5 { continue }
            last = code.text
            bridge.haptic("success")
            bridge.send(Reading(codes: [code], lines: reading.lines), kind: "code")
        }
        inView = inView.filter { now.timeIntervalSince($0.value) < 10 }
    }

    private func tapped(_ item: RecognizedItem) {
        let reading = Scanner.reading([item])
        if let code = reading.codes.first {
            last = code.text
            bridge.send(Reading(codes: [code], lines: Scanner.reading(items).lines), kind: "code")
        } else {
            bridge.send(Scanner.reading(items), kind: "label")
        }
        bridge.haptic("tap")
    }
}

/// A full-screen scanner for one answer: the pairing QR, or one label.
struct OneShotScanner: View {
    @EnvironmentObject var bridge: Bridge
    @Environment(\.dismiss) private var dismiss
    let request: OneShotRequest
    @State private var items: [RecognizedItem] = []
    @State private var answered = false

    var body: some View {
        ZStack(alignment: .bottom) {
            if Scanner.available {
                DataScannerView(mode: request.mode, onChange: changed, onTap: { _ in finish(Scanner.reading(items)) })
                    .ignoresSafeArea()
            } else {
                Text(Scanner.unavailableReason).padding().foregroundStyle(.white)
            }
            HStack {
                Button("Cancel") { finish(nil) }.buttonStyle(.bordered).tint(.white)
                Spacer()
                if request.mode == .label, ServerStore.servers().count >= 2 {
                    Text(ServerStore.displayName(for: ServerStore.activeServer()))
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(.ultraThinMaterial, in: Capsule())
                }
                Spacer()
                if request.mode == .label {
                    Button("Use what's in view") { finish(Scanner.reading(items)) }.buttonStyle(.borderedProminent)
                }
            }
            .padding()
        }
        .background(.black)
    }

    private func changed(_ all: [RecognizedItem]) {
        items = all
        // A QR code is the whole answer.
        if request.mode == .qr, let code = Scanner.reading(all).codes.first {
            finish(Reading(codes: [code], lines: []))
        }
    }

    private func finish(_ r: Reading?) {
        guard !answered else { return }
        answered = true
        request.done(r)
        bridge.oneShot = nil
        dismiss()
    }
}
