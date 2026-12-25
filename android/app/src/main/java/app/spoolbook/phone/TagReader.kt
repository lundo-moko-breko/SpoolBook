package app.spoolbook.phone

import android.app.Activity
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.IsoDep
import android.nfc.tech.MifareClassic
import android.nfc.tech.MifareUltralight
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.nfc.tech.NfcA
import android.nfc.tech.NfcF
import android.nfc.tech.NfcV
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * Mirrors ios/SpoolBook/TagReader.swift and extends it with Android's wider NFC support.
 *
 * Supported tag families:
 * - **NTAG213 / NTAG215 / NTAG216 & MIFARE Ultralight** (OpenSpool, Anycubic ACE):
 *   reads UID, `GET_VERSION` (0x60) model, raw pages 4–31 (0x30), and NDEF;
 *   writes NDEF or raw 4-byte pages (0xA2) when `expectUid` matches.
 * - **ISO 15693 / NFC-V** (OpenPrintTag): reads UID and NDEF.
 * - **MIFARE Classic** (Bambu Lab AMS, Creality CFS — Android-only, unavailable on iOS):
 *   read-only! Reports UID and exact variant (`MIFARE Classic 1K` / `4K` / `Mini`).
 *   Never unlocks proprietary keys, clones, or writes to a maker's signed tag.
 * - **ISO-DEP (ISO 7816)** and **FeliCa (NFC-F)**: reads UID and NDEF if present.
 */
class TagReader(private val activity: Activity) {
    data class WriteJob(
        val expectUid: String? = null,
        val ndef: ByteArray? = null,
        val startPage: Int = 4,
        val pages: ByteArray? = null,
    )

    private val adapter: NfcAdapter? = NfcAdapter.getDefaultAdapter(activity)
    private var pendingCallback: ((Result<JSONObject>) -> Unit)? = null
    private var pendingJob: WriteJob? = null

    fun read(done: (Result<JSONObject>) -> Unit) {
        start(null, done)
    }

    fun write(job: WriteJob, done: (Result<JSONObject>) -> Unit) {
        if (job.ndef == null && job.pages == null) {
            done(Result.failure(IllegalArgumentException("Nothing to write.")))
            return
        }
        start(job, done)
    }

    fun cancel() {
        disableReaderMode()
        val cb = pendingCallback
        pendingCallback = null
        pendingJob = null
        cb?.invoke(Result.success(JSONObject().put("cancelled", true)))
    }

    private fun start(job: WriteJob?, done: (Result<JSONObject>) -> Unit) {
        val nfc = adapter
        if (nfc == null) {
            done(Result.failure(IllegalStateException("This device can't read NFC chips.")))
            return
        }
        if (!nfc.isEnabled) {
            done(Result.failure(IllegalStateException("NFC is turned off. Turn on NFC in Android Settings, then try again.")))
            return
        }
        pendingCallback = done
        pendingJob = job
        val flags = NfcAdapter.FLAG_READER_NFC_A or
            NfcAdapter.FLAG_READER_NFC_B or
            NfcAdapter.FLAG_READER_NFC_F or
            NfcAdapter.FLAG_READER_NFC_V or
            NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS
        nfc.enableReaderMode(activity, { tag -> handleTag(tag) }, flags, null)
    }

    private fun disableReaderMode() {
        runCatching { adapter?.disableReaderMode(activity) }
    }

    private fun finish(result: Result<JSONObject>) {
        disableReaderMode()
        val cb = pendingCallback
        pendingCallback = null
        pendingJob = null
        cb?.invoke(result)
    }

    private fun handleTag(tag: Tag) {
        val job = pendingJob
        val uid = bytesToHex(tag.id)
        val out = JSONObject().put("uid", uid)

        val kind = detectKind(tag)
        out.put("kind", kind)

        if (job != null) {
            if (job.expectUid != null && !job.expectUid.equals(uid, ignoreCase = true)) {
                finish(Result.failure(IllegalStateException("That's a different chip from the one you read. Use the same sticker.")))
                return
            }
            val model = readNtagModel(tag)
            if (model != null) out.put("model", model)
            handleWrite(tag, job, out)
            return
        }

        // Read path: single connection for NTAG model + raw pages 4..31 (if NfcA / Ultralight), plus NDEF records.
        val pageResult = readModelAndPages(tag)
        if (pageResult.model != null) out.put("model", pageResult.model)
        if (pageResult.pages != null) out.put("pages", Base64.encodeToString(pageResult.pages, Base64.NO_WRAP))
        out.put("pagesRead", pageResult.pagesRead)
        if (pageResult.pagesError != null) out.put("pagesError", pageResult.pagesError)

        readNdef(tag, out)
        finish(Result.success(out))
    }

