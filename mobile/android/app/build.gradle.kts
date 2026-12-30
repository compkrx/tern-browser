import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Version comes from the desktop package.json so both apps share release numbers.
val pkg = file("../../../package.json").readText()
val appVersion = Regex("\"version\"\\s*:\\s*\"([0-9.]+)\"").find(pkg)?.groupValues?.get(1) ?: "0.0.0"
val parts = appVersion.split(".").map { it.toIntOrNull() ?: 0 } + listOf(0, 0, 0)
val code = parts[0] * 10000 + parts[1] * 100 + parts[2]

// Release signing: set TERN_KEYSTORE, TERN_KEYSTORE_PASSWORD, TERN_KEY_ALIAS, TERN_KEY_PASSWORD
// (CI reads them from repository secrets). Without them, release builds use the debug key.
val ks = System.getenv("TERN_KEYSTORE")

android {
    namespace = "io.github.compkrx.tern"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.compkrx.tern"
        minSdk = 26
        targetSdk = 35
        versionCode = maxOf(code, 1)
        versionName = appVersion
    }

    signingConfigs {
        create("release") {
            if (ks != null && file(ks).exists()) {
                storeFile = file(ks)
                storePassword = System.getenv("TERN_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("TERN_KEY_ALIAS")
                keyPassword = System.getenv("TERN_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (ks != null && file(ks).exists()) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
    // Reader view is shared with desktop Tern.
    sourceSets["main"].assets.srcDir("../../../src/inject")
    lint { abortOnError = false }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.preference:preference-ktx:1.2.1")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
}
