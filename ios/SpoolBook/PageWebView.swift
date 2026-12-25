import SwiftUI
import WebKit

/// A web view that shows a whole page of SpoolBook and reports the color at its top,
/// so the screen edges around it can match.
final class PageWebView: WKWebView {
    var onEdgeColor: ((EdgeColor) -> Void)?
    private var sampling: Task<Void, Never>?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        sampling?.cancel()
        sampling = nil
        guard window != nil else { return }
        sampling = Task { [weak self] in
            while !Task.isCancelled {
                self?.sampleEdgeColor()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    func sampleEdgeColor() {
        evaluateJavaScript(EdgeColor.topColorJS) { [weak self] result, _ in
            guard let self, self.window != nil, let color = EdgeColor(css: result as? String) else { return }
            self.onEdgeColor?(color)
        }
    }
}

/// The color at the top of a page.
struct EdgeColor: Equatable {
    let r: Double
    let g: Double
    let b: Double

    var color: Color { Color(red: r, green: g, blue: b) }
    /// Dark enough that the clock should be light.
    var isDark: Bool { 0.2126 * r + 0.7152 * g + 0.0722 * b <= 0.5 }

    /// `rgb(246, 243, 236)` or `rgba(246, 243, 236, 1)`. Nil when see-through or something else.
    init?(css raw: String?) {
        guard let raw else { return nil }
        let s = raw.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
        guard s.hasPrefix("rgb(") || s.hasPrefix("rgba("), s.hasSuffix(")") else { return nil }
        let parts = s.drop(while: { $0 != "(" }).dropFirst().dropLast()
            .split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard parts.count == 3 || parts.count == 4, let r = parts[0], let g = parts[1], let b = parts[2] else { return nil }
        if parts.count == 4 { guard let a = parts[3], a >= 0.99 else { return nil } }
        guard [r, g, b].allSatisfy({ (0...255).contains($0) }) else { return nil }
        self.r = r / 255
        self.g = g / 255
        self.b = b / 255
    }

    /// Reads the color actually shown at the top of the page (elementFromPoint -> solid ancestor -> body).
    static let topColorJS = """
    (() => {
      const isSolid = (c) => {
        if (!c || c === 'transparent') return false;
        const m = c.match(/^rgba?\\(([^)]+)\\)$/);
        if (!m) return false;
        const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
        return parts.length < 4 || parts[3] >= 0.99;
      };
      let el = document.elementFromPoint(Math.floor(window.innerWidth / 2), 8);
      while (el) {
        const bg = getComputedStyle(el).backgroundColor;
        if (isSolid(bg)) return bg;
        el = el.parentElement;
      }
      if (document.body) {
        const bg = getComputedStyle(document.body).backgroundColor;
        if (isSolid(bg)) return bg;
      }
      return document.documentElement ? getComputedStyle(document.documentElement).backgroundColor : '';
    })()
    """
}

/// Makes the clock and battery light or dark, and nothing else.
///
/// SwiftUI's `preferredColorScheme` would do it too, but it changes the whole app's light or dark mode,
/// and a page on "Same as this device" would then follow the app instead of the phone.
/// The system asks the topmost window for this style, so an empty one that takes no touches gives it.
@MainActor
final class ClockStyle {
    static let shared = ClockStyle()
    private var window: UIWindow?

    private final class Controller: UIViewController {
        var style = UIStatusBarStyle.default { didSet { setNeedsStatusBarAppearanceUpdate() } }
        override var preferredStatusBarStyle: UIStatusBarStyle { style }
    }

    /// Nil leaves the clock to the system.
    func set(dark: Bool?) {
        guard let dark else {
            window?.isHidden = true
            window = nil
            return
        }
        if window == nil {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return }
            let w = UIWindow(windowScene: scene)
            w.windowLevel = .normal + 1
            w.isUserInteractionEnabled = false
            w.backgroundColor = .clear
            w.rootViewController = Controller()
            w.rootViewController?.view.backgroundColor = .clear
            w.isHidden = false
            window = w
        }
        (window?.rootViewController as? Controller)?.style = dark ? .lightContent : .darkContent
    }
}