    internal data class ModelAndPagesResult(
        val model: String? = null,
        val pages: ByteArray? = null,
        val pagesRead: Int = 0,
        val pagesError: String? = null,
    )

    private fun debugLogStep(cmd: String, page: Int?, error: Throwable) {
        if (!BuildConfig.DEBUG) return
        val where = if (page != null) "page $page" else "chip"
        android.util.Log.d("SpoolBook.NFC", "cmd=$cmd $where failed: ${error.javaClass.simpleName}")
    }

    private fun handleWrite(tag: Tag, job: WriteJob, out: JSONObject) {
        if (job.pages != null) {
            val nfcA = NfcA.get(tag)
            if (nfcA == null || MifareClassic.get(tag) != null) {
                finish(Result.failure(IllegalStateException("This chip can't take that format. Use an NTAG sticker.")))
                return
            }
            try {
                nfcA.connect()
                nfcA.timeout = TRANSCEIVE_TIMEOUT_MS
                val count = (job.pages.size + 3) / 4
                for (i in 0 until count) {
                    val chunk = ByteArray(4)
                    val offset = i * 4
                    val len = minOf(4, job.pages.size - offset)
                    System.arraycopy(job.pages, offset, chunk, 0, len)
                    val cmd = byteArrayOf(0xA2.toByte(), (job.startPage + i).toByte(), chunk[0], chunk[1], chunk[2], chunk[3])
                    nfcA.transceive(cmd)
                }
                finish(Result.success(out))
            } catch (e: Exception) {
                debugLogStep("WRITE", job.startPage, e)
                finish(Result.failure(IllegalStateException("Writing stopped part way: ${e.message ?: "connection lost"}. Try again.")))
            } finally {
                runCatching { nfcA.close() }
            }
            return
        }

        val ndefBytes = job.ndef ?: run {
            finish(Result.failure(IllegalStateException("This chip can't hold NFC records.")))
            return
        }
        val message = runCatching { NdefMessage(ndefBytes) }.getOrElse {
            finish(Result.failure(IllegalStateException("Invalid NFC record data.")))
            return
        }

        val ndef = Ndef.get(tag)
        if (ndef != null) {
            try {
                ndef.connect()
                if (!ndef.isWritable) {
                    finish(Result.failure(IllegalStateException("This chip is locked, so it can't be written.")))
                    return
                }
                val capacity = ndef.maxSize
                val msgLen = message.toByteArray().size
                if (capacity > 0 && msgLen > capacity) {
                    finish(Result.failure(IllegalStateException("This chip holds $capacity bytes; this needs $msgLen.")))
                    return
                }
                ndef.writeNdefMessage(message)
                finish(Result.success(out))
            } catch (e: Exception) {
                debugLogStep("WRITE_NDEF", null, e)
                finish(Result.failure(IllegalStateException("Couldn't write: ${e.message ?: "connection lost"}")))
            } finally {
                runCatching { ndef.close() }
            }
            return
        }

        val formatable = NdefFormatable.get(tag)
        if (formatable != null) {
            try {
                formatable.connect()
                formatable.format(message)
                finish(Result.success(out))
            } catch (e: Exception) {
                debugLogStep("FORMAT_NDEF", null, e)
                finish(Result.failure(IllegalStateException("Couldn't format and write: ${e.message ?: "connection lost"}")))
            } finally {
                runCatching { formatable.close() }
            }
            return
        }

        finish(Result.failure(IllegalStateException("This chip isn't set up for NFC records.")))
    }

