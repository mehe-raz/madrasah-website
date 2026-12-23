import java.util.Properties

// ============================================================================
// Madrasah ERP — Trusted Web Activity (TWA) অ্যাপ
// ============================================================================
// নিজস্ব স্ক্রিন একটাই: একই ওয়াই-ফাইয়ের ক্যামেরা (LocalCameraActivity)। বাকিটা আপনার ডিপ্লয় করা ওয়েব অ্যাপকে (PWA)
// Chrome-এর Trusted Web Activity দিয়ে ফুল-স্ক্রিনে খোলে। তাই ওয়েব অ্যাপে যা বদলাবেন
// (নতুন পাতা, ফিচার) ফোনের অ্যাপে নিজে থেকেই আসে — APK আবার বানাতে হয় না।
// APK শুধু তখনই আবার বানাতে হবে যখন এখানকার কনফিগ (ঠিকানা, নাম, আইকন, রং) বদলায়।
//
// সব কনফিগ: ../app-config.properties (+ ঐচ্ছিক ../profiles/<নাম>.properties, -PPROFILE=<নাম>)।
// ============================================================================

plugins {
    alias(libs.plugins.android.application)
}

// ---- কনফিগ পড়া ------------------------------------------------------------
fun loadProps(file: File): Properties = Properties().apply {
    if (file.exists()) file.inputStream().use { load(it) }
}

// -PPROFILE=<নাম> (বা gradle.properties-এ PROFILE=<নাম>) দিলে profiles/<নাম>.properties-এর মান
// বেস-কনফিগকে ঢেকে দেয়। এভাবে একই প্রজেক্ট থেকে আলাদা আলাদা অ্যাপ বানানো যায়:
// স্টাফ/অ্যাডমিন (ডিফল্ট), guardian, platform, কিংবা প্রতিষ্ঠান-ভিত্তিক নিজের প্রোফাইল।
val profile: String? = providers.gradleProperty("PROFILE").orNull?.takeIf { it.isNotBlank() }
val config = Properties().apply {
    putAll(loadProps(rootProject.file("app-config.properties")))
    if (profile != null) {
        val file = rootProject.file("profiles/$profile.properties")
        require(file.exists()) { "profiles/$profile.properties ফাইলটি পাওয়া যায়নি" }
        putAll(loadProps(file))
    }
}

// অগ্রাধিকার: -PKEY=value  >  profiles/<নাম>.properties  >  app-config.properties
fun setting(key: String): String =
    providers.gradleProperty(key).orNull
        ?: config.getProperty(key)?.trim()
        ?: error("কনফিগে $key পাওয়া যায়নি (android/app-config.properties দেখুন)")

val siteUrl = setting("SITE_URL").trimEnd('/')
val startPath = setting("START_PATH").let { if (it.startsWith("/")) it else "/$it" }
val siteHost = siteUrl.removePrefix("https://").removePrefix("http://").substringBefore("/")
val appId = setting("APP_ID")

// বিল্ডের আগে কনফিগ ঠিক আছে কিনা দেখে (Gradle sync-কে আটকায় না, শুধু বিল্ডকে)।
val checkSiteConfig by tasks.registering {
    group = "verification"
    description = "SITE_URL ও APP_ID ঠিকমতো বসানো হয়েছে কিনা দেখে"
    doLast {
        check(siteUrl.startsWith("https://")) {
            "SITE_URL অবশ্যই https:// দিয়ে শুরু হতে হবে (Trusted Web Activity-তে https বাধ্যতামূলক)। এখন: $siteUrl"
        }
        check(!siteHost.endsWith(".example")) {
            "android/app-config.properties-এ SITE_URL এখনো নমুনা মান ($siteUrl)। আপনার আসল সাইটের ঠিকানা বসান।"
        }
        check(Regex("^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$").matches(appId)) {
            "APP_ID ($appId) বৈধ নয়। ছোট হাতের অক্ষর/সংখ্যা/আন্ডারস্কোর, ডট দিয়ে আলাদা, যেমন com.madrasah.erp"
        }
    }
}
tasks.matching { it.name == "preBuild" }.configureEach { dependsOn(checkSiteConfig) }

// ---- সাইনিং (ঐচ্ছিক) -------------------------------------------------------
// ../keystore.properties থাকলে release বিল্ড তা দিয়ে সাইন হয়; না থাকলে Android Studio-র
// Build → Generate Signed Bundle / APK উইজার্ড দিয়ে সাইন করতে পারেন।
val keystoreProps = loadProps(rootProject.file("keystore.properties"))

android {
    // R ক্লাসের প্যাকেজ; applicationId (Play-তে পরিচয়) থেকে আলাদা এবং স্থির।
    namespace = "app.madrasah.twa"
    compileSdk = 36

    defaultConfig {
        applicationId = appId
        minSdk = 24 // androidbrowserhelper 2.7.4-এর নূন্যতম
        targetSdk = 36 // Google Play ২০২৬ সালের শর্ত: API 36 (প্রকাশের সময় আবার দেখে নিন)
        versionCode = setting("VERSION_CODE").toInt()
        versionName = setting("VERSION_NAME")

        manifestPlaceholders["hostName"] = siteHost
        manifestPlaceholders["launchUrl"] = siteUrl + startPath
        // সাইট এ থেকে জানে ক্যামেরার পাতাটা এই অ্যাপে আছে (client/src/lib/localCamera.ts)।
        manifestPlaceholders["startUrl"] = "$siteUrl$startPath?app=$appId"
        resValue("string", "site_url", siteUrl)
        // সাইটের কোন পাতার লিংক এই অ্যাপে খুলবে: অভিভাবক অ্যাপ শুধু /guardian…,
        // প্ল্যাটফর্ম অ্যাপ শুধু /platform/…; একই সাইটে একাধিক অ্যাপ থাকলে লিংক ভুল অ্যাপে যায় না।
        manifestPlaceholders["linkPathPrefix"] = startPath

        resValue("string", "app_name", setting("APP_NAME"))
        resValue(
            "string",
            "asset_statements",
            """[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"web","site":"https://$siteHost"}}]"""
                .replace("\"", "\\\"") // aapt নইলে উদ্ধৃতি-চিহ্ন ফেলে দেয়, JSON ভেঙে যায়
        )
        resValue("color", "theme_color", setting("THEME_COLOR"))
        resValue("color", "background_color", setting("BACKGROUND_COLOR"))
    }

    buildFeatures {
        resValues = true // AGP 8+ এ ডিফল্ট বন্ধ; উপরের resValue-গুলোর জন্য দরকার
    }

    signingConfigs {
        if (keystoreProps.isNotEmpty()) {
            create("release") {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        // লাইব্রেরির ক্লাস-নাম নিয়ে লিন্টের ভুল সতর্কতা বিল্ড আটকাবে না।
        abortOnError = false
    }
}

dependencies {
    // শুধু চালানোর সময় লাগে: আমাদের কোড এর কোনো ক্লাস সরাসরি ধরে না।
    runtimeOnly(libs.androidbrowserhelper)
}
