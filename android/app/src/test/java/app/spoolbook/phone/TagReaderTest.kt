package app.spoolbook.phone

import android.nfc.tech.MifareClassic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
}
