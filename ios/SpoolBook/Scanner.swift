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

    /// Everything currently in view, codes sorted closest to the center of `roi` first.
    static func reading(_ items: [RecognizedItem], centerHint: CGPoint? = nil) -> Reading {
        var barcodeItems: [(text: String, format: String, distSq: CGFloat)] = []
        var textItems: [(lines: [String], minY: CGFloat)] = []
        for item in items {
            switch item {
            case .barcode(let b):
                guard let text = b.payloadStringValue, !barcodeItems.contains(where: { $0.text == text }) else { continue }
                let dist: CGFloat
                if let center = centerHint {
                    let mid = CGPoint(x: (b.bounds.topLeft.x + b.bounds.bottomRight.x) / 2, y: (b.bounds.topLeft.y + b.bounds.bottomRight.y) / 2)
                    let dx = mid.x - center.x
                    let dy = mid.y - center.y
                    dist = dx * dx + dy * dy
                } else {
                    dist = 0
                }
                barcodeItems.append((text, b.observation.symbology.rawValue, dist))
            case .text(let t):
                let ls = t.transcript.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                if !ls.isEmpty { textItems.append((ls, min(t.bounds.topLeft.y, t.bounds.topRight.y))) }
            @unknown default:
                break
            }
        }
        let sortedCodes = barcodeItems.sorted { $0.distSq < $1.distSq }.map { (text: $0.text, format: $0.format) }
        // Top to bottom, as printed, is how the label reader on the computer returns lines too.
        let sortedLines = textItems.sorted { $0.minY < $1.minY }.flatMap(\.lines)
        return Reading(codes: sortedCodes, lines: sortedLines)
    }
}

/// Matches `.scan-aim` on the web: dimmed outside, clear rounded window, four corner ticks.
private struct ScanBoxOverlay: View {
    let box: CGRect
    let locked: Bool

    var body: some View {
        let aimColor = locked ? Color(red: 0.24, green: 0.86, blue: 0.52) : Color.white
        let borderColor = locked ? aimColor : Color.white.opacity(0.35)
        Canvas { ctx, size in
            var full = Path()
            full.addRect(CGRect(origin: .zero, size: size))
            let hole = Path(roundedRect: box, cornerRadius: 12, style: .continuous)
            full.addPath(hole)
            ctx.fill(full, with: .color(Color.black.opacity(0.42)), style: FillStyle(eoFill: true))
            ctx.stroke(hole, with: .color(borderColor), lineWidth: 1)

            let arm = min(28, box.width / 3, box.height / 3)
            let l = box.minX, t = box.minY, r = box.maxX, b = box.maxY
            var corners = Path()
            corners.move(to: CGPoint(x: l, y: t + arm))
            corners.addLine(to: CGPoint(x: l, y: t))
            corners.addLine(to: CGPoint(x: l + arm, y: t))

            corners.move(to: CGPoint(x: r - arm, y: t))
            corners.addLine(to: CGPoint(x: r, y: t))
            corners.addLine(to: CGPoint(x: r, y: t + arm))

            corners.move(to: CGPoint(x: l, y: b - arm))
            corners.addLine(to: CGPoint(x: l, y: b))
            corners.addLine(to: CGPoint(x: l + arm, y: b))

            corners.move(to: CGPoint(x: r - arm, y: b))
            corners.addLine(to: CGPoint(x: r, y: b))
            corners.addLine(to: CGPoint(x: r, y: b - arm))
            ctx.stroke(corners, with: .color(aimColor), style: StrokeStyle(lineWidth: 4, lineCap: .round))
        }
        .allowsHitTesting(false)
    }
}

