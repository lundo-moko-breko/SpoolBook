// SpoolBook Home: reads temperature and humidity sensors from Apple Home and
// writes them for the SpoolBook Familiar every minute. Read only: it never
// changes anything in Home.
import SwiftUI

@main
struct SpoolBookHomeApp: App {
    @StateObject private var reader = HomeReader.shared

    var body: some Scene {
        WindowGroup {
            StatusView(reader: reader)
                .frame(minWidth: 420, minHeight: 320)
        }
    }
}

struct StatusView: View {
    @ObservedObject var reader: HomeReader

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("SpoolBook Home").font(.title2).bold()
            Text(reader.headline).foregroundStyle(.secondary)
            List(reader.sensors) { s in
                VStack(alignment: .leading) {
                    Text(s.label).bold()
                    Text(s.detail).font(.caption).foregroundStyle(.secondary)
                }
            }
            .listStyle(.plain)
            Text("Keeps running in the background with no Dock icon. The SpoolBook Familiar on this Mac sends these readings to your Hub. You can close this window.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding()
    }
}
