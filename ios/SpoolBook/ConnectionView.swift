import SwiftUI
import UIKit

/// Mirrors android/.../phone/ConnectionView.kt.
///
/// Native light/dark SwiftUI connection screen that replaces both the blind
/// "open it anyway" fallback and the HTML error page:
/// - Lists each address being tried with live status as results arrive.
/// - Only the very first search hides actions for up to 4 seconds; during later
///   retries the reason, message, buttons, and open details stay in place while
///   only the address rows and a small "Trying again…" line update.
/// - Explains the failure in one plain sentence.
/// - Never offers "connect anyway" on certificate mismatch.
/// - Reset is tappable at any time once actions are shown, with confirmation.
struct ConnectionView: View {
    var serverName: String = "SpoolBook Hub"
    var serverCount: Int = 1
    let isFinding: Bool
    let showActions: Bool
    let results: [AddressProbeResult]
    let reason: ConnectionReason?
    let detailsText: String
    let nextRetryInSeconds: Int?
    let onRetry: () -> Void
    let onOpenAddresses: () -> Void
    var onSwitchServer: (() -> Void)? = nil
    var onOpenShoppingMode: (() -> Void)? = nil
    var onTryDemo: (() -> Void)? = nil
    let onResetConfirmed: () -> Void

    @State private var showDetails = false
    @State private var copied = false
    @State private var confirmReset = false

    private var copy: ConnectionCopy? {
        reason.map { ConnectionModel.copy(for: $0) }
    }

    private var isCertOrRemoved: Bool {
        reason == .certMismatch || reason == .phoneRemoved
    }

    private var otherNetworkNote: String? {
        guard let reason else { return nil }
        return ConnectionModel.otherNetworkCertNote(results: results, reason: reason)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Image("Emblem")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 72, height: 72)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(.top, 8)

                Text(copy?.title ?? (isFinding ? "Finding your SpoolBook…" : "Can't reach your SpoolBook"))
                    .font(.title2.bold())
                    .multilineTextAlignment(.center)

                if let copy {
                    Text(copy.message)
                        .font(.subheadline)
                        .foregroundStyle(reason == .certMismatch ? .red : .secondary)
                        .multilineTextAlignment(.center)
                } else if isFinding {
                    Text("Checking your saved Hub addresses…")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                if let otherNetworkNote {
                    Text(otherNetworkNote)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                if !results.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(results.enumerated()), id: \.element.id) { index, item in
                            AddressProbeRow(item: item)
                            if index < results.count - 1 {
                                Divider()
                            }
                        }
                    }
                    .background(Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }

                if isFinding, copy != nil {
                    Text("Trying again…")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else if !isFinding, let sec = nextRetryInSeconds, sec > 0, copy?.allowAutoRetry == true {
                    Text("Trying again automatically in \(sec)s…")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                if showActions || !isFinding {
                    VStack(spacing: 10) {
                        if reason == .localNetworkDenied {
                            Button {
                                if let url = URL(string: UIApplication.openSettingsURLString) {
                                    UIApplication.shared.open(url)
                                }
                            } label: {
                                Label("Open Settings", systemImage: "gear")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)
                        }

                        if !isCertOrRemoved {
                            Button(action: onRetry) {
                                Label(isFinding ? "Trying…" : "Try again", systemImage: "arrow.clockwise")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)
                            .disabled(isFinding)
                        } else {
                            // Never offer "connect anyway". Prompt to reset and pair again.
                            Button(role: .destructive) {
                                confirmReset = true
                            } label: {
                                Text("Reset the connection…")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)

                            Button(action: onRetry) {
                                Label(isFinding ? "Trying…" : "Try again", systemImage: "arrow.clockwise")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.large)
                            .disabled(isFinding)
                        }

                        if let onOpenShoppingMode {
                            Button(action: onOpenShoppingMode) {
                                Label("Shopping mode", systemImage: "cart")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.large)
                        }

                        Button(action: onOpenAddresses) {
                            Label("Addresses…", systemImage: "list.bullet")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.large)

                        if serverCount >= 2, let onSwitchServer {
                            Button(action: onSwitchServer) {
                                Label("Switch server", systemImage: "arrow.triangle.2.circlepath")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.large)
                        }

                        HStack(spacing: 10) {
                            if !isCertOrRemoved {
                                Button(role: .destructive) {
                                    confirmReset = true
                                } label: {
                                    Text("Reset the connection…")
                                        .lineLimit(1)
                                        .frame(maxWidth: .infinity)
                                }
                                .buttonStyle(.bordered)
                            }
                            Button {
                                if let url = URL(string: ConnectionModel.helpAwayFromHomeURLString) {
                                    UIApplication.shared.open(url)
                                }
                            } label: {
                                Label("Help", systemImage: "questionmark.circle")
                                    .frame(maxWidth: isCertOrRemoved ? .infinity : nil)
                            }
                            .buttonStyle(.bordered)
                        }

                        if let onTryDemo {
                            VStack(spacing: 4) {
                                Button(action: onTryDemo) {
                                    Label("Try the demo", systemImage: "play.circle")
                                        .frame(maxWidth: .infinity)
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.large)

                                Text("See SpoolBook with sample spools and a pretend printer. No server needed.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                            }
                            .padding(.top, 4)
                        }

                        if !detailsText.isEmpty {
                            Button {
                                withAnimation(.easeInOut(duration: 0.2)) {
                                    showDetails.toggle()
                                }
                            } label: {
                                Label(
                                    showDetails ? "Hide details" : "Show details",
                                    systemImage: showDetails ? "chevron.up" : "chevron.down"
                                )
                                .font(.footnote)
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                            .padding(.top, 4)

                            if showDetails {
                                VStack(alignment: .trailing, spacing: 8) {
                                    Text(detailsText)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(.secondary)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .padding(12)
                                        .background(Color(.secondarySystemBackground))
                                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        .textSelection(.enabled)

                                    Button {
                                        UIPasteboard.general.string = detailsText
                                        copied = true
                                    } label: {
                                        Label(copied ? "Copied" : "Copy", systemImage: "doc.on.doc")
                                            .font(.footnote)
                                    }
                                    .buttonStyle(.bordered)
                                }
                            }
                        }
                    }
                    .transition(.opacity)
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .background(Color(.systemBackground))
        .onChange(of: detailsText) { _, _ in copied = false }
        .alert("Reset \(serverName)?", isPresented: $confirmReset) {
            Button("Reset connection", role: .destructive, action: onResetConfirmed)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This phone will forget \u{201C}\(serverName)\u{201D}, its saved addresses, its certificate, and its pairing key. Nothing in your SpoolBook library will change.")
        }
    }
}

private struct AddressProbeRow: View {
    let item: AddressProbeResult

    var body: some View {
        HStack(spacing: 10) {
            statusIcon
            Text(ConnectionModel.displayAddress(item.address))
                .font(.subheadline)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(item.state.shortLabel)
                .font(.caption)
                .foregroundStyle(statusColor)
                .lineLimit(1)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch item.state {
        case .trying:
            ProgressView()
                .controlSize(.small)
                .frame(width: 18, height: 18)
        case .answered:
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
                .frame(width: 18, height: 18)
        case .certMismatch, .removed:
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .frame(width: 18, height: 18)
        default:
            Image(systemName: "exclamationmark.circle")
                .foregroundStyle(.secondary)
                .frame(width: 18, height: 18)
        }
    }

    private var statusColor: Color {
        switch item.state {
        case .answered: return .green
        case .certMismatch, .removed: return .red
        default: return .secondary
        }
    }
}

/// Slim bar shown at the top of a loaded Hub page when connectivity drops temporarily.
struct ReconnectingBar: View {
    let visible: Bool

    var body: some View {
        if visible {
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.mini)
                Text("Reconnecting…")
                    .font(.caption.weight(.medium))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(Color(.secondarySystemBackground))
            .overlay(alignment: .bottom) { Divider() }
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}