struct DataScannerView: UIViewControllerRepresentable {
    var mode: ScanMode
    var regionOfInterest: CGRect?
    var onChange: ([RecognizedItem]) -> Void
    var onTap: (RecognizedItem) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let types: Set<DataScannerViewController.RecognizedDataType>
        if mode == .qr {
            types = [.barcode(symbologies: [.qr])]
        } else {
            // Always enable both barcode and text so switching Barcode <-> Label never restarts the camera.
            types = [.barcode(), .text()]
        }
        let vc = DataScannerViewController(
            recognizedDataTypes: types,
            qualityLevel: .accurate,
            recognizesMultipleItems: true,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: mode != .codes,
            isHighlightingEnabled: true
        )
        vc.regionOfInterest = regionOfInterest
        vc.delegate = context.coordinator
        DispatchQueue.main.async { try? vc.startScanning() }
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {
        context.coordinator.parent = self
        // Keep regionOfInterest in step with layout, rotation, and mode switches without restarting scanning.
        if vc.regionOfInterest != regionOfInterest {
            vc.regionOfInterest = regionOfInterest
        }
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

/// Active fold division frames when running on a folding display (iOS 27.1+).
private func activeFoldDivisions(from geo: GeometryProxy) -> [CGRect] {
    #if compiler(>=6.2)
    if #available(iOS 27.1, *) {
        return geo.reservedRegions(kind: .division).map(\.frame)
    }
    #endif
    return []
}

/// The live scanner above the page. Offers a Barcode / Label switch at the bottom:
/// Barcode sends each code in the box once; Label never sends a code by itself and
/// sends one `kind: "label"` event when the user taps "Read this label".
struct ScannerPanel: View {
    @EnvironmentObject var bridge: Bridge
    let mode: ScanMode
    @State private var activeMode: ScanMode
    @State private var items: [RecognizedItem] = []
    @State private var memory = LabelMemory()
    /// Codes in view now, and when each was last seen: a code counts again only after it has left the picture.
    @State private var inView: [String: Date] = [:]
    @State private var last: String?
    @State private var lockFlash = false
    @State private var bottomBarHeight: CGFloat = 64

    init(mode: ScanMode) {
        self.mode = mode
        _activeMode = State(initialValue: mode == .label ? .label : .codes)
    }

    var body: some View {
        GeometryReader { geo in
            let usable = ScanBox.usableRectAvoidingDivisions(
                in: CGRect(origin: .zero, size: geo.size),
                divisions: activeFoldDivisions(from: geo)
            )
            let box = ScanBox.viewRect(
                viewSize: geo.size,
                mode: activeMode,
                topReserve: usable.minY,
                bottomReserve: max(bottomBarHeight, geo.size.height - usable.maxY),
                leadingInset: usable.minX,
                trailingInset: geo.size.width - usable.maxX
            )

            ZStack(alignment: .bottom) {
                DataScannerView(
                    mode: activeMode,
                    regionOfInterest: box,
                    onChange: { all in changed(all, box: box) },
                    onTap: { item in tapped(item, box: box) }
                )
                ScanBoxOverlay(box: box, locked: lockFlash)

                VStack(spacing: 8) {
                    if activeMode == .label {
                        let reading = Scanner.reading(items, centerHint: CGPoint(x: box.midX, y: box.midY))
                        let hasContent = !reading.codes.isEmpty || !reading.lines.isEmpty
                        HStack(spacing: 10) {
                            if !Scanner.available {
                                Text("Text reader unavailable")
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.85))
                            } else if !hasContent {
                                Text("Point at a label")
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.85))
                            }
                            Spacer()
                            Button {
                                guard hasContent else { return }
                                bridge.send(memory.merged(now: Date()), kind: "label")
                                bridge.haptic("tap")
                            } label: {
                                Label("Read this label", systemImage: "text.viewfinder")
                            }
                            .buttonStyle(.borderedProminent)
                            .disabled(!hasContent)
                        }
                    }

