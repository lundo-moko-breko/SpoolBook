package app.spoolbook.phone

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.util.Log
import android.util.Size
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DocumentScanner
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size as ComposeSize
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.delay

/**
 * Mirrors ios/SpoolBook/Scanner.swift using CameraX + ML Kit Barcode Scanning
 * and ML Kit Text Recognition v2.
 */
object ScannerFormats {
    /** Maps ML Kit barcode format constants directly to app/src/native.ts names. */
    fun formatName(format: Int): String = when (format) {
        Barcode.FORMAT_EAN_13 -> "ean_13"
        Barcode.FORMAT_EAN_8 -> "ean_8"
        Barcode.FORMAT_UPC_A -> "upc_a"
        Barcode.FORMAT_UPC_E -> "upc_e"
        Barcode.FORMAT_CODE_128 -> "code_128"
        Barcode.FORMAT_CODE_39 -> "code_39"
        Barcode.FORMAT_QR_CODE -> "qr_code"
        Barcode.FORMAT_DATA_MATRIX -> "data_matrix"
        Barcode.FORMAT_PDF417 -> "pdf417"
        Barcode.FORMAT_AZTEC -> "aztec"
        Barcode.FORMAT_ITF -> "itf"
        else -> "unknown"
    }
}

private val LOCKED_GREEN = Color(0xFF3DDC84)

/** Matches `.scan-aim` in the web scanner: dimmed outside, clear rounded window, four corner ticks. */
@Composable
private fun ScanBoxOverlay(
    box: ScanBox.BoxRect,
    locked: Boolean,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val cornerRadiusPx = with(density) { 12.dp.toPx() }
    val cornerArmPx = with(density) { 28.dp.toPx() }
    val cornerStrokePx = with(density) { 4.dp.toPx() }
    val borderStrokePx = with(density) { 1.dp.toPx() }

    Canvas(
        modifier = modifier
            .fillMaxSize()
            .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen),
    ) {
        // Dim the entire preview area.
        drawRect(color = Color.Black.copy(alpha = 0.42f))

        val topLeft = Offset(box.left, box.top)
        val rectSize = ComposeSize(box.width, box.height)
        val radius = CornerRadius(cornerRadiusPx, cornerRadiusPx)

        // Punch a clear hole for the scan box.
        drawRoundRect(
            color = Color.Transparent,
            topLeft = topLeft,
            size = rectSize,
            cornerRadius = radius,
            blendMode = BlendMode.Clear,
        )

        val aimColor = if (locked) LOCKED_GREEN else Color.White
        val borderColor = if (locked) LOCKED_GREEN else Color.White.copy(alpha = 0.35f)
        drawRoundRect(
            color = borderColor,
            topLeft = topLeft,
            size = rectSize,
            cornerRadius = radius,
            style = Stroke(width = borderStrokePx),
        )

        val arm = minOf(cornerArmPx, box.width / 3f, box.height / 3f)
        val stroke = Stroke(width = cornerStrokePx, cap = StrokeCap.Round)
        val l = box.left
        val t = box.top
        val r = box.right
        val b = box.bottom

        // Top-left
        drawLine(aimColor, Offset(l, t + arm), Offset(l, t), strokeWidth = stroke.width, cap = stroke.cap)
        drawLine(aimColor, Offset(l, t), Offset(l + arm, t), strokeWidth = stroke.width, cap = stroke.cap)
        // Top-right
        drawLine(aimColor, Offset(r - arm, t), Offset(r, t), strokeWidth = stroke.width, cap = stroke.cap)
        drawLine(aimColor, Offset(r, t), Offset(r, t + arm), strokeWidth = stroke.width, cap = stroke.cap)
        // Bottom-left
        drawLine(aimColor, Offset(l, b - arm), Offset(l, b), strokeWidth = stroke.width, cap = stroke.cap)
        drawLine(aimColor, Offset(l, b), Offset(l + arm, b), strokeWidth = stroke.width, cap = stroke.cap)
        // Bottom-right
        drawLine(aimColor, Offset(r - arm, b), Offset(r, b), strokeWidth = stroke.width, cap = stroke.cap)
        drawLine(aimColor, Offset(r, b - arm), Offset(r, b), strokeWidth = stroke.width, cap = stroke.cap)
    }
}

