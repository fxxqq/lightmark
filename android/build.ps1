#Requires -Version 5.1
<#
  One-click APK builder for a static web app (HTML/CSS/JS).
  No Gradle, no Capacitor: aapt2 + javac + d8 + zipalign + apksigner only.

  Usage:
    powershell -ExecutionPolicy Bypass -File android\build.ps1
    powershell -ExecutionPolicy Bypass -File android\build.ps1 -Install
#>
param(
    [string]$ConfigPath,
    [switch]$Install,
    [switch]$KeepBuild
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
$scriptDir = $PSScriptRoot

function Write-Step($msg) { Write-Host "[*] $msg" -ForegroundColor Cyan }
function Write-Done($msg) { Write-Host "[OK] $msg" -ForegroundColor Green }
function Write-Fail($msg) { Write-Host "[X] $msg" -ForegroundColor Red; exit 1 }

function Get-VersionKey($name) {
    $m = [regex]::Match([string]$name, '\d+(\.\d+){0,3}')
    if ($m.Success) { try { return [version]$m.Value } catch { } }
    return [version]'0.0.0'
}

function Escape-Xml($text) {
    if ($null -eq $text) { return '' }
    return [string]$text `
        -replace '&', '&amp;' `
        -replace '<', '&lt;' `
        -replace '>', '&gt;' `
        -replace '"', '&quot;'
}

# ---------- config ----------
if (-not $ConfigPath) { $ConfigPath = Join-Path $scriptDir 'app.config.json' }
if (-not (Test-Path $ConfigPath)) { Write-Fail "config not found: $ConfigPath" }
$cfg = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json

if (-not $cfg.packageId) { Write-Fail 'packageId is required in config' }
if (-not $cfg.startPage) { Write-Fail 'startPage is required in config' }
$webRoot = (Resolve-Path (Join-Path $scriptDir $cfg.webDir)).Path
$iconPath = (Resolve-Path (Join-Path $scriptDir $cfg.icon)).Path
if (-not (Test-Path (Join-Path $webRoot $cfg.startPage))) {
    Write-Fail "startPage not found: $(Join-Path $webRoot $cfg.startPage)"
}

# ---------- android sdk ----------
$sdkCandidates = @(
    $env:ANDROID_HOME,
    $env:ANDROID_SDK_ROOT,
    (Join-Path $env:LOCALAPPDATA 'Android\Sdk'),
    'D:\AndroidStudioSDK',
    'D:\Android\Sdk',
    'C:\Android\Sdk'
) | Where-Object { $_ -and (Test-Path $_) }

$sdk = $null
foreach ($cand in $sdkCandidates) {
    if (Test-Path (Join-Path $cand 'platforms')) { $sdk = (Resolve-Path $cand).Path; break }
}
if (-not $sdk) { Write-Fail 'Android SDK not found. Install Android Studio or set ANDROID_HOME.' }
Write-Step "Android SDK: $sdk"

$bt = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'aapt2.exe') } |
    Sort-Object { Get-VersionKey $_.Name } -Descending |
    Select-Object -First 1
if (-not $bt) { Write-Fail 'build-tools with aapt2.exe not found in Android SDK.' }

$platforms = Get-ChildItem (Join-Path $sdk 'platforms') -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'android.jar') }
$wantPlatform = "android-$($cfg.targetSdk)"
$platform = $platforms | Where-Object { $_.Name -eq $wantPlatform } | Select-Object -First 1
if (-not $platform) {
    $platform = $platforms | Sort-Object { Get-VersionKey $_.Name } -Descending | Select-Object -First 1
}
if (-not $platform) { Write-Fail 'Android platform (android.jar) not found in Android SDK.' }

$aapt2 = Join-Path $bt.FullName 'aapt2.exe'
$d8 = Join-Path $bt.FullName 'd8.bat'
$zipalign = Join-Path $bt.FullName 'zipalign.exe'
$apksigner = Join-Path $bt.FullName 'apksigner.bat'
$androidJar = Join-Path $platform.FullName 'android.jar'
Write-Step "build-tools: $($bt.Name)    platform: $($platform.Name)"

foreach ($tool in @($aapt2, $d8, $zipalign, $apksigner)) {
    if (-not (Test-Path $tool)) { Write-Fail "missing tool: $tool" }
}
if (-not (Get-Command javac -ErrorAction SilentlyContinue)) {
    Write-Fail 'javac not found. JDK 8+ is required (JDK 17 recommended).'
}

# ---------- build dirs ----------
$buildDir = Join-Path $scriptDir 'build'
if (Test-Path $buildDir) { Remove-Item $buildDir -Recurse -Force }
$assetsDir = Join-Path $buildDir 'assets'
$resDir = Join-Path $buildDir 'res'
$srcDir = Join-Path $buildDir 'src'
$classesDir = Join-Path $buildDir 'classes'
$dexDir = Join-Path $buildDir 'dex'
@($assetsDir, $resDir, $srcDir, $classesDir, $dexDir) | ForEach-Object {
    New-Item -ItemType Directory -Force -Path $_ | Out-Null
}

