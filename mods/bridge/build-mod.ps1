$ErrorActionPreference = "Stop"
$modDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# Ensure Java 21 is selected
$java21Candidates = @(
    $env:JAVA_HOME,
    "C:\Program Files\Java\jbr_jcef-21.0.8-windows-x64-b1138.52",
    "C:\Program Files\Java\jdk-21"
) | Where-Object { $_ -and (Test-Path (Join-Path $_ "bin\java.exe")) }

$selectedJava = $null
foreach ($cand in $java21Candidates) {
    $releaseFile = Join-Path $cand "release"
    if (Test-Path $releaseFile) {
        $rel = Get-Content $releaseFile -Raw
        if ($rel -match 'JAVA_VERSION="21\.') {
            $selectedJava = $cand
            break
        }
    }
}
if (-not $selectedJava) {
    throw "Java 21 not found. Please set JAVA_HOME to a JDK 21 installation."
}
$env:JAVA_HOME = $selectedJava
$env:PATH = "$(Join-Path $selectedJava 'bin');$env:PATH"

# Locate cached Gradle 8.14.x or 8.x binary
$gradleBin = Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists\gradle-8.14*" -Recurse -Filter "gradle.bat" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if (-not $gradleBin) {
    $gradleBin = Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists\gradle-8.*" -Recurse -Filter "gradle.bat" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $gradleBin) {
    throw "No local Gradle 8.x distribution found under $env:USERPROFILE\.gradle\wrapper\dists"
}

Write-Host "[build-mod] JAVA_HOME = $env:JAVA_HOME"
Write-Host "[build-mod] Gradle    = $gradleBin"
Push-Location $modDir
try {
    & $gradleBin build --no-daemon
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
