# Runs Gradle for android/ with the portable JDK 17 and Android SDK in %LOCALAPPDATA%\uni-toolchain.
# Usage: powershell -File tools/android.ps1 assembleDebug [more gradle args]
$ErrorActionPreference = 'Stop'
$toolchain = Join-Path $env:LOCALAPPDATA 'uni-toolchain'
$env:JAVA_HOME = Join-Path $toolchain 'jdk17'
$env:ANDROID_HOME = Join-Path $toolchain 'android-sdk'
$env:Path = (Join-Path $env:JAVA_HOME 'bin') + ';' + $env:Path
$android = Join-Path $PSScriptRoot '..\android'
$sdk = $env:ANDROID_HOME.Replace([char]92, [char]47)
Set-Content -Path (Join-Path $android 'local.properties') -Value "sdk.dir=$sdk" -Encoding ascii
Push-Location $android
try {
    & .\gradlew.bat --no-daemon @args
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
