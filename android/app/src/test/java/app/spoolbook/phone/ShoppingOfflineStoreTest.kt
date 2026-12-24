package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

private class FakeXorCipher : OfflineCipher {
    override fun encrypt(plain: ByteArray): ByteArray = ByteArray(plain.size) { (plain[it].toInt() xor 0x5A).toByte() }
    override fun decrypt(blob: ByteArray): ByteArray = ByteArray(blob.size) { (blob[it].toInt() xor 0x5A).toByte() }
}

class ShoppingOfflineStoreTest {
    private fun newStore(): Pair<ShoppingOfflineStore, java.io.File> {
        val dir = Files.createTempDirectory("sb-shop-off-test").toFile()
        return ShoppingOfflineStore(dir, FakeXorCipher()) to dir
    }

    @Test
    fun perServerSeparationNeverMixesCopiesOrQueues() {
        val (store, dir) = newStore()
        try {
            assertTrue(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", true, """{"version":1,"savedAt":"2026-12-24T12:00:00Z"}"""))
            assertTrue(store.saveCopy("srv-b", "https://hub-b.local:8443", "https://hub-b.local:8443", true, """{"version":1,"savedAt":"2026-12-24T13:00:00Z"}"""))
            assertTrue(store.enqueueEntry("srv-a", """{"entry_id":"e1","item_id":"i1","kind":"tick"}"""))

            assertTrue(store.readCopy("srv-a")!!.contains("12:00:00Z"))
            assertTrue(store.readCopy("srv-b")!!.contains("13:00:00Z"))
            assertEquals(1, store.meta("srv-a").pendingCount)
            assertEquals(0, store.meta("srv-b").pendingCount)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun wrongOriginAndSubframeAreRefused() {
        val (store, dir) = newStore()
        try {
            val copy = """{"version":1,"savedAt":"2026-12-24T12:00:00Z"}"""
            assertFalse(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://evil.example", true, copy))
            assertFalse(store.saveCopy("srv-a", "https://hub-a.local:8443", DemoAssets.ORIGIN, true, copy))
            assertFalse(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", false, copy))
            assertNull(store.readCopy("srv-a"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun sizeLimitIsEnforced() {
        val (store, dir) = newStore()
        try {
            val tooBig = "x".repeat(ShoppingOfflineStore.MAX_COPY_BYTES + 10)
            assertFalse(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", true, tooBig))
            assertNull(store.readCopy("srv-a"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun restartKeepsQueueAndConfirmDeletesOnlyOneEntry() {
        val dir = Files.createTempDirectory("sb-shop-off-restart").toFile()
        try {
            val first = ShoppingOfflineStore(dir, FakeXorCipher())
            assertTrue(first.enqueueEntry("srv-a", """{"entry_id":"e1","item_id":"i1","kind":"tick"}"""))
            assertTrue(first.enqueueEntry("srv-a", """{"entry_id":"e2","item_id":"i2","kind":"qty"}"""))
            // Duplicate entry_id is idempotent
            assertTrue(first.enqueueEntry("srv-a", """{"entry_id":"e1","item_id":"i1","kind":"tick"}"""))

            val restarted = ShoppingOfflineStore(dir, FakeXorCipher())
            assertEquals(2, restarted.meta("srv-a").pendingCount)
            assertTrue(restarted.confirmEntry("srv-a", "e1"))
            assertEquals(1, restarted.meta("srv-a").pendingCount)
            assertTrue(restarted.readQueue("srv-a").contains("e2"))
            assertFalse(restarted.readQueue("srv-a").contains("e1"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun offSwitchDeletesCopyAndRemoveResetCleanUp() {
        val (store, dir) = newStore()
        try {
            assertTrue(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", true, """{"version":1,"savedAt":"2026-12-24T12:00:00Z"}"""))
            assertTrue(store.enqueueEntry("srv-a", """{"entry_id":"e1","item_id":"i1","kind":"tick"}"""))

            store.setEnabled("srv-a", false)
            assertFalse(store.isEnabled("srv-a"))
            assertNull(store.readCopy("srv-a"))
            assertFalse(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", true, """{"version":1}"""))

            store.removeServer("srv-a")
            assertEquals(0, store.meta("srv-a").pendingCount)

            store.resetAll()
            assertFalse(dir.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun removeDataDeletesCopyAndQueueAndTurnsSwitchOff() {
        val (store, dir) = newStore()
        try {
            assertTrue(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", true, """{"version":1,"savedAt":"2026-12-24T12:00:00Z"}"""))
            assertTrue(store.enqueueEntry("srv-a", """{"entry_id":"e1","item_id":"i1","kind":"tick"}"""))

            store.removeData("srv-a")
            assertFalse(store.isEnabled("srv-a"))
            assertNull(store.readCopy("srv-a"))
            assertEquals(0, store.meta("srv-a").pendingCount)
            assertFalse(store.meta("srv-a").queueError)
            assertFalse(store.saveCopy("srv-a", "https://hub-a.local:8443", "https://hub-a.local:8443", true, """{"version":1}"""))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun unreadableQueueFailsClosedAndRefusesOverwrite() {
        val (store, dir) = newStore()
        try {
            assertTrue(store.enqueueEntry("srv-a", """{"entry_id":"e1","item_id":"i1","kind":"tick"}"""))
            val queueFile = dir.walkTopDown().first { it.name == "queue.bin" }
            val corrupt = byteArrayOf(1, 2, 3, 4, 5)
            queueFile.writeBytes(corrupt)

            val meta = store.meta("srv-a")
            assertTrue(meta.queueError)
            assertEquals(0, meta.pendingCount)
            assertNull(store.readQueueStrict("srv-a"))
            assertEquals("null", store.readQueue("srv-a"))
            assertFalse(store.enqueueEntry("srv-a", """{"entry_id":"e2","item_id":"i2","kind":"tick"}"""))
            assertFalse(store.confirmEntry("srv-a", "e1"))
            // Original corrupt file is preserved instead of overwritten with a smaller queue.
            assertTrue(queueFile.readBytes().contentEquals(corrupt))
        } finally {
            dir.deleteRecursively()
        }
    }
}