    private fun readNdef(tag: Tag, out: JSONObject) {
        val ndef = Ndef.get(tag) ?: return
        try {
            ndef.connect()
            if (ndef.maxSize > 0) out.put("capacity", ndef.maxSize)
            out.put("writable", ndef.isWritable)
            val msg = runCatching { ndef.ndefMessage }.getOrNull()
            val arr = JSONArray()
            if (msg != null) {
                for (rec in msg.records) {
                    arr.put(encodeNdefRecord(rec))
                }
            }
            out.put("records", arr)
        } catch (e: Exception) {
            debugLogStep("READ_NDEF", null, e)
            // Keep UID + kind + pages even if NDEF read fails.
        } finally {
            runCatching { ndef.close() }
        }
    }

    private fun readNtagModel(tag: Tag): String? {
        if (MifareClassic.get(tag) != null) return null
        val nfcA = NfcA.get(tag) ?: return null
        return try {
            nfcA.connect()
            nfcA.timeout = TRANSCEIVE_TIMEOUT_MS
            val resp = nfcA.transceive(byteArrayOf(0x60))
            parseNtagGetVersion(resp)
        } catch (e: Exception) {
            debugLogStep("GET_VERSION", null, e)
            null
        } finally {
            runCatching { nfcA.close() }
        }
    }

    /**
     * Reads GET_VERSION (0x60) and raw pages 4..31 (0x30) over a single connection,
     * with a sensible timeout and one retry per page group. Keeps any pages that
     * did arrive and reports `pagesError` + `pagesRead` honestly.
     */
    private fun readModelAndPages(tag: Tag): ModelAndPagesResult {
        if (MifareClassic.get(tag) != null) return ModelAndPagesResult()

        // Prefer NfcA when available so version and raw page reads share one connection.
        val nfcA = NfcA.get(tag)
        if (nfcA != null) {
            return try {
                nfcA.connect()
                nfcA.timeout = TRANSCEIVE_TIMEOUT_MS
                val model = try {
                    parseNtagGetVersion(nfcA.transceive(byteArrayOf(0x60)))
                } catch (e: Exception) {
                    debugLogStep("GET_VERSION", null, e)
                    null
                }
                val (bytes, err) = readPageGroups(
                    onFail = { page, e -> debugLogStep("READ", page, e) },
                ) { page -> nfcA.transceive(byteArrayOf(0x30, page.toByte())) }
                ModelAndPagesResult(
                    model = model,
                    pages = bytes,
                    pagesRead = (bytes?.size ?: 0) / 4,
                    pagesError = err,
                )
            } catch (e: Exception) {
                debugLogStep("CONNECT_NFCA", null, e)
                ModelAndPagesResult(pagesError = e.javaClass.simpleName)
            } finally {
                runCatching { nfcA.close() }
            }
        }

        val ul = MifareUltralight.get(tag) ?: return ModelAndPagesResult()
        return try {
            ul.connect()
            ul.timeout = TRANSCEIVE_TIMEOUT_MS
            val (bytes, err) = readPageGroups(
                onFail = { page, e -> debugLogStep("READ", page, e) },
            ) { page -> ul.readPages(page) }
            ModelAndPagesResult(
                pages = bytes,
                pagesRead = (bytes?.size ?: 0) / 4,
                pagesError = err,
            )
        } catch (e: Exception) {
            debugLogStep("CONNECT_UL", null, e)
            ModelAndPagesResult(pagesError = e.javaClass.simpleName)
        } finally {
            runCatching { ul.close() }
        }
    }

    private fun detectKind(tag: Tag): String {
        MifareClassic.get(tag)?.let { mc ->
            return mifareClassicKind(mc.size)
        }
        if (MifareUltralight.get(tag) != null) return "NTAG / MIFARE Ultralight"
        if (NfcV.get(tag) != null) return "ISO 15693 (NFC-V)"
        if (IsoDep.get(tag) != null) return "ISO 7816"
        if (NfcF.get(tag) != null) return "FeliCa"
        if (NfcA.get(tag) != null) return "MIFARE"
        return "NFC"
    }