# ---------- copy web assets ----------
$exclude = @()
if ($cfg.exclude) { $exclude = @($cfg.exclude) }
$skipFilePattern = '(?i)\.(apk|aab|zip|jks|keystore|log)$'
$copied = 0
Get-ChildItem -Path $webRoot -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($webRoot.Length).TrimStart('\', '/')
    $first = ($rel -split '[\\/]')[0]
    if ($exclude -contains $first) { return }
    if ($_.Name.StartsWith('.')) { return }
    if ($_.Name -match $skipFilePattern) { return }
    $dest = Join-Path $assetsDir $rel
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    Copy-Item -LiteralPath $_.FullName -Destination $dest -Force
    $script:copied++
}
Write-Step "web assets copied: $copied files"

# ---------- launcher icon ----------
Add-Type -AssemblyName System.Drawing
$iconSizes = [ordered]@{
    'mipmap-mdpi' = 48
    'mipmap-hdpi' = 72
    'mipmap-xhdpi' = 96
    'mipmap-xxhdpi' = 144
    'mipmap-xxxhdpi' = 192
}
$sourceImage = [System.Drawing.Image]::FromFile($iconPath)
try {
    foreach ($density in $iconSizes.Keys) {
        $size = $iconSizes[$density]
        $dir = Join-Path $resDir $density
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $bmp = New-Object System.Drawing.Bitmap($size, $size)
        try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
                $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $g.Clear([System.Drawing.Color]::Transparent)
                $g.DrawImage($sourceImage, 0, 0, $size, $size)
            } finally { $g.Dispose() }
            $bmp.Save((Join-Path $dir 'ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png)
        } finally { $bmp.Dispose() }
    }
} finally { $sourceImage.Dispose() }
Write-Step 'launcher icons generated'

# ---------- manifest + java ----------
$utf8 = New-Object System.Text.UTF8Encoding($false)
$tplDir = Join-Path $scriptDir 'template'

$appName = Escape-Xml $cfg.appName
$orientationLine = '            android:screenOrientation="__ORIENTATION__"'
$manifest = [System.IO.File]::ReadAllText((Join-Path $tplDir 'AndroidManifest.xml'), [System.Text.Encoding]::UTF8)
$manifest = $manifest.Replace('__PACKAGE__', $cfg.packageId)
$manifest = $manifest.Replace('__APP_NAME__', $appName)
$manifest = $manifest.Replace('__VERSION_CODE__', [string]$cfg.versionCode)
$manifest = $manifest.Replace('__VERSION_NAME__', [string]$cfg.versionName)
$manifest = $manifest.Replace('__MIN_SDK__', [string]$cfg.minSdk)
$manifest = $manifest.Replace('__TARGET_SDK__', [string]$cfg.targetSdk)
if ($cfg.orientation -and $cfg.orientation -ne 'unspecified') {
    $manifest = $manifest.Replace('__ORIENTATION__', [string]$cfg.orientation)
} else {
    $manifest = $manifest.Replace($orientationLine + "`r`n", '').Replace($orientationLine + "`n", '').Replace($orientationLine, '')
}
$manifestOut = Join-Path $buildDir 'AndroidManifest.xml'
[System.IO.File]::WriteAllText($manifestOut, $manifest, $utf8)

