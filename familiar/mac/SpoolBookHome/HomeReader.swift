import Foundation
import HomeKit

/// One temperature or humidity accessory, as written to apple-home.json.
struct HomeSensor: Codable, Identifiable {
    let uuid: String
    let name: String
    let room: String?
    let home: String?
    let manufacturer: String?
    let model: String?
    let temperature_c: Double?
    let humidity_pct: Double?
    let battery_low: Bool?

    var id: String { uuid }
    var label: String { [room, name].compactMap { $0 }.joined(separator: " · ") }
    var detail: String {
        var parts: [String] = []
        if let h = humidity_pct { parts.append("\(Int(h.rounded()))% RH") }
        if let t = temperature_c { parts.append(String(format: "%.1f °C", t)) }
        if battery_low == true { parts.append("battery low") }
        return parts.joined(separator: " · ")
    }
}

/// What the Familiar reads (see crates/spoolbook-familiar/src/apple_home.rs).
struct HomeFile: Codable {
    let t: String
    let status: String
    let sensors: [HomeSensor]
}

final class HomeReader: NSObject, ObservableObject, HMHomeManagerDelegate {
    static let shared = HomeReader()

    @Published private(set) var sensors: [HomeSensor] = []
    @Published private(set) var headline = "Waiting for Apple Home…"

    private let manager = HMHomeManager()
    private var timer: Timer?

    override init() {
        super.init()
        manager.delegate = self
        timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in self?.refresh() }
        write(status: "starting", sensors: [])
    }

    func homeManagerDidUpdateHomes(_ manager: HMHomeManager) { refresh() }
    func homeManager(_ manager: HMHomeManager, didUpdate status: HMHomeManagerAuthorizationStatus) { refresh() }

    /// Reads every temperature, humidity and battery value, then writes the file.
    func refresh() {
        let auth = manager.authorizationStatus
        if auth.contains(.determined) && !auth.contains(.authorized) {
            headline = "Home access is off. Turn it on in System Settings, Privacy & Security, Home."
            sensors = []
            write(status: "denied", sensors: [])
            return
        }
        if manager.homes.isEmpty {
            headline = auth.contains(.determined) ? "This Mac's Apple account has no homes." : "Waiting for Home access…"
            write(status: auth.contains(.determined) ? "no-homes" : "starting", sensors: [])
            return
        }
        let wanted: Set<String> = [HMCharacteristicTypeCurrentTemperature, HMCharacteristicTypeCurrentRelativeHumidity, HMCharacteristicTypeStatusLowBattery]
        let group = DispatchGroup()
        for home in manager.homes {
            for acc in home.accessories where acc.isReachable {
                for ch in acc.services.flatMap(\.characteristics) where wanted.contains(ch.characteristicType) {
                    group.enter()
                    ch.readValue { _ in group.leave() }
                }
            }
        }
        group.notify(queue: .main) { [weak self] in self?.collect() }
    }

    private func collect() {
        var out: [HomeSensor] = []
        for home in manager.homes {
            for acc in home.accessories where acc.isReachable {
                let chars = acc.services.flatMap(\.characteristics)
                func value(_ type: String) -> Double? {
                    (chars.first { $0.characteristicType == type }?.value as? NSNumber)?.doubleValue
                }
                let temp = value(HMCharacteristicTypeCurrentTemperature)
                let hum = value(HMCharacteristicTypeCurrentRelativeHumidity)
                guard temp != nil || hum != nil else { continue }
                let battery = value(HMCharacteristicTypeStatusLowBattery).map { $0 != 0 }
                out.append(HomeSensor(
                    uuid: acc.uniqueIdentifier.uuidString,
                    name: acc.name,
                    room: acc.room?.name,
                    home: manager.homes.count > 1 ? home.name : nil,
                    manufacturer: acc.manufacturer,
                    model: acc.model,
                    temperature_c: temp,
                    humidity_pct: hum,
                    battery_low: battery
                ))
            }
        }
        out.sort { $0.label.localizedStandardCompare($1.label) == .orderedAscending }
        sensors = out
        let time = DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .short)
        headline = out.isEmpty ? "No temperature or humidity sensors in Apple Home." : "\(out.count) sensor\(out.count == 1 ? "" : "s") · updated \(time)"
        write(status: "ok", sensors: out)
    }

    /// ~/Library/Application Support/SpoolBook Familiar/apple-home.json
    private func write(status: String, sensors: [HomeSensor]) {
        let fm = FileManager.default
        guard let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return }
        let dir = support.appendingPathComponent("SpoolBook Familiar", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let iso = ISO8601DateFormatter()
        iso.timeZone = TimeZone(identifier: "UTC")
        let file = HomeFile(t: iso.string(from: Date()), status: status, sensors: sensors)
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? enc.encode(file) else { return }
        try? data.write(to: dir.appendingPathComponent("apple-home.json"), options: .atomic)
    }
}
