package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LabelMemoryTest {
    private fun r(vararg lines: String, codes: List<Pair<String, String>> = emptyList()) = Reading(codes, lines.toList())

    @Test
    fun twoPartReadingsGiveTheWholeLabelInOrder() {
        val m = LabelMemory()
        m.add(r("ANYCUBIC", "AHPLCY-107", "Printing Temp", "190-230ºC", "Color"), 1_000)
        m.add(r("PLA", "1 kg", "190-230ºC", "Color", "Cyan"), 1_400)
        val lines = m.merged(1_500).lines
        assertEquals(setOf("ANYCUBIC", "AHPLCY-107", "PLA", "1 kg", "Printing Temp", "190-230ºC", "Color", "Cyan"), lines.toSet())
        assertEquals("Cyan", lines[lines.indexOf("Color") + 1])
        assertEquals(8, lines.size)
    }

    @Test
    fun anotherLabelNeverMixesIn() {
        val m = LabelMemory()
        m.add(r("SUNLU", "PETG", "Color", "Black"), 1_000)
        m.add(r("ANYCUBIC", "PLA", "Cyan"), 1_100)
        assertEquals(listOf("ANYCUBIC", "PLA", "Cyan"), m.merged(1_200).lines)
    }

    @Test
    fun oldReadingsAreForgottenButAStillOneCounts() {
        val m = LabelMemory()
        m.add(r("Color", "Cyan"), 1_000)
        assertEquals(listOf("Color", "Cyan"), m.merged(60_000).lines)
        m.add(r(), 60_000)
        assertEquals(listOf("Color", "Cyan"), m.merged(60_100).lines)
        assertTrue(m.merged(61_600).lines.isEmpty())
        m.clear()
        assertTrue(m.merged(61_600).lines.isEmpty())
    }

    @Test
    fun aMisreadLetterIsReplacedByTheNewestReading() {
        assertEquals(listOf("Color", "Cyan"), LabelMemory.merge(r("Color", "Cvan"), r("Color", "Cyan")).lines)
        assertFalse(LabelMemory.same("190-230", "180-230"))
    }

    @Test
    fun codesAreKeptOnce() {
        val a = r("PLA", codes = listOf("A1" to "qr"))
        val b = r("PLA", codes = listOf("B2" to "code128", "A1" to "qr"))
        assertEquals(listOf("B2", "A1"), LabelMemory.merge(a, b).codes.map { it.first })
    }
}
