$ErrorActionPreference = 'Stop'

# F2 full geospatial test runner (owned by F2, under blood/geo-test only).
# Copies production geo/spatial/layout.blood into the test package, builds a real
# Blood WASM module, then compares it against original JS algorithms/data.

$GeoTestDir = $PSScriptRoot
$BloodDir = Split-Path -Parent $GeoTestDir
$FullDir = Split-Path -Parent $BloodDir
$RepoRoot = $FullDir

$Toolchain = $env:BLOOD_TOOLCHAIN
if (-not $Toolchain) { throw 'Set BLOOD_TOOLCHAIN to the directory containing blood-0.0.23 and llvm-21.1.8.' }
$BloodHome = Join-Path $Toolchain 'blood-0.0.23'
$BloodExe = Join-Path $BloodHome 'bin\blood.exe'
$LlvmBinDir = Join-Path $Toolchain 'llvm-21.1.8\bin'
$ClangExe = Join-Path $LlvmBinDir 'clang.exe'
$WasmLd = Join-Path $LlvmBinDir 'wasm-ld.exe'
$StdStore = Join-Path $BloodHome 'share\blood\std-store'

foreach ($p in @($BloodExe, $ClangExe, $WasmLd, $StdStore)) {
    if (-not (Test-Path -LiteralPath $p)) { throw "missing toolchain path: $p" }
}

$env:BLOOD_HOME = $BloodHome
$env:BLOOD_STD_STORE = $StdStore
$env:BLOOD_CC = $ClangExe
$env:BLOOD_WASM_LD = $WasmLd
$env:LOCALAPPDATA = Join-Path $RepoRoot '.cache\b2-localappdata'
$env:PATH = "$LlvmBinDir;$env:PATH"

foreach ($name in @('geo.blood', 'spatial.blood', 'layout.blood')) {
    Copy-Item -LiteralPath (Join-Path $BloodDir "src\$name") -Destination (Join-Path $GeoTestDir "src\$name") -Force
}

$outWasm = Join-Path $GeoTestDir 'geo_test.wasm'
Push-Location $GeoTestDir
try {
    & $BloodExe check --all-errors
    if ($LASTEXITCODE -ne 0) { throw 'blood check failed' }
    & $BloodExe build fullgeotest.main --target wasm32-unknown-unknown --emit cdylib --release -o $outWasm
    if ($LASTEXITCODE -ne 0) { throw 'blood build failed' }
} finally {
    Pop-Location
}

& node (Join-Path $GeoTestDir 'run_full_geo_tests.js') $outWasm
if ($LASTEXITCODE -ne 0) { throw 'full geo tests failed' }
