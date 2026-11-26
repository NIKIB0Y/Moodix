plugins {
    id("com.android.application")
}

// The version follows the desktop app's package.json.
val pkg = groovy.json.JsonSlurper().parse(rootProject.file("../package.json")) as Map<*, *>
val appVersion = pkg["version"] as String
val (major, minor, patch) = appVersion.split(".").map { it.toInt() }

android {
    namespace = "app.moodix"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.moodix"
        minSdk = 26
        targetSdk = 36
        versionCode = major * 10000 + minor * 100 + patch
        versionName = appVersion
    }

    // A release signing key is used when one is configured (see tools/android/build-apk.sh);
    // otherwise release builds are signed with the debug key so they can still be installed.
    val ks = System.getenv("MOODIX_KEYSTORE")
    signingConfigs {
        if (ks != null) {
            create("release") {
                storeFile = file(ks)
                storePassword = System.getenv("MOODIX_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("MOODIX_KEY_ALIAS") ?: "moodix"
                keyPassword = System.getenv("MOODIX_KEY_PASSWORD") ?: System.getenv("MOODIX_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (ks != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    // One APK per phone architecture (arm64 for phones, x86_64 for the emulator), plus one with both.
    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "x86_64")
            isUniversalApk = true
        }
    }

    packaging {
        // node and tor are executables: they must be unpacked to real files to be started.
        jniLibs { useLegacyPackaging = true }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
}
