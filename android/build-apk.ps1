param(
  [switch]$SkipWeb
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# --- Locate the Android SDK build tools -------------------------------------
$sdkCandidates = @()
if ($env:ANDROID_SDK) { $sdkCandidates += $env:ANDROID_SDK }
if ($env:ANDROID_HOME) { $sdkCandidates += $env:ANDROID_HOME }
if ($env:ANDROID_SDK_ROOT) { $sdkCandidates += $env:ANDROID_SDK_ROOT }
$sdkCandidates += "D:\Application\Tools\rev\apps"
$sdkCandidates += (Join-Path $env:LOCALAPPDATA "Android\Sdk")

$sdk = $null
foreach ($c in $sdkCandidates) {
  if ($c -and (Test-Path (Join-Path $c "build-tools")) -and (Test-Path (Join-Path $c "platforms"))) { $sdk = $c; break }
}
if (-not $sdk) { throw "Android SDK not found. Set ANDROID_SDK to a folder containing build-tools and platforms." }

$buildTools = Get-ChildItem (Join-Path $sdk "build-tools") -Directory | Sort-Object Name -Descending | Select-Object -First 1
$platforms = Get-ChildItem (Join-Path $sdk "platforms") -Directory | Sort-Object Name -Descending | Select-Object -First 1
if (-not $buildTools -or -not $platforms) { throw "Android build-tools or platform not found under $sdk" }

$aapt2 = Join-Path $buildTools.FullName "aapt2.exe"
$d8 = Join-Path $buildTools.FullName "d8.bat"
$zipalign = Join-Path $buildTools.FullName "zipalign.exe"
$apksigner = Join-Path $buildTools.FullName "apksigner.bat"
$androidJar = Join-Path $platforms.FullName "android.jar"
foreach ($f in @($aapt2, $d8, $zipalign, $apksigner, $androidJar)) {
  if (-not (Test-Path $f)) { throw "Missing Android tool: $f" }
}

$javaHome = $env:JAVA_HOME
if ($javaHome) {
  $javac = Join-Path $javaHome "bin\javac.exe"
  $keytool = Join-Path $javaHome "bin\keytool.exe"
} else {
  $javac = (Get-Command javac -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  $keytool = (Get-Command keytool -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
if (-not $javac -or -not (Test-Path $javac)) { throw "javac not found (install a JDK and set JAVA_HOME)." }

Write-Host "[VaultBox] Android SDK: $sdk"
Write-Host "[VaultBox] build-tools: $($buildTools.Name), platform: $($platforms.Name)"

# --- Build the single-file mobile web bundle --------------------------------
if (-not $SkipWeb) {
  Write-Host "[VaultBox] Building mobile web bundle (single-file)..."
  & npm run build:android
  if ($LASTEXITCODE -ne 0) { throw "npm run build:android failed" }
}
$indexHtml = Join-Path $root "android\assets\index.html"
if (-not (Test-Path $indexHtml)) { throw "Missing android\assets\index.html (run without -SkipWeb)" }

# --- Mirror into an ASCII temp folder (avoids non-ASCII path issues) --------
$build = Join-Path $env:TEMP "vaultbox-android-build"
if (Test-Path $build) { Remove-Item -Recurse -Force $build }
$src = Join-Path $build "src"
New-Item -ItemType Directory -Force -Path $src | Out-Null
Copy-Item (Join-Path $root "android\AndroidManifest.xml") (Join-Path $src "AndroidManifest.xml")
Copy-Item -Recurse (Join-Path $root "android\res") (Join-Path $src "res")
Copy-Item -Recurse (Join-Path $root "android\java") (Join-Path $src "java")
Copy-Item -Recurse (Join-Path $root "android\assets") (Join-Path $src "assets")
New-Item -ItemType Directory -Force -Path (Join-Path $src "gen") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $src "classes") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $src "dex") | Out-Null

Push-Location $src
try {
  Write-Host "[VaultBox] Compiling resources (aapt2)..."
  & $aapt2 compile --dir "res" -o "res.zip"
  if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

  Write-Host "[VaultBox] Linking resources + assets (aapt2)..."
  & $aapt2 link -o "base.apk" -I $androidJar --manifest "AndroidManifest.xml" -A "assets" --java "gen" --min-sdk-version 24 --target-sdk-version 35 --version-code 1 --version-name "0.1.0" "res.zip"
  if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

  Write-Host "[VaultBox] Compiling Java sources (javac)..."
  $javaFiles = @()
  $javaFiles += (Get-ChildItem "gen" -Recurse -Filter "*.java" | ForEach-Object { $_.FullName })
  $javaFiles += (Get-ChildItem "java" -Recurse -Filter "*.java" | ForEach-Object { $_.FullName })
  & $javac --release 11 -Xlint:-options -encoding UTF-8 -classpath $androidJar -d "classes" @javaFiles
  if ($LASTEXITCODE -ne 0) { throw "javac failed" }

  Write-Host "[VaultBox] Dexing (d8)..."
  $classFiles = Get-ChildItem "classes" -Recurse -Filter "*.class" | ForEach-Object { $_.FullName }
  & $d8 --release --lib $androidJar --min-api 24 --output "dex" @classFiles
  if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

  Write-Host "[VaultBox] Adding classes.dex to APK..."
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::Open((Join-Path $src "base.apk"), [System.IO.Compression.ZipArchiveMode]::Update)
  try {
    $existing = $zip.GetEntry("classes.dex")
    if ($existing) { $existing.Delete() }
    $entry = $zip.CreateEntry("classes.dex", [System.IO.Compression.CompressionLevel]::Optimal)
    $out = $entry.Open()
    try {
      $bytes = [System.IO.File]::ReadAllBytes((Join-Path $src "dex\classes.dex"))
      $out.Write($bytes, 0, $bytes.Length)
    } finally { $out.Close() }
  } finally { $zip.Dispose() }

  Write-Host "[VaultBox] Aligning APK (zipalign)..."
  & $zipalign -f -p 4 "base.apk" "aligned.apk"
  if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

  $keystore = Join-Path $root "android\vaultbox-mobile.keystore"
  if (-not (Test-Path $keystore)) {
    Write-Host "[VaultBox] Generating local signing key..."
    & $keytool -genkeypair -keystore $keystore -storepass vaultbox -keypass vaultbox -alias vaultbox -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=VaultBox Mobile, OU=VaultBox, O=VaultBox, L=Local, C=CN"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
  }

  Write-Host "[VaultBox] Signing APK (apksigner)..."
  $signed = Join-Path $src "VaultBox-Mobile.apk"
  & $apksigner sign --ks $keystore --ks-pass "pass:vaultbox" --key-pass "pass:vaultbox" --ks-key-alias vaultbox --out $signed "aligned.apk"
  if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

  $verify = & $apksigner verify --print-certs $signed 2>&1
  $verify | Select-Object -First 3 | ForEach-Object { Write-Host "  $_" }

  $dest = Join-Path $root "VaultBox-Mobile.apk"
  Copy-Item -Force $signed $dest
  $size = [math]::Round((Get-Item $dest).Length / 1KB, 0)
  Write-Host "[VaultBox] Done: $dest ($size KB)"
} finally {
  Pop-Location
}
exit 0
