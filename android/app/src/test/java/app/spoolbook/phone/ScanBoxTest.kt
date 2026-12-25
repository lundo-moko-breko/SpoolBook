package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScanBoxTest {

    @Test
    fun uprightSizeHandlesAllRotations() {
        assertEquals(1280f to 720f, ScanBox.uprightSize(1280, 720, 0))
        assertEquals(720f to 1280f, ScanBox.uprightSize(1280, 720, 90))
        assertEquals(1280f to 720f, ScanBox.uprightSize(1280, 720, 180))
        assertEquals(720f to 1280f, ScanBox.uprightSize(1280, 720, 270))
    }

    @Test
    fun widerFrameCenterCropsHorizontallyForFillCenter() {
        // View is 400x400 (1:1). Frame is 1280x720 (16:9), rotation 0 -> upright 1280x720.
        // scale = max(400/1280, 400/720) = 400/720 = 0.5556.
        // visible width in image coords = 720, centered -> [280, 1000].
        val viewBox = ScanBox.BoxRect(left = 40f, top = 80f, right = 360f, bottom = 320f)
        val imgBox = ScanBox.imageBoxRect(
            frameWidth = 1280,
            frameHeight = 720,
            rotationDegrees = 0,
            viewWidth = 400f,
            viewHeight = 400f,
            boxInView = viewBox,
        )
        assertEquals(352f, imgBox.left, 0.5f)
        assertEquals(144f, imgBox.top, 0.5f)
        assertEquals(928f, imgBox.right, 0.5f)
        assertEquals(576f, imgBox.bottom, 0.5f)
    }

    @Test
    fun tallerFrameCenterCropsVerticallyForFillCenter() {
        // View is 400x280 (wide panel). Frame is 1280x720 rotated 90 -> upright 720x1280 (tall).
        // scale = max(400/720, 280/1280) = 400/720 = 0.5556.
        // visible height in image coords = 280 / (400/720) = 504, centered -> [388, 892].
        val viewBox = ScanBox.BoxRect(left = 0f, top = 0f, right = 400f, bottom = 280f)
        val imgBox = ScanBox.imageBoxRect(
            frameWidth = 1280,
            frameHeight = 720,
            rotationDegrees = 90,
            viewWidth = 400f,
            viewHeight = 280f,
            boxInView = viewBox,
        )
        assertEquals(0f, imgBox.left, 0.5f)
        assertEquals(388f, imgBox.top, 0.5f)
        assertEquals(720f, imgBox.right, 0.5f)
        assertEquals(892f, imgBox.bottom, 0.5f)
    }

    @Test
    fun rotation180And270MatchExpectedDimensions() {
        val box = ScanBox.BoxRect(left = 100f, top = 50f, right = 300f, bottom = 250f)
        val r180 = ScanBox.imageBoxRect(1280, 720, 180, 400f, 300f, box)
        val r0 = ScanBox.imageBoxRect(1280, 720, 0, 400f, 300f, box)
        assertEquals(r0, r180)

        val r270 = ScanBox.imageBoxRect(1280, 720, 270, 400f, 300f, box)
        val r90 = ScanBox.imageBoxRect(1280, 720, 90, 400f, 300f, box)
        assertEquals(r90, r270)
    }

    @Test
    fun centerInsideAndOutsideEachEdge() {
        val box = ScanBox.BoxRect(left = 100f, top = 200f, right = 500f, bottom = 600f)

        // Just inside each edge
        assertTrue(ScanBox.isCenterInside(91, 390, 111, 410, box))   // center (101, 400)
        assertTrue(ScanBox.isCenterInside(489, 390, 509, 410, box))  // center (499, 400)
        assertTrue(ScanBox.isCenterInside(290, 191, 310, 211, box))  // center (300, 201)
        assertTrue(ScanBox.isCenterInside(290, 589, 310, 609, box))  // center (300, 599)

        // Just outside each edge
        assertFalse(ScanBox.isCenterInside(89, 390, 109, 410, box))  // center (99, 400)
        assertFalse(ScanBox.isCenterInside(491, 390, 511, 410, box)) // center (501, 400)
        assertFalse(ScanBox.isCenterInside(290, 189, 310, 209, box)) // center (300, 199)
        assertFalse(ScanBox.isCenterInside(290, 591, 310, 611, box)) // center (300, 601)
    }

    @Test
    fun prefersCodeClosestToMiddle() {
        val box = ScanBox.BoxRect(left = 0f, top = 0f, right = 1000f, bottom = 1000f)
        val candidates = listOf(
            "corner" to ScanBox.BoxRect(10f, 10f, 50f, 50f),
            "middle" to ScanBox.BoxRect(480f, 480f, 520f, 520f),
            "outside" to ScanBox.BoxRect(1100f, 480f, 1200f, 520f),
            "mid-edge" to ScanBox.BoxRect(200f, 480f, 240f, 520f),
        )
        val picked = ScanBox.selectInsideSorted(candidates, box) { it.second }.map { it.first }
        assertEquals(listOf("middle", "mid-edge", "corner"), picked)
    }

    @Test
    fun viewRectRespectsBottomReserve() {
        val codesBox = ScanBox.viewRect(400f, 300f, ScanMode.CODES, bottomReserve = 60f)
        assertTrue(codesBox.bottom <= 240f)
        val labelBox = ScanBox.viewRect(400f, 340f, ScanMode.LABEL, bottomReserve = 80f)
        assertTrue(labelBox.bottom <= 260f)
        assertTrue(labelBox.height > codesBox.height)
    }
}
