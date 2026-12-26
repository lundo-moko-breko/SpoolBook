package app.spoolbook.phone

/**
 * One camera frame often holds only part of a label's text. This remembers the last moment of readings
 * and puts them together, so "Read this label" sends the whole label. The same as LabelMemory.swift.
 */
class LabelMemory(private val keepMs: Long = 1_500L) {
    private class Entry(val reading: Reading, var until: Long)

    private val entries = ArrayDeque<Entry>()

    fun add(reading: Reading, now: Long) {
        // What was in view stayed there until this reading replaced it.
        entries.lastOrNull()?.until = now
        entries.addLast(Entry(reading, now))
        while (entries.first().until < now - keepMs) entries.removeFirst()
    }

    fun clear() = entries.clear()

    /** Everything seen in the last moment. The newest reading always counts. */
    fun merged(now: Long): Reading {
        var all = Reading(emptyList(), emptyList())
        for ((i, e) in entries.withIndex()) {
            if (i < entries.size - 1 && e.until < now - keepMs) continue
            all = merge(all, e.reading)
        }
        return all
    }

    companion object {
        /** [old] and [new] as one label, in printed order. Another label (no line in common) replaces the old one. */
        fun merge(old: Reading, new: Reading): Reading {
            if (new.lines.isEmpty()) return if (new.codes.isEmpty()) old else Reading(union(new.codes, old.codes), old.lines)
            if (old.lines.isEmpty()) return Reading(union(new.codes, old.codes), new.lines)
            if (old.lines.none { o -> new.lines.any { same(o, it) } }) return new
            val out = new.lines.toMutableList()
            // Where the last old line sits in the result; lines only the old reading has go right after it.
            var at = -1
            for ((i, line) in old.lines.withIndex()) {
                val known = out.indexOfFirst { same(it, line) }
                if (known >= 0) {
                    at = known
                    continue
                }
                if (at < 0) {
                    val next = old.lines.drop(i + 1).firstNotNullOf { l -> out.indexOfFirst { same(it, l) }.takeIf { it >= 0 } }
                    out.add(next, line)
                    at = next
                } else {
                    out.add(++at, line)
                }
            }
            return Reading(union(new.codes, old.codes), out)
        }

        private fun union(a: List<Pair<String, String>>, b: List<Pair<String, String>>) = (a + b).distinctBy { it.first }

        /** The same printed line, also when one reading got a letter wrong ("Cvan" and "Cyan"). */
        internal fun same(a: String, b: String): Boolean {
            val x = a.lowercase().filter { it.isLetterOrDigit() }
            val y = b.lowercase().filter { it.isLetterOrDigit() }
            if (x == y) return x.isNotEmpty() || a == b
            // Numbers that differ are different: 190 is not 180.
            if (x.length < 4 || x.length != y.length) return false
            val off = x.indices.filter { x[it] != y[it] }
            return off.size == 1 && !(x[off[0]].isDigit() && y[off[0]].isDigit())
        }
    }
}
