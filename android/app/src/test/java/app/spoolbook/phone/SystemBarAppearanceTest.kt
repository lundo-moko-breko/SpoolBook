package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SystemBarAppearanceTest {
    @Test
    fun readsThePageColor() {
        assertEquals(0xF6F3EC, SystemBarAppearance.parseRgb("\"rgb(246, 243, 236)\""))
        assertEquals(0, SystemBarAppearance.parseRgb("rgb(0,0,0)"))
    }

    @Test
    fun ignoresSeeThroughAndUnknownColors() {
        listOf(null, "null", "\"\"", "\"rgba(0, 0, 0, 0)\"", "\"rgb(999, 0, 0)\"", "\"red\"").forEach { assertNull(it, SystemBarAppearance.parseRgb(it)) }
    }
}
