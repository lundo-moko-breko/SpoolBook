import SwiftUI

/// Mirrors android/.../phone/AddressesView.kt.
///
/// Native SwiftUI screen listing the active Hub's saved addresses with:
/// - Kind label (Name, Home network, Tailscale)
/// - Live status ("Answers now" or the reason it doesn't)
/// - Active / in-use indicator
/// - Drag-to-reorder (`.onMove`) and move up / down controls
/// - Add address (strictly validated and verified against the pinned CA before saving)
/// - Remove address (remembered so `/api/hub` never brings it back)
struct AddressesView: View {
    @EnvironmentObject var bridge: Bridge
    let activeOrigin: String?
    let onAddressesChanged: () -> Void
    let onDismiss: () -> Void

    @State private var addresses: [String] = HubAddresses.all
    @State private var statuses: [String: AddressProbeState] = [:]
    @State private var isRefreshing = false
    @State private var refreshTick = 0

    @State private var draft = ""
    @State private var isCheckingNew = false
    @State private var addError: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if addresses.isEmpty {
                        Text("No saved addresses.")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(addresses.enumerated()), id: \.element) { index, addr in
                            addressRow(addr, index: index)
                        }
                        .onMove { source, destination in
                            HubAddresses.move(fromOffsets: source, toOffset: destination)
                            addresses = HubAddresses.all
                            onAddressesChanged()
                        }
                    }
                } header: {
                    Text("Saved addresses")
                } footer: {
                    Text("SpoolBook tries these addresses to reach your Hub. The first address gets a short head start so it wins when it works.")
                }

                Section {
                    HStack(spacing: 10) {
                        TextField("my-mac.tailnet.ts.net or 100.64.0.10:7130", text: $draft)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .disabled(isCheckingNew)
                            .onChange(of: draft) { _, _ in addError = nil }

                        Button {
                            tryAddAddress()
                        } label: {
                            if isCheckingNew {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Text("Add")
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(isCheckingNew || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }

                    if let addError {
                        Text(addError)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                } header: {
                    Text("Add an address")
                } footer: {
                    Text("Enter a host name or IP address (for example a Tailscale name or IP). SpoolBook checks that it uses your Hub's certificate before saving it.")
                }
            }
            .navigationTitle("Addresses")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    EditButton()
                        .disabled(addresses.count <= 1)
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        refreshTick += 1
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(isRefreshing)

                    Button("Done", action: onDismiss)
                        .fontWeight(.semibold)
                }
            }
            .task(id: refreshTick) {
                await refreshStatuses()
            }
        }
    }

    @ViewBuilder
    private func addressRow(_ addr: String, index: Int) -> some View {
        let state = statuses[addr] ?? .trying
        let kind = ConnectionModel.classifyAddressKind(addr)
        let isActive = activeOrigin?.lowercased() == addr.lowercased()
        let isFirst = index == 0

        HStack(spacing: 10) {
            statusIcon(state)

            VStack(alignment: .leading, spacing: 3) {
                Text(ConnectionModel.displayAddress(addr))
                    .font(.subheadline.weight(isActive || isFirst ? .semibold : .regular))
                    .lineLimit(1)
                    .truncationMode(.middle)

                HStack(spacing: 6) {
                    Text(kind.rawValue)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text("·")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text(state.addressesStatusLabel)
                        .font(.caption)
                        .foregroundStyle(statusColor(state))
                    if isActive {
                        Text("· In use")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.green)
                    } else if isFirst {
                        Text("· Tried first")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            HStack(spacing: 2) {
                Button {
                    moveItem(from: index, to: index - 1)
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
                .disabled(index == 0)
                .accessibilityLabel("Move up")

                Button {
                    moveItem(from: index, to: index + 1)
                } label: {
                    Image(systemName: "arrow.down")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
                .disabled(index >= addresses.count - 1)
                .accessibilityLabel("Move down")

                Button(role: .destructive) {
                    removeItem(addr)
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
                .disabled(addresses.count <= 1)
                .accessibilityLabel("Remove")
            }
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func statusIcon(_ state: AddressProbeState) -> some View {
        switch state {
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

    private func statusColor(_ state: AddressProbeState) -> Color {
        switch state {
        case .answered: return .green
        case .certMismatch, .removed: return .red
        default: return .secondary
        }
    }

    private func refreshStatuses() async {
        let current = HubAddresses.all
        addresses = current
        statuses = Dictionary(uniqueKeysWithValues: current.map { ($0, .trying) })
        isRefreshing = true
        await HubProbe.probeStatuses(
            current,
            token: TokenStore.read(),
            isOffline: bridge.isOffline,
            localNetworkDenied: bridge.localNetwork.denied,
            timeout: 4
        ) { res in
            statuses[res.address] = res.state
        }
        isRefreshing = false
    }

    private func moveItem(from: Int, to: Int) {
        HubAddresses.move(fromIndex: from, toIndex: to)
        addresses = HubAddresses.all
        onAddressesChanged()
    }

    private func removeItem(_ origin: String) {
        guard addresses.count > 1 else { return }
        HubAddresses.remove(origin)
        addresses = HubAddresses.all
        statuses.removeValue(forKey: origin)
        onAddressesChanged()
    }

    private func tryAddAddress() {
        addError = nil
        guard HubTrust.hasPinnedCA() else {
            addError = "Pair with a Hub first before adding addresses."
            return
        }
        let normalized: String
        switch ConnectionModel.validateUserAddress(draft) {
        case .success(let origin):
            normalized = origin
        case .failure(let err):
            addError = err.localizedDescription
            return
        }
        if addresses.contains(where: { $0.caseInsensitiveCompare(normalized) == .orderedSame }) {
            addError = "That address is already in the list."
            return
        }
        isCheckingNew = true
        Task {
            let res = await HubProbe.probeSingle(
                normalized,
                token: TokenStore.read(),
                timeout: 5
            )
            await MainActor.run {
                isCheckingNew = false
                switch res.state {
                case .answered:
                    switch HubAddresses.addManual(normalized) {
                    case .success(let saved):
                        draft = ""
                        addresses = HubAddresses.all
                        statuses[saved] = res.state
                        onAddressesChanged()
                    case .failure(let err):
                        addError = err.localizedDescription
                    }
                case .certMismatch:
                    addError = "Refused: that address doesn't use your Hub's certificate."
                default:
                    addError = "Couldn't verify that address (\(res.state.shortLabel)). Only addresses that answer with your Hub's certificate can be saved."
                }
            }
        }
    }
}