@SuppressLint("ClickableViewAccessibility")
@Composable
private fun CameraScannerView(
    mode: ScanMode,
    viewBox: ScanBox.BoxRect,
    onReading: (Reading) -> Unit,
    onTextStatus: (ready: Boolean, failed: Boolean) -> Unit = { _, _ -> },
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentMode by rememberUpdatedState(mode)
    val viewBoxRef = remember { AtomicReference(viewBox) }
    viewBoxRef.set(viewBox)
    val viewSizeRef = remember { AtomicReference(0f to 0f) }
    val onReadingRef = rememberUpdatedState(onReading)
    val onTextStatusRef = rememberUpdatedState(onTextStatus)

    var hasPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED,
        )
    }
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        hasPermission = granted
    }

    LaunchedEffect(Unit) {
        if (!hasPermission) {
            context.getSharedPreferences("spoolbook_prefs", android.content.Context.MODE_PRIVATE)
                .edit().putBoolean("camera_permission_asked", true).apply()
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    if (!hasPermission) {
        Box(
            modifier = modifier
                .fillMaxSize()
                .background(Color.Black),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(24.dp),
            ) {
                Text(
                    "SpoolBook needs camera access to scan barcodes and labels.",
                    color = Color.White,
                )
                Button(onClick = {
                    context.getSharedPreferences("spoolbook_prefs", android.content.Context.MODE_PRIVATE)
                        .edit().putBoolean("camera_permission_asked", true).apply()
                    permissionLauncher.launch(Manifest.permission.CAMERA)
                }) {
                    Text("Allow camera")
                }
            }
        }
        return
    }

    // Keep executor and ML Kit clients alive across Barcode <-> Label switches so the camera never restarts.
    val isQrOnly = mode == ScanMode.QR
    val executor = remember { Executors.newSingleThreadExecutor() }
    val barcodeScanner = remember(isQrOnly) {
        val opts = if (isQrOnly) {
            BarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .build()
        } else {
            BarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_ALL_FORMATS)
                .build()
        }
        BarcodeScanning.getClient(opts)
    }
    val textRecognizer = remember(isQrOnly) {
        if (isQrOnly) null else TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    val busy = remember { AtomicBoolean(false) }
    val closed = remember { AtomicBoolean(false) }
    val activeCamera = remember { AtomicReference<Camera?>(null) }

    DisposableEffect(barcodeScanner, textRecognizer, executor) {
        onDispose {
            closed.set(true)
            runCatching { barcodeScanner.close() }
            runCatching { textRecognizer?.close() }
            executor.shutdown()
        }
    }

    AndroidView(
        modifier = modifier
            .fillMaxSize()
            .onSizeChanged { sz ->
                viewSizeRef.set(sz.width.toFloat() to sz.height.toFloat())
            },
        factory = { ctx ->
            val previewView = PreviewView(ctx).apply {
                scaleType = PreviewView.ScaleType.FILL_CENTER
                implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            }

            // Pinch-to-zoom and tap-to-focus.
            val scaleDetector = ScaleGestureDetector(
                ctx,
                object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
                    override fun onScale(detector: ScaleGestureDetector): Boolean {
                        val cam = activeCamera.get() ?: return false
                        val zoom = cam.cameraInfo.zoomState.value ?: return false
                        val next = (zoom.zoomRatio * detector.scaleFactor)
                            .coerceIn(zoom.minZoomRatio, zoom.maxZoomRatio)
                        cam.cameraControl.setZoomRatio(next)
                        return true
                    }
                },
            )
            previewView.setOnTouchListener { v, event ->
                scaleDetector.onTouchEvent(event)
                if (!scaleDetector.isInProgress && event.action == MotionEvent.ACTION_UP) {
                    val cam = activeCamera.get()
                    if (cam != null) {
                        val point = previewView.meteringPointFactory.createPoint(event.x, event.y)
                        val action = FocusMeteringAction.Builder(point).build()
                        cam.cameraControl.startFocusAndMetering(action)
                    }
                    v.performClick()
                }
                true
            }

            val future = ProcessCameraProvider.getInstance(ctx)
            future.addListener(
                {
                    if (closed.get()) return@addListener
                    val provider = runCatching { future.get() }.getOrNull() ?: return@addListener
                    // Both streams get the same shape, so they show the same part of the scene and
                    // ScanBox can work out what's in the box from the view's size, also after a turn.
                    val resolutionSelector = ResolutionSelector.Builder()
                        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
                        .setResolutionStrategy(
                            ResolutionStrategy(
                                Size(1280, 720),
                                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                            ),
                        )
                        .build()

                    val preview = Preview.Builder()
                        .setResolutionSelector(resolutionSelector)
                        .build()
                        .also { it.surfaceProvider = previewView.surfaceProvider }

                    val analysis = ImageAnalysis.Builder()
                        .setResolutionSelector(resolutionSelector)
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()

                    analysis.setAnalyzer(executor) { imageProxy ->
                        if (closed.get()) {
                            imageProxy.close()
                            return@setAnalyzer
                        }
                        val (vw, vh) = viewSizeRef.get()
                        // The activity isn't restarted when the phone turns, so follow the screen here.
                        previewView.display?.rotation?.let {
                            if (analysis.targetRotation != it) {
                                analysis.targetRotation = it
                                previewView.post { preview.targetRotation = it }
                            }
                        }
                        analyzeFrame(
                            imageProxy = imageProxy,
                            busy = busy,
                            barcodeScanner = barcodeScanner,
                            textRecognizer = textRecognizer,
                            textAlways = currentMode == ScanMode.LABEL,
                            viewWidth = vw,
                            viewHeight = vh,
                            boxInView = viewBoxRef.get(),
                            onReading = { reading -> onReadingRef.value(reading) },
                            onTextStatus = { ready, failed -> onTextStatusRef.value(ready, failed) },
                        )
                    }

                    runCatching {
                        provider.unbindAll()
                        val camera = provider.bindToLifecycle(
                            lifecycleOwner,
                            CameraSelector.DEFAULT_BACK_CAMERA,
                            preview,
                            analysis,
                        )
                        activeCamera.set(camera)
                    }.onFailure { e ->
                        Log.e("SpoolBook.Scanner", "Camera bind failed: ${e.message}")
                    }
                },
                ContextCompat.getMainExecutor(ctx),
            )
            previewView
        },
    )
}