$javaPackageDir = Join-Path $srcDir ($cfg.packageId -replace '\.', '\')
New-Item -ItemType Directory -Force -Path $javaPackageDir | Out-Null
$javaOut = Join-Path $javaPackageDir 'MainActivity.java'
$java = [System.IO.File]::ReadAllText((Join-Path $tplDir 'MainActivity.java'), [System.Text.Encoding]::UTF8)
$java = $java.Replace('__PACKAGE__', $cfg.packageId)
$java = $java.Replace('__START_PAGE__', $cfg.startPage)
$java = $java.Replace('__THEME_COLOR__', [string]$cfg.themeColor)
[System.IO.File]::WriteAllText($javaOut, $java, $utf8)

# ---------- resources ----------
$resZip = Join-Path $buildDir 'res.zip'
Write-Step 'aapt2 compile'
& $aapt2 compile --dir $resDir -o $resZip
if ($LASTEXITCODE -ne 0) { Write-Fail 'aapt2 compile failed' }

# ---------- link base apk ----------
$baseApk = Join-Path $buildDir 'base.apk'
Write-Step 'aapt2 link'
& $aapt2 link -o $baseApk -I $androidJar --manifest $manifestOut `
    --min-sdk-version ([int]$cfg.minSdk) --target-sdk-version ([int]$cfg.targetSdk) $resZip
if ($LASTEXITCODE -ne 0) { Write-Fail 'aapt2 link failed' }

# ---------- compile java ----------
Write-Step 'javac'
& javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options `
    -classpath $androidJar -d $classesDir $javaOut
if ($LASTEXITCODE -ne 0) { Write-Fail 'javac failed' }

# ---------- dex ----------
Write-Step 'd8'
$classesJar = Join-Path $buildDir 'classes.jar'
if (Test-Path $classesJar) { Remove-Item $classesJar -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory($classesDir, $classesJar)
& $d8 --release --min-api ([int]$cfg.minSdk) --lib $androidJar --output $dexDir $classesJar
if ($LASTEXITCODE -ne 0) { Write-Fail 'd8 failed' }
$dexFile = Join-Path $dexDir 'classes.dex'
if (-not (Test-Path $dexFile)) { Write-Fail 'classes.dex not produced' }

# ---------- package ----------
Write-Step 'package apk'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$unsignedApk = Join-Path $buildDir 'unsigned.apk'
Copy-Item $baseApk $unsignedApk -Force

function Add-ZipEntry($zip, $entryName, $filePath) {
    $entry = $zip.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
    $entryStream = $entry.Open()
    $fileStream = [System.IO.File]::OpenRead($filePath)
    try { $fileStream.CopyTo($entryStream) } finally { $entryStream.Dispose(); $fileStream.Dispose() }
}

$zip = [System.IO.Compression.ZipFile]::Open($unsignedApk, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    Add-ZipEntry $zip 'classes.dex' $dexFile
    Get-ChildItem -Path $assetsDir -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($assetsDir.Length).TrimStart('\', '/') -replace '\\', '/'
        Add-ZipEntry $zip "assets/$rel" $_.FullName
    }
} finally { $zip.Dispose() }

# ---------- align + sign ----------
$alignedApk = Join-Path $buildDir 'aligned.apk'
Write-Step 'zipalign'
& $zipalign -p -f 4 $unsignedApk $alignedApk
if ($LASTEXITCODE -ne 0) { Write-Fail 'zipalign failed' }

$signing = $cfg.signing
$keystore = $null
$keyAlias = 'androiddebugkey'
$storePass = 'android'
$keyPass = 'android'
if ($signing -and $signing.keystore) {
    $candidate = Join-Path $scriptDir $signing.keystore
    if (-not (Test-Path $candidate)) { Write-Fail "keystore not found: $candidate" }
    $keystore = (Resolve-Path $candidate).Path
    if ($signing.alias) { $keyAlias = [string]$signing.alias }
    if ($signing.storePassword) { $storePass = [string]$signing.storePassword }
    if ($signing.keyPassword) { $keyPass = [string]$signing.keyPassword }
} else {
    $debugKs = Join-Path $env:USERPROFILE '.android\debug.keystore'
    if (Test-Path $debugKs) {
        $keystore = $debugKs
    } else {
        $ksDir = Join-Path $scriptDir 'keystore'
        New-Item -ItemType Directory -Force -Path $ksDir | Out-Null
        $keystore = Join-Path $ksDir 'debug.keystore'
        if (-not (Test-Path $keystore)) {
            Write-Step 'generating debug keystore'
            & keytool -genkeypair -keystore $keystore -storepass $storePass -keypass $keyPass `
                -alias $keyAlias -keyalg RSA -keysize 2048 -validity 10000 `
                -dname 'CN=Android Debug,O=Android,C=US'
            if ($LASTEXITCODE -ne 0) { Write-Fail 'keytool failed' }
        }
    }
}

$distDir = Join-Path (Split-Path $scriptDir -Parent) 'dist'
New-Item -ItemType Directory -Force -Path $distDir | Out-Null
$finalApk = Join-Path $distDir ("{0}-{1}.apk" -f $cfg.outputName, $cfg.versionName)

Write-Step 'apksigner'
& $apksigner sign --ks $keystore --ks-key-alias $keyAlias `
    --ks-pass "pass:$storePass" --key-pass "pass:$keyPass" `
    --out $finalApk $alignedApk
if ($LASTEXITCODE -ne 0) { Write-Fail 'apksigner sign failed' }

& $apksigner verify --print-certs $finalApk | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Fail 'apksigner verify failed' }

if (-not $KeepBuild) { Remove-Item $buildDir -Recurse -Force }

# keep the public download link up to date (optional)
if ($cfg.copyToWeb) {
    $webCopyPath = Join-Path (Split-Path $scriptDir -Parent) $cfg.copyToWeb
    New-Item -ItemType Directory -Force -Path (Split-Path $webCopyPath) | Out-Null
    Copy-Item $finalApk $webCopyPath -Force
    Write-Step "copied apk to $webCopyPath"
}

$sizeMb = [math]::Round((Get-Item $finalApk).Length / 1MB, 2)
Write-Done "APK built: $finalApk ($sizeMb MB)"
Write-Host ("    package: {0}    version: {1} ({2})" -f $cfg.packageId, $cfg.versionName, $cfg.versionCode)

if ($Install) {
    $adbCmd = Get-Command adb -ErrorAction SilentlyContinue
    $adbPath = if ($adbCmd) { $adbCmd.Source } else { $null }
    if (-not $adbPath) {
        foreach ($p in @('D:\常用软件\adb\adb.exe', (Join-Path $sdk 'platform-tools\adb.exe'))) {
            if (Test-Path $p) { $adbPath = $p; break }
        }
    }
    if (-not $adbPath) { Write-Fail 'adb not found, cannot install.' }
    Write-Step 'installing to connected device'
    & $adbPath install -r $finalApk
    if ($LASTEXITCODE -ne 0) { Write-Fail 'adb install failed' }
    Write-Done 'installed'
}