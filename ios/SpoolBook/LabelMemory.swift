import Foundation

/// The camera often marks only part of a label's text at one moment. This remembers the last moment of
/// readings and puts them together, so "Read this label" sends the whole label. The same as LabelMemory.kt.
struct LabelMemory {
    var keep: TimeInterval = 1.5
    private var entries: [(reading: Reading, until: Date)] = []

    init() {}

    mutating func add(_ reading: Reading, now: Date) {
        // What was in view stayed there until this reading replaced it.
        if !entries.isEmpty { entries[entries.count - 1].until = now }
        entries.append((reading, now))
        entries.removeAll { now.timeIntervalSince($0.until) > keep }
    }

    mutating func clear() { entries = [] }

    /// Everything seen in the last moment. The newest reading always counts.
    func merged(now: Date) -> Reading {
        var all = Reading(codes: [], lines: [])
        for (i, e) in entries.enumerated() where i == entries.count - 1 || now.timeIntervalSince(e.until) <= keep {
            all = Self.merge(all, e.reading)
        }
        return all
    }

    /// `old` and `new` as one label, in printed order. Another label (no line in common) replaces the old one.
    static func merge(_ old: Reading, _ new: Reading) -> Reading {
        let codes = new.codes + old.codes.filter { o in !new.codes.contains { $0.text == o.text } }
        if new.lines.isEmpty { return new.codes.isEmpty ? old : Reading(codes: codes, lines: old.lines) }
        if old.lines.isEmpty { return Reading(codes: codes, lines: new.lines) }
        guard old.lines.contains(where: { o in new.lines.contains { same(o, $0) } }) else { return new }
        var out = new.lines
        // Where the last old line sits in the result; lines only the old reading has go right after it.
        var at: Int?
        for (i, line) in old.lines.enumerated() {
            if let known = out.firstIndex(where: { same($0, line) }) {
                at = known
            } else if let last = at {
                out.insert(line, at: last + 1)
                at = last + 1
            } else {
                let next = old.lines.dropFirst(i + 1).lazy.compactMap { l in out.firstIndex { same($0, l) } }.first ?? 0
                out.insert(line, at: next)
                at = next
            }
        }
        return Reading(codes: codes, lines: out)
    }

    /// The same printed line, also when one reading got a letter wrong ("Cvan" and "Cyan").
    static func same(_ a: String, _ b: String) -> Bool {
        let x = Array(a.lowercased().filter { $0.isLetter || $0.isNumber })
        let y = Array(b.lowercased().filter { $0.isLetter || $0.isNumber })
        if x == y { return !x.isEmpty || a == b }
        // Numbers that differ are different: 190 is not 180.
        guard x.count >= 4, x.count == y.count else { return false }
        let off = x.indices.filter { x[$0] != y[$0] }
        return off.count == 1 && !(x[off[0]].isNumber && y[off[0]].isNumber)
    }
}
