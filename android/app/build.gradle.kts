plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.spoolbook.phone"
    compileSdk = 37
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "app.spoolbook.phone"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "0.3.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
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

tasks.named("preBuild") {
    dependsOn(copyDemoAssets)
    dependsOn(copyShoppingOfflineAssets)
}

tasks.matching { it.name == "preReleaseBuild" || it.name == "mergeReleaseAssets" }.configureEach {
    dependsOn(verifyDemoAssetsForRelease)
    dependsOn(verifyShoppingOfflineAssetsForRelease)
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
