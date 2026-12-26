import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Single shared version source with iOS (ios/project.yml reads this same file).
val versionFile = rootProject.file("../phone-version.xcconfig")
if (!versionFile.isFile) {
    throw GradleException("Missing shared version file: ${versionFile.absolutePath}")
}
val versionProps = Properties().apply {
    versionFile.inputStream().use { load(it) }
}
val appVersionName = versionProps.getProperty("MARKETING_VERSION")?.trim().orEmpty()
val appVersionCode = versionProps.getProperty("CURRENT_PROJECT_VERSION")?.trim()?.toIntOrNull()
if (appVersionName.isEmpty() || appVersionCode == null || appVersionCode < 1) {
    throw GradleException(
        "phone-version.xcconfig must define non-empty MARKETING_VERSION and positive integer CURRENT_PROJECT_VERSION."
    )
}

// Release signing reads from environment variables first, then ignored android/keystore.properties.
val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.isFile) {
        keystorePropsFile.inputStream().use { load(it) }
    }
}
fun signingValue(envKey: String, propKey: String): String? =
    System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty(propKey)?.trim()?.takeIf { it.isNotBlank() }

val releaseStoreFilePath = signingValue("SPOOLBOOK_UPLOAD_STORE_FILE", "storeFile")
val releaseStorePassword = signingValue("SPOOLBOOK_UPLOAD_STORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingValue("SPOOLBOOK_UPLOAD_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingValue("SPOOLBOOK_UPLOAD_KEY_PASSWORD", "keyPassword")
val releaseStoreFile = releaseStoreFilePath?.let { path ->
    val f = File(path)
    if (f.isAbsolute) f else rootProject.file(path)
}
val hasReleaseSigning = releaseStoreFile != null &&
    releaseStoreFile.isFile &&
    releaseStorePassword != null &&
    releaseKeyAlias != null &&
    releaseKeyPassword != null

android {
    namespace = "app.spoolbook.phone"
    compileSdk = 37
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "app.spoolbook.phone"
        minSdk = 26
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName
    }

    signingConfigs {
        create("release") {
            if (hasReleaseSigning) {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            // Kept false so camera/ML Kit scanning, NFC dispatch, and the WebView JS bridge work without keep-rule risk.
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    sourceSets {
        getByName("main") {
            // A plain folder: the source set API takes no providers. preBuild fills it (copyDemoAssets).
            assets.srcDir(layout.buildDirectory.dir("generated/demoAssets").get().asFile)
            assets.srcDir(layout.buildDirectory.dir("generated/shoppingOfflineAssets").get().asFile)
        }
    }
}

val demoSourceDir = rootProject.layout.projectDirectory.dir("../app/dist-demo")
val demoAssetsOutDir = layout.buildDirectory.dir("generated/demoAssets/demo")

val copyDemoAssets by tasks.registering(Sync::class) {
    description = "Copies built web demo files from app/dist-demo into generated Android assets/demo/."
    into(demoAssetsOutDir)
    if (demoSourceDir.file("index.html").asFile.isFile) {
        from(demoSourceDir)
    }
}

val verifyDemoAssetsForRelease by tasks.registering {
    description = "Fails Release builds when app/dist-demo has not been built."
    doLast {
        if (!demoSourceDir.file("index.html").asFile.isFile) {
            throw GradleException(
                "Release build requires app/dist-demo/index.html. Run 'npm --prefix app run build:demo' first."
            )
        }
    }
}

val shoppingOfflineSourceDir = rootProject.layout.projectDirectory.dir("../app/dist-shopping-offline")
val shoppingOfflineAssetsOutDir = layout.buildDirectory.dir("generated/shoppingOfflineAssets/shopping-offline")

val copyShoppingOfflineAssets by tasks.registering(Sync::class) {
    description = "Copies built offline Shopping web files from app/dist-shopping-offline into generated Android assets/shopping-offline/."
    into(shoppingOfflineAssetsOutDir)
    if (shoppingOfflineSourceDir.file("offline-shopping.html").asFile.isFile) {
        from(shoppingOfflineSourceDir)
    }
}

val verifyShoppingOfflineAssetsForRelease by tasks.registering {
    description = "Fails Release builds when app/dist-shopping-offline has not been built."
    doLast {
        if (!shoppingOfflineSourceDir.file("offline-shopping.html").asFile.isFile) {
            throw GradleException(
                "Release build requires app/dist-shopping-offline/offline-shopping.html. Run 'npm --prefix app run build:shopping-offline' first."
            )
        }
    }
}

val verifyReleaseSigning by tasks.registering {
    description = "Fails Release packaging when upload keystore environment variables or android/keystore.properties are missing."
    doLast {
        if (!hasReleaseSigning) {
            val missing = buildList {
                if (releaseStoreFilePath == null) add("SPOOLBOOK_UPLOAD_STORE_FILE (or storeFile)")
                else if (releaseStoreFile?.isFile != true) add("keystore file at ${releaseStoreFile?.path ?: releaseStoreFilePath}")
                if (releaseStorePassword == null) add("SPOOLBOOK_UPLOAD_STORE_PASSWORD (or storePassword)")
                if (releaseKeyAlias == null) add("SPOOLBOOK_UPLOAD_KEY_ALIAS (or keyAlias)")
                if (releaseKeyPassword == null) add("SPOOLBOOK_UPLOAD_KEY_PASSWORD (or keyPassword)")
            }
            throw GradleException(
                "Release build requires signing config via environment variables or ignored android/keystore.properties. Missing: ${missing.joinToString(", ")}."
            )
        }
    }
}

tasks.named("preBuild") {
    dependsOn(copyDemoAssets)
    dependsOn(copyShoppingOfflineAssets)
}

tasks.matching { it.name == "preReleaseBuild" || it.name == "mergeReleaseAssets" }.configureEach {
    dependsOn(verifyDemoAssetsForRelease)
    dependsOn(verifyShoppingOfflineAssetsForRelease)
}

tasks.matching { it.name == "validateSigningRelease" || it.name == "bundleRelease" || it.name == "assembleRelease" }.configureEach {
    dependsOn(verifyReleaseSigning)
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.12.00")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    implementation("androidx.webkit:webkit:1.13.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.1")

    // Live barcode + OCR scanner (CameraX + Play Services ML Kit so models aren't bundled in APK)
    val cameraX = "1.4.2"
    implementation("androidx.camera:camera-core:$cameraX")
    implementation("androidx.camera:camera-camera2:$cameraX")
    implementation("androidx.camera:camera-lifecycle:$cameraX")
    implementation("androidx.camera:camera-view:$cameraX")
    implementation("com.google.android.gms:play-services-mlkit-barcode-scanning:18.3.1")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition:19.0.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