@OptIn(ExperimentalGetImage::class)
private fun analyzeFrame(
    imageProxy: ImageProxy,
    busy: AtomicBoolean,
    barcodeScanner: com.google.mlkit.vision.barcode.BarcodeScanner,
    textRecognizer: com.google.mlkit.vision.text.TextRecognizer?,
    textAlways: Boolean,
    viewWidth: Float,
    viewHeight: Float,
    boxInView: ScanBox.BoxRect,
    onReading: (Reading) -> Unit,
    onTextStatus: (ready: Boolean, failed: Boolean) -> Unit,
) {
    if (!busy.compareAndSet(false, true)) {
        imageProxy.close()
        return
    }
    val mediaImage = imageProxy.image
    if (mediaImage == null) {
        busy.set(false)
        imageProxy.close()
        return
    }

    val rotation = imageProxy.imageInfo.rotationDegrees
    val imageBox = ScanBox.imageBoxRect(
        frameWidth = imageProxy.width,
        frameHeight = imageProxy.height,
        rotationDegrees = rotation,
        viewWidth = viewWidth,
        viewHeight = viewHeight,
        boxInView = boxInView,
    )

    val input = InputImage.fromMediaImage(mediaImage, rotation)
    barcodeScanner.process(input)
        .addOnSuccessListener { barcodes ->
            // Keep only barcodes whose center falls inside the drawn box, closest to center first.
            val insideBarcodes = ScanBox.selectInsideSorted(barcodes, imageBox) { b ->
                val rect = b.boundingBox ?: return@selectInsideSorted null
                ScanBox.BoxRect(rect.left.toFloat(), rect.top.toFloat(), rect.right.toFloat(), rect.bottom.toFloat())
            }
            val codes = LinkedHashMap<String, String>()
            for (b in insideBarcodes) {
                val raw = b.rawValue?.takeIf { it.isNotBlank() } ?: continue
                codes.putIfAbsent(raw, ScannerFormats.formatName(b.format))
            }
            val codeList = codes.entries.map { it.key to it.value }

            // A code goes out with the text around it, so the page can work out what an unknown box is.
            if (textRecognizer == null || (!textAlways && codeList.isEmpty())) {
                onReading(Reading(codes = codeList, lines = emptyList()))
                busy.set(false)
                imageProxy.close()
                return@addOnSuccessListener
            }

            textRecognizer.process(input)
                .addOnSuccessListener { text ->
                    onTextStatus(true, false)
                    val lines = text.textBlocks
                        .flatMap { it.lines }
                        .filter { line ->
                            val rect = line.boundingBox ?: return@filter false
                            ScanBox.isCenterInside(rect.left, rect.top, rect.right, rect.bottom, imageBox)
                        }
                        .sortedBy { it.boundingBox?.top ?: 0 }
                        .map { it.text.trim() }
                        .filter { it.isNotEmpty() }
                    onReading(Reading(codes = codeList, lines = lines))
                }
                .addOnFailureListener { e ->
                    Log.w("SpoolBook.Scanner", "Text read failed (${e.javaClass.simpleName})")
                    onTextStatus(false, true)
                    // Still pass any detected codes on if text reading fails.
                    onReading(Reading(codes = codeList, lines = emptyList()))
                }
                .addOnCompleteListener {
                    busy.set(false)
                    imageProxy.close()
                }
        }
        .addOnFailureListener {
            busy.set(false)
            imageProxy.close()
        }
}

