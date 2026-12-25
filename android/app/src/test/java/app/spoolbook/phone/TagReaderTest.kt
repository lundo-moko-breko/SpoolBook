package app.spoolbook.phone

import android.nfc.tech.MifareClassic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TagReaderTest {

    @Test
    fun ntagGetVersionDetectsModels() {
        assertEquals("NTAG213", TagReader.parseNtagGetVersion(byteArrayOf(0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x0F, 0x03)))
        assertEquals("NTAG215", TagReader.parseNtagGetVersion(byteArrayOf(0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x11, 0x03)))
        assertEquals("NTAG216", TagReader.parseNtagGetVersion(byteArrayOf(0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x13, 0x03)))
        assertNull(TagReader.parseNtagGetVersion(byteArrayOf(0x00, 0x04, 0x01, 0x02, 0x01, 0x00, 0x11, 0x03)))
        assertNull(TagReader.parseNtagGetVersion(byteArrayOf(0x00, 0x04)))
    }

    @Test
    fun mifareClassicSizesMapToReadableKinds() {
        assertEquals("MIFARE Classic Mini", TagReader.mifareClassicKind(MifareClassic.SIZE_MINI))
        assertEquals("MIFARE Classic 1K", TagReader.mifareClassicKind(MifareClassic.SIZE_1K))
        assertEquals("MIFARE Classic 2K", TagReader.mifareClassicKind(MifareClassic.SIZE_2K))
        assertEquals("MIFARE Classic 4K", TagReader.mifareClassicKind(MifareClassic.SIZE_4K))
    }

    @Test
    fun ndefUriAndTextPayloadsDecodeCorrectly() {
        // 0x04 = "https://"
        val uriBytes = byteArrayOf(0x04) + "example.invalid/s/1".toByteArray(Charsets.UTF_8)
        assertEquals("https" + "://example.invalid/s/1", TagReader.decodeWellKnownUri(uriBytes))

        // UTF-8, lang len = 2 ("en")
        val textBytes = byteArrayOf(0x02) + "enPLA Black".toByteArray(Charsets.UTF_8)
        assertEquals("PLA Black", TagReader.decodeWellKnownText(textBytes))

        assertNull(TagReader.decodeWellKnownUri(byteArrayOf()))
        assertNull(TagReader.decodeWellKnownText(byteArrayOf(0x05, 0x65)))
    }

    @Test
    fun bytesToHexUppercasesUid() {
        assertEquals("04A1B2C3D4E580", TagReader.bytesToHex(byteArrayOf(0x04, 0xA1.toByte(), 0xB2.toByte(), 0xC3.toByte(), 0xD4.toByte(), 0xE5.toByte(), 0x80.toByte())))
    }

    @Test
    fun readPageGroupsRetriesOnceAndKeepsPartialPages() {
        val seen = mutableListOf<Int>()
        var failPage12Once = true
        val (full, fullErr) = TagReader.readPageGroups { page ->
            seen.add(page)
            if (page == 12 && failPage12Once) {
                failPage12Once = false
                throw java.io.IOException("transient glitch")
            }
            ByteArray(16) { (page + it).toByte() }
        }
        assertNull(fullErr)
        assertNotNull(full)
        assertEquals(112, full!!.size)
        assertEquals(listOf(4, 8, 12, 12, 16, 20, 24, 28), seen)

        // Permanent failure at page 12 keeps pages 4..11 (32 bytes = 8 pages) and reports error.
        val (partial, partialErr) = TagReader.readPageGroups { page ->
            if (page == 12) throw java.io.IOException("tag lost")
            ByteArray(16) { 0x01 }
        }
        assertNotNull(partial)
        assertEquals(32, partial!!.size)
        assertNotNull(partialErr)
        assertTrue(partialErr!!.contains("page 12"))

        // Failure on the very first group returns null pages and an error.
        val (none, noneErr) = TagReader.readPageGroups {
            throw java.io.IOException("no reply")
        }
        assertNull(none)
        assertNotNull(noneErr)
        assertTrue(noneErr!!.contains("page 4"))
    }
}
