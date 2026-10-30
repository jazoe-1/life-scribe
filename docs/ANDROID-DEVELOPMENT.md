# Android development build

Expo prebuild has generated the native project in `apps/mobile/android/` so the
standalone Android path is now versioned and reproducible.

Use Java 17 and the Android SDK when building on Windows:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-17.0.20.101-hotspot'
$env:ANDROID_HOME = 'E:\unity\unityshuju\2022.3.41f1c1\Editor\Data\PlaybackEngines\AndroidPlayer\SDK'
cd apps/mobile/android
./gradlew.bat assembleDebug
```

The current machine has ADB access to the Samsung Note9 (`SM-N960U1`, Android
10) and Expo/Android configuration checks pass. The debug build is still
blocked in this environment by Gradle dependency resolution: the first online
attempt fails during the TLS handshake with Google's Maven repository, while an
offline attempt lacks the Kotlin Gradle plugin marker. This is an environment
dependency issue; the project files and device authorization are ready for a
machine with the cached Android/Kotlin artifacts or working Maven TLS.
