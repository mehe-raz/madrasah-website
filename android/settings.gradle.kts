// Android Studio-তে এই `android/` ফোল্ডারটি খুলুন (পুরো প্রজেক্টের রুট নয়)।
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "MadrasahTwa"
include(":app")
