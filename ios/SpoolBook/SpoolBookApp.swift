import SwiftUI

/// SpoolBook for iPhone and iPad: your library through the SpoolBook Hub on your
/// computer, with the phone's own scanner (barcodes and printed text, VisionKit)
/// and NFC reader added to the same web app the Hub serves.
@main
struct SpoolBookApp: App {
    @StateObject private var bridge = Bridge()

    init() {
        HubWebStorage.drainPendingRemovals()
        ServerStore.migrateIfNeeded()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(bridge)
                .onOpenURL { url in
                    bridge.openDeepLink(url)
                }
        }
    }
}