/** Live scanner panel sitting above the Hub WebView, mirroring iOS ScannerPanel. */
@Composable
fun ScannerPanel(
    bridge: Bridge,
    mode: ScanMode,
    modifier: Modifier = Modifier,
) {
    var activeMode by remember { mutableStateOf(if (mode == ScanMode.LABEL) ScanMode.LABEL else ScanMode.CODES) }
    var latestReading by remember { mutableStateOf(Reading(emptyList(), emptyList())) }
    val memory = remember { LabelMemory() }
    var lastCode by remember { mutableStateOf<String?>(null) }
    var lockFlash by remember { mutableStateOf(false) }
    var textReady by remember { mutableStateOf(false) }
    var textFailed by remember { mutableStateOf(false) }
    var bottomBarHeightPx by remember { mutableFloatStateOf(0f) }
    val seenAt = remember { mutableMapOf<String, Long>() }

    // If the Hub opens the panel specifically for label or codes, follow that.
    LaunchedEffect(mode) {
        val next = if (mode == ScanMode.LABEL) ScanMode.LABEL else ScanMode.CODES
        if (next != activeMode) {
            activeMode = next
            latestReading = Reading(emptyList(), emptyList())
            memory.clear()
            seenAt.clear()
            lastCode = null
        }
    }

    LaunchedEffect(lockFlash) {
        if (lockFlash) {
            delay(350L)
            lockFlash = false
        }
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .background(Color.Black),
    ) {
        val density = LocalDensity.current
        val wPx = with(density) { maxWidth.toPx() }
        val hPx = with(density) { maxHeight.toPx() }
        val reserve = if (bottomBarHeightPx > 0f) bottomBarHeightPx else with(density) { 64.dp.toPx() }
        val boxRect = ScanBox.viewRect(
            viewWidth = wPx,
            viewHeight = hPx,
            mode = activeMode,
            bottomReserve = reserve,
        )

        CameraScannerView(
            mode = activeMode,
            viewBox = boxRect,
            onTextStatus = { ready, failed ->
                textReady = ready
                textFailed = failed
            },
            onReading = { reading ->
                // Also keeps one empty frame from switching the button off under a finger.
                val at = System.currentTimeMillis()
                memory.add(reading, at)
                latestReading = memory.merged(at)
                // In Label mode no code is ever sent by itself.
                if (activeMode == ScanMode.LABEL) return@CameraScannerView
                val code = reading.codes.firstOrNull() ?: return@CameraScannerView
                val now = System.currentTimeMillis()
                val prev = seenAt[code.first]
                seenAt[code.first] = now
                seenAt.entries.removeAll { now - it.value >= 10_000L }
                if (prev != null && now - prev < 2500L) return@CameraScannerView
                lastCode = code.first
                lockFlash = true
                bridge.haptic("success")
                bridge.send(Reading(codes = listOf(code), lines = reading.lines), kind = "code")
            },
        )

        ScanBoxOverlay(box = boxRect, locked = lockFlash)

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { bottomBarHeightPx = it.height.toFloat() }
                .background(Color.Black.copy(alpha = 0.55f))
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (activeMode == ScanMode.LABEL) {
                val hasContent = latestReading.codes.isNotEmpty() || latestReading.lines.isNotEmpty()
                val statusText = when {
                    textFailed -> "The text reader isn't ready. Android may still be downloading it."
                    !textReady && !hasContent -> "Starting text reader…"
                    !hasContent -> "Point at a label"
                    else -> null
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (statusText != null) {
                        Text(
                            text = statusText,
                            color = Color.White.copy(alpha = 0.85f),
                            fontSize = 12.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    } else {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                    Button(
                        enabled = hasContent,
                        onClick = {
                            if (!hasContent) return@Button
                            bridge.send(latestReading, kind = "label")
                            bridge.haptic("tap")
                        },
                    ) {
                        Icon(Icons.Default.DocumentScanner, contentDescription = null)
                        Spacer(modifier = Modifier.padding(horizontal = 3.dp))
                        Text("Read this label")
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // Barcode / Label mode switch
                Surface(
                    shape = RoundedCornerShape(50),
                    color = Color.White.copy(alpha = 0.16f),
                ) {
                    Row(modifier = Modifier.padding(2.dp)) {
                        ModeChip(
                            label = "Barcode",
                            selected = activeMode == ScanMode.CODES,
                            onClick = {
                                if (activeMode != ScanMode.CODES) {
                                    activeMode = ScanMode.CODES
                                    bridge.panel = ScanMode.CODES
                                    latestReading = Reading(emptyList(), emptyList())
                                    memory.clear()
                                    seenAt.clear()
                                    lastCode = null
                                }
                            },
                        )
                        ModeChip(
                            label = "Label",
                            selected = activeMode == ScanMode.LABEL,
                            onClick = {
                                if (activeMode != ScanMode.LABEL) {
                                    activeMode = ScanMode.LABEL
                                    bridge.panel = ScanMode.LABEL
                                    latestReading = Reading(emptyList(), emptyList())
                                    memory.clear()
                                    lastCode = null
                                    textReady = false
                                    textFailed = false
                                }
                            },
                        )
                    }
                }

                if (ServerStore.servers().size >= 2) {
                    Surface(
                        shape = RoundedCornerShape(50),
                        color = Color.Black.copy(alpha = 0.65f),
                    ) {
                        Text(
                            text = ServerStore.displayName(ServerStore.activeServer()),
                            color = Color.White,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                }
                if (activeMode == ScanMode.CODES) {
                    lastCode?.let { code ->
                        Surface(
                            shape = RoundedCornerShape(50),
                            color = Color.Black.copy(alpha = 0.65f),
                        ) {
                            Text(
                                text = code,
                                color = Color.White,
                                fontSize = 12.sp,
                                fontFamily = FontFamily.Monospace,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.weight(1f))
                IconButton(onClick = { bridge.stopPanel() }) {
                    Icon(
                        Icons.Default.Close,
                        contentDescription = "Stop scanning",
                        tint = Color.White,
                    )
                }
            }
        }
    }
}

@Composable
private fun ModeChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    TextButton(
        onClick = onClick,
        shape = RoundedCornerShape(50),
        colors = ButtonDefaults.textButtonColors(
            containerColor = if (selected) Color.White else Color.Transparent,
            contentColor = if (selected) Color.Black else Color.White,
        ),
        modifier = Modifier.height(34.dp),
    ) {
        Text(label, fontSize = 12.sp, maxLines = 1)
    }
}

/** Full-screen one-shot scanner for pairing QR or a single label, mirroring iOS OneShotScanner. */
@Composable
fun OneShotScanner(
    bridge: Bridge,
    request: OneShotRequest,
) {
    var latestReading by remember { mutableStateOf(Reading(emptyList(), emptyList())) }
    val memory = remember(request.id) { LabelMemory() }
    var answered by remember(request.id) { mutableStateOf(false) }
    var bottomBarHeightPx by remember { mutableFloatStateOf(0f) }

    fun finish(reading: Reading?) {
        if (answered) return
        answered = true
        request.done(reading)
        bridge.oneShot = null
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        val density = LocalDensity.current
        val wPx = with(density) { maxWidth.toPx() }
        val hPx = with(density) { maxHeight.toPx() }
        val reserve = if (bottomBarHeightPx > 0f) bottomBarHeightPx else with(density) { 80.dp.toPx() }
        val boxRect = ScanBox.viewRect(
            viewWidth = wPx,
            viewHeight = hPx,
            mode = request.mode,
            bottomReserve = reserve,
        )

        CameraScannerView(
            mode = request.mode,
            viewBox = boxRect,
            onReading = { reading ->
                val at = System.currentTimeMillis()
                memory.add(reading, at)
                latestReading = memory.merged(at)
                if (request.mode == ScanMode.QR && reading.codes.isNotEmpty()) {
                    finish(Reading(codes = listOf(reading.codes.first()), lines = emptyList()))
                }
            },
        )

        ScanBoxOverlay(box = boxRect, locked = answered)

        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { bottomBarHeightPx = it.height.toFloat() }
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedButton(onClick = { finish(null) }) {
                Text("Cancel", color = Color.White)
            }
            if (request.mode == ScanMode.LABEL && ServerStore.servers().size >= 2) {
                Surface(
                    shape = RoundedCornerShape(50),
                    color = Color.Black.copy(alpha = 0.65f),
                ) {
                    Text(
                        text = ServerStore.displayName(ServerStore.activeServer()),
                        color = Color.White,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }
            if (request.mode == ScanMode.LABEL) {
                val hasContent = latestReading.codes.isNotEmpty() || latestReading.lines.isNotEmpty()
                Button(
                    enabled = hasContent,
                    onClick = { finish(latestReading) },
                ) {
                    Text("Use what's in view")
                }
            }
        }
    }
}