    companion object {
        internal const val TRANSCEIVE_TIMEOUT_MS = 1_500

        /**
         * Reads pages 4..31 in 4-page groups (16 bytes each) with 1 retry per group.
         * Stops on failure and returns whatever pages did arrive alongside a short error.
         */
        internal fun readPageGroups(
            onFail: (page: Int, error: Throwable) -> Unit = { _, _ -> },
            readFourPages: (startPage: Int) -> ByteArray,
        ): Pair<ByteArray?, String?> {
            val all = ArrayList<Byte>(112)
            var page = 4
            while (page <= 28) {
                var data: ByteArray? = null
                var lastErr: Throwable? = null
                for (attempt in 0..1) {
                    try {
                        val resp = readFourPages(page)
                        if (resp.size >= 16) {
                            data = resp
                            lastErr = null
                            break
                        }
                        lastErr = IllegalStateException("short read (${resp.size} bytes)")
                        onFail(page, lastErr)
                    } catch (e: Exception) {
                        lastErr = e
                        onFail(page, e)
                    }
                }
                if (data == null) {
                    val err = "page $page: ${lastErr?.javaClass?.simpleName ?: "read error"}"
                    return (if (all.isEmpty()) null else all.toByteArray()) to err
                }
                for (i in 0 until 16) all.add(data[i])
                page += 4
            }
            return all.toByteArray() to null
        }

        internal fun bytesToHex(bytes: ByteArray): String =
            bytes.joinToString("") { "%02X".format(it) }

        /** NTAG213/215/216 answer GET_VERSION (0x60) with 8 bytes; byte 2 == 0x04, byte 6 = size code. */
        internal fun parseNtagGetVersion(data: ByteArray): String? {
            if (data.size < 7 || data[2] != 0x04.toByte()) return null
            return when (data[6].toInt() and 0xFF) {
                0x0F -> "NTAG213"
                0x11 -> "NTAG215"
                0x13 -> "NTAG216"
                else -> null
            }
        }

        internal fun mifareClassicKind(sizeBytes: Int): String = when (sizeBytes) {
            MifareClassic.SIZE_MINI -> "MIFARE Classic Mini"
            MifareClassic.SIZE_1K -> "MIFARE Classic 1K"
            MifareClassic.SIZE_2K -> "MIFARE Classic 2K"
            MifareClassic.SIZE_4K -> "MIFARE Classic 4K"
            else -> "MIFARE Classic"
        }

        internal fun encodeNdefRecord(r: NdefRecord): JSONObject {
            val typeStr = String(r.type, Charsets.UTF_8)
            val obj = JSONObject()
                .put("tnf", r.tnf.toInt())
                .put("type", typeStr)
                .put("payload", Base64.encodeToString(r.payload, Base64.NO_WRAP))
            if (r.tnf == NdefRecord.TNF_WELL_KNOWN && typeStr == "U") {
                decodeWellKnownUri(r.payload)?.let { obj.put("uri", it) }
            }
            if (r.tnf == NdefRecord.TNF_WELL_KNOWN && typeStr == "T") {
                decodeWellKnownText(r.payload)?.let { obj.put("text", it) }
            }
            return obj
        }

        private val URI_PREFIXES = arrayOf(
            "", "http://www.", "https://www.", "http://", "https://", "tel:", "mailto:",
            "ftp://anonymous:anonymous@", "ftp://ftp.", "ftps://", "sftp://", "smb://",
            "nfs://", "ftp://", "dav://", "news:", "telnet://", "imap:", "rtsp://",
            "urn:", "pop:", "sip:", "sips:", "tftp:", "btspp://", "btl2cap://",
            "btgoep://", "tcpobex://", "irdaobex://", "file://", "urn:epc:id:",
            "urn:epc:tag:", "urn:epc:pat:", "urn:epc:raw:", "urn:epc:", "urn:nfc:",
        )

        internal fun decodeWellKnownUri(payload: ByteArray): String? {
            if (payload.isEmpty()) return null
            val code = payload[0].toInt() and 0xFF
            val prefix = if (code < URI_PREFIXES.size) URI_PREFIXES[code] else ""
            return prefix + String(payload, 1, payload.size - 1, Charsets.UTF_8)
        }

        internal fun decodeWellKnownText(payload: ByteArray): String? {
            if (payload.isEmpty()) return null
            val status = payload[0].toInt() and 0xFF
            val langLen = status and 0x3F
            if (1 + langLen > payload.size) return null
            val charset = if ((status and 0x80) != 0) Charsets.UTF_16 else Charsets.UTF_8
            return String(payload, 1 + langLen, payload.size - 1 - langLen, charset)
        }
    }
}
