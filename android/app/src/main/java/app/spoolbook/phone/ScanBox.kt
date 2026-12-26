package app.spoolbook.phone

/**
 * Pure geometry helpers for the camera scan box so only barcodes and text
 * inside the drawn frame count, and so unit tests can verify every rotation
 * and aspect ratio without a camera.
 */
object ScanBox {
    /** Normalized box edges inside the usable camera area (excluding bottom controls). */
    data class NormalizedRect(
        val left: Float,
        val top: Float,
        val right: Float,
        val bottom: Float,
    ) {
        init {
            require(left < right) { "left must be < right" }
            require(top < bottom) { "top must be < bottom" }
        }

        val width: Float get() = right - left
        val height: Float get() = bottom - top
        val centerX: Float get() = (left + right) / 2f
        val centerY: Float get() = (top + bottom) / 2f
    }

    /** Pixel or point rectangle (avoids Android framework RectF so unit tests run on the JVM). */
    data class BoxRect(
        val left: Float,
        val top: Float,
        val right: Float,
        val bottom: Float,
    ) {
        val width: Float get() = right - left
        val height: Float get() = bottom - top
        val centerX: Float get() = (left + right) / 2f
        val centerY: Float get() = (top + bottom) / 2f

        fun contains(x: Float, y: Float): Boolean =
            x >= left && x <= right && y >= top && y <= bottom

        fun distanceSqToCenter(x: Float, y: Float): Float {
            val dx = x - centerX
            val dy = y - centerY
            return dx * dx + dy * dy
        }
    }

    /**
     * Normalized box fractions for each mode, matching `.scan-aim` on the web:
     * - Codes / QR: wide horizontal window.
     * - Label: taller window for multi-line printed text + barcode.
     */
    fun fraction(mode: ScanMode): NormalizedRect = when (mode) {
        ScanMode.CODES, ScanMode.QR -> NormalizedRect(
            left = 0.08f,
            top = 0.22f,
            right = 0.92f,
            bottom = 0.78f,
        )
        ScanMode.LABEL -> NormalizedRect(
            left = 0.06f,
            top = 0.08f,
            right = 0.94f,
            bottom = 0.92f,
        )
    }

    /**
     * Computes the scan box in view coordinates, staying clear of [bottomReserve]
     * (the control bar height at the bottom of the panel) and [topReserve].
     */
    fun viewRect(
        viewWidth: Float,
        viewHeight: Float,
        mode: ScanMode,
        topReserve: Float = 0f,
        bottomReserve: Float = 0f,
        horizontalInset: Float = 0f,
        rightInset: Float = horizontalInset,
    ): BoxRect {
        val usableW = (viewWidth - horizontalInset - rightInset).coerceAtLeast(1f)
        val usableH = (viewHeight - topReserve - bottomReserve).coerceAtLeast(1f)
        val f = fraction(mode)
        return BoxRect(
            left = horizontalInset + usableW * f.left,
            top = topReserve + usableH * f.top,
            right = horizontalInset + usableW * f.right,
            bottom = topReserve + usableH * f.bottom,
        )
    }

    /** Upright dimensions of a raw camera buffer after applying [rotationDegrees]. */
    fun uprightSize(frameWidth: Int, frameHeight: Int, rotationDegrees: Int): Pair<Float, Float> {
        val rot = ((rotationDegrees % 360) + 360) % 360
        return if (rot == 90 || rot == 270) {
            frameHeight.toFloat() to frameWidth.toFloat()
        } else {
            frameWidth.toFloat() to frameHeight.toFloat()
        }
    }

    /**
     * Maps a box drawn in view coordinates into the upright (rotated) image
     * coordinate space used by ML Kit, assuming `PreviewView.ScaleType.FILL_CENTER`.
     */
    fun imageBoxRect(
        frameWidth: Int,
        frameHeight: Int,
        rotationDegrees: Int,
        viewWidth: Float,
        viewHeight: Float,
        boxInView: BoxRect,
    ): BoxRect {
        val (imgW, imgH) = uprightSize(frameWidth, frameHeight, rotationDegrees)
        if (imgW <= 0f || imgH <= 0f || viewWidth <= 0f || viewHeight <= 0f) {
            return BoxRect(0f, 0f, imgW.coerceAtLeast(0f), imgH.coerceAtLeast(0f))
        }
        // FILL_CENTER scales uniformly by the larger ratio so the image fills the view, then center-crops.
        val scale = maxOf(viewWidth / imgW, viewHeight / imgH)
        val offsetX = (viewWidth - imgW * scale) / 2f
        val offsetY = (viewHeight - imgH * scale) / 2f

        val left = ((boxInView.left - offsetX) / scale).coerceIn(0f, imgW)
        val top = ((boxInView.top - offsetY) / scale).coerceIn(0f, imgH)
        val right = ((boxInView.right - offsetX) / scale).coerceIn(0f, imgW)
        val bottom = ((boxInView.bottom - offsetY) / scale).coerceIn(0f, imgH)
        return BoxRect(left, top, right, bottom)
    }

    /** Returns true when a bounding box's center falls inside [imageBox]. */
    fun isCenterInside(
        left: Number,
        top: Number,
        right: Number,
        bottom: Number,
        imageBox: BoxRect,
    ): Boolean {
        val cx = (left.toFloat() + right.toFloat()) / 2f
        val cy = (top.toFloat() + bottom.toFloat()) / 2f
        return imageBox.contains(cx, cy)
    }

    /**
     * Filters and sorts items whose centers lie inside [imageBox], placing the
     * item closest to the box center first.
     */
    fun <T> selectInsideSorted(
        items: List<T>,
        imageBox: BoxRect,
        boundsOf: (T) -> BoxRect?,
    ): List<T> = items.mapNotNull { item ->
        val b = boundsOf(item) ?: return@mapNotNull null
        val cx = b.centerX
        val cy = b.centerY
        if (!imageBox.contains(cx, cy)) return@mapNotNull null
        item to imageBox.distanceSqToCenter(cx, cy)
    }
        .sortedBy { it.second }
        .map { it.first }
}