                    HStack(spacing: 10) {
                        Picker("Scan mode", selection: $activeMode) {
                            Text("Barcode").tag(ScanMode.codes)
                            Text("Label").tag(ScanMode.label)
                        }
                        .pickerStyle(.segmented)
                        .frame(maxWidth: 160)

                        if ServerStore.servers().count >= 2 {
                            Text(ServerStore.displayName(for: ServerStore.activeServer()))
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(.ultraThinMaterial, in: Capsule())
                        }
                        if activeMode == .codes, let last {
                            Text(last).font(.footnote.monospaced()).lineLimit(1).padding(.horizontal, 10).padding(.vertical, 6)
                                .background(.ultraThinMaterial, in: Capsule())
                        }
                        Spacer()
                        Button {
                            bridge.stopPanel()
                        } label: {
                            Image(systemName: "xmark").padding(4)
                        }
                        .buttonStyle(.bordered)
                        .tint(.white)
                        .accessibilityLabel("Stop scanning")
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .frame(maxWidth: usable.width)
                .background(Color.black.opacity(0.55))
                .background(
                    GeometryReader { barGeo in
                        Color.clear.preference(key: BottomBarHeightKey.self, value: barGeo.size.height)
                    }
                )
                .position(x: usable.midX, y: geo.size.height - bottomBarHeight / 2)
            }
            .onPreferenceChange(BottomBarHeightKey.self) { h in
                if h > 0, abs(h - bottomBarHeight) > 0.5 { bottomBarHeight = h }
            }
        }
        .background(.black)
        .clipped()
        .onChange(of: mode) { _, next in
            let normalized: ScanMode = next == .label ? .label : .codes
            if normalized != activeMode { activeMode = normalized }
        }
        .onChange(of: activeMode) { _, next in
            // The panel is taller for a label.
            if bridge.panel != nil { bridge.panel = next }
            items = []
            memory.clear()
            inView = [:]
            last = nil
        }
    }

    private func changed(_ all: [RecognizedItem], box: CGRect) {
        items = all
        memory.add(Scanner.reading(all, centerHint: CGPoint(x: box.midX, y: box.midY)), now: Date())
        // In Label mode no code is ever sent by itself.
        guard activeMode == .codes else { return }
        let now = Date()
        let reading = Scanner.reading(all, centerHint: CGPoint(x: box.midX, y: box.midY))
        inView = inView.filter { now.timeIntervalSince($0.value) < 10 }
        guard let code = reading.codes.first else { return }
        let seen = inView[code.text]
        inView[code.text] = now
        if let seen, now.timeIntervalSince(seen) < 2.5 { return }
        last = code.text
        lockFlash = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { lockFlash = false }
        bridge.haptic("success")
        bridge.send(Reading(codes: [code], lines: reading.lines), kind: "code")
    }

    private func tapped(_ item: RecognizedItem, box: CGRect) {
        guard activeMode == .codes else { return }
        let reading = Scanner.reading([item], centerHint: CGPoint(x: box.midX, y: box.midY))
        if let code = reading.codes.first {
            last = code.text
            bridge.send(Reading(codes: [code], lines: Scanner.reading(items).lines), kind: "code")
            bridge.haptic("tap")
        }
    }
}

private struct BottomBarHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// A full-screen scanner for one answer: the pairing QR, or one label.
struct OneShotScanner: View {
    @EnvironmentObject var bridge: Bridge
    @Environment(\.dismiss) private var dismiss
    let request: OneShotRequest
    @State private var items: [RecognizedItem] = []
    @State private var memory = LabelMemory()
    @State private var answered = false
    @State private var bottomBarHeight: CGFloat = 80

    var body: some View {
        GeometryReader { geo in
            let usable = ScanBox.usableRectAvoidingDivisions(
                in: CGRect(origin: .zero, size: geo.size),
                divisions: activeFoldDivisions(from: geo)
            )
            let box = ScanBox.viewRect(
                viewSize: geo.size,
                mode: request.mode,
                topReserve: usable.minY,
                bottomReserve: max(bottomBarHeight, geo.size.height - usable.maxY),
                leadingInset: usable.minX,
                trailingInset: geo.size.width - usable.maxX
            )

            ZStack(alignment: .bottom) {
                if Scanner.available {
                    DataScannerView(
                        mode: request.mode,
                        regionOfInterest: box,
                        onChange: { all in changed(all, box: box) },
                        onTap: { _ in
                            let r = memory.merged(now: Date())
                            if !r.codes.isEmpty || !r.lines.isEmpty { finish(r) }
                        }
                    )
                    ScanBoxOverlay(box: box, locked: answered)
                } else {
                    Text(Scanner.unavailableReason).padding().foregroundStyle(.white)
                }

                let currentReading = Scanner.reading(items, centerHint: CGPoint(x: box.midX, y: box.midY))
                let hasContent = !currentReading.codes.isEmpty || !currentReading.lines.isEmpty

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
                        Button("Use what's in view") { finish(memory.merged(now: Date())) }
                            .buttonStyle(.borderedProminent)
                            .disabled(!hasContent)
                    }
                }
                .padding()
                .frame(maxWidth: usable.width)
                .background(
                    GeometryReader { barGeo in
                        Color.clear.preference(key: BottomBarHeightKey.self, value: barGeo.size.height)
                    }
                )
                .position(x: usable.midX, y: geo.size.height - bottomBarHeight / 2)
            }
            .onPreferenceChange(BottomBarHeightKey.self) { h in
                if h > 0, abs(h - bottomBarHeight) > 0.5 { bottomBarHeight = h }
            }
        }
        .background(Color.black.ignoresSafeArea())
    }

    private func changed(_ all: [RecognizedItem], box: CGRect) {
        items = all
        memory.add(Scanner.reading(all, centerHint: CGPoint(x: box.midX, y: box.midY)), now: Date())
        // A QR code is the whole answer.
        if request.mode == .qr, let code = Scanner.reading(all, centerHint: CGPoint(x: box.midX, y: box.midY)).codes.first {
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
