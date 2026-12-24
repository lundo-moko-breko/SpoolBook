package app.spoolbook.phone

import android.Manifest
import android.content.pm.PackageManager
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DocumentScanner
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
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

@Composable
private fun CameraScannerView(
    mode: ScanMode,
    onReading: (Reading) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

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

    val executor = remember { Executors.newSingleThreadExecutor() }
    val barcodeScanner = remember(mode) {
        val opts = if (mode == ScanMode.QR) {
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
    val textRecognizer = remember(mode) {
        if (mode == ScanMode.QR) null else TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    val busy = remember { AtomicBoolean(false) }

    DisposableEffect(barcodeScanner, textRecognizer, executor) {
        onDispose {
            barcodeScanner.close()
            textRecognizer?.close()
            executor.shutdown()
        }
    }

    AndroidView(
        modifier = modifier.fillMaxSize(),
        factory = { ctx ->
            val previewView = PreviewView(ctx)
            val future = ProcessCameraProvider.getInstance(ctx)
            future.addListener(
                {
                    val provider = runCatching { future.get() }.getOrNull() ?: return@addListener
                    val preview = Preview.Builder().build().also {
                        it.surfaceProvider = previewView.surfaceProvider
                    }
                    val analysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                    analysis.setAnalyzer(executor) { imageProxy ->
                        analyzeFrame(
                            imageProxy = imageProxy,
                            busy = busy,
                            barcodeScanner = barcodeScanner,
                            textRecognizer = textRecognizer,
                            onReading = onReading,
                        )
                    }
                    runCatching {
                        provider.unbindAll()
                        provider.bindToLifecycle(
                            lifecycleOwner,
                            CameraSelector.DEFAULT_BACK_CAMERA,
                            preview,
                            analysis,
                        )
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
    onReading: (Reading) -> Unit,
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
    val input = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
    barcodeScanner.process(input)
        .addOnSuccessListener { barcodes ->
            val codes = LinkedHashMap<String, String>()
            for (b in barcodes) {
                val raw = b.rawValue?.takeIf { it.isNotBlank() } ?: continue
                codes.putIfAbsent(raw, ScannerFormats.formatName(b.format))
            }
            val codeList = codes.entries.map { it.key to it.value }
            if (textRecognizer == null) {
                if (codeList.isNotEmpty()) onReading(Reading(codes = codeList, lines = emptyList()))
                busy.set(false)
                imageProxy.close()
                return@addOnSuccessListener
            }
            textRecognizer.process(input)
                .addOnSuccessListener { text ->
                    val lines = text.textBlocks
                        .sortedBy { it.boundingBox?.top ?: 0 }
                        .flatMap { it.lines }
                        .map { it.text.trim() }
                        .filter { it.isNotEmpty() }
                    if (codeList.isNotEmpty() || lines.isNotEmpty()) {
                        onReading(Reading(codes = codeList, lines = lines))
                    }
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
    var latestReading by remember { mutableStateOf(Reading(emptyList(), emptyList())) }
    var lastCode by remember { mutableStateOf<String?>(null) }
    val seenAt = remember { mutableMapOf<String, Long>() }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .background(Color.Black),
    ) {
        CameraScannerView(
            mode = mode,
            onReading = { reading ->
                latestReading = reading
                val now = System.currentTimeMillis()
                for (code in reading.codes) {
                    val prev = seenAt[code.first]
                    seenAt[code.first] = now
                    if (prev != null && now - prev < 2500L) continue
                    lastCode = code.first
                    bridge.haptic("success")
                    bridge.send(Reading(codes = listOf(code), lines = reading.lines), kind = "code")
                }
                seenAt.entries.removeAll { now - it.value >= 10_000L }
            },
        )

        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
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
            Spacer(modifier = Modifier.weight(1f))
            Button(
                onClick = {
                    bridge.send(latestReading, kind = "label")
                    bridge.haptic("tap")
                },
            ) {
                Icon(Icons.Default.DocumentScanner, contentDescription = null)
                Spacer(modifier = Modifier.padding(horizontal = 3.dp))
                Text("Read the label")
            }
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

/** Full-screen one-shot scanner for pairing QR or a single label, mirroring iOS OneShotScanner. */
@Composable
fun OneShotScanner(
    bridge: Bridge,
    request: OneShotRequest,
) {
    var latestReading by remember { mutableStateOf(Reading(emptyList(), emptyList())) }
    var answered by remember(request.id) { mutableStateOf(false) }

    fun finish(reading: Reading?) {
        if (answered) return
        answered = true
        request.done(reading)
        bridge.oneShot = null
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        CameraScannerView(
            mode = request.mode,
            onReading = { reading ->
                latestReading = reading
                if (request.mode == ScanMode.QR && reading.codes.isNotEmpty()) {
                    finish(Reading(codes = listOf(reading.codes.first()), lines = emptyList()))
                }
            },
        )

        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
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
                Button(onClick = { finish(latestReading) }) {
                    Text("Use what's in view")
                }
            }
        }
    }
}
