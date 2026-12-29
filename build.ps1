param(
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

$FullDir = $PSScriptRoot
$PkgDir = Join-Path $FullDir 'blood'
$BuildDir = Join-Path $PkgDir 'build'
$OutWasm = Join-Path $BuildDir 'atlas_full.wasm'
$InfoJson = Join-Path $BuildDir 'build-info.json'

# Pre-existing read-only toolchain (Blood 0.0.23 + LLVM 21.1.8). No global installs.
$Toolchain = $env:BLOOD_TOOLCHAIN
if (-not $Toolchain) { throw 'Set BLOOD_TOOLCHAIN to the directory containing blood-0.0.23 and llvm-21.1.8.' }
$BloodHome = Join-Path $Toolchain 'blood-0.0.23'
$BloodBinDir = Join-Path $BloodHome 'bin'
$BloodExe = Join-Path $BloodBinDir 'blood.exe'
$LlvmBinDir = Join-Path $Toolchain 'llvm-21.1.8\bin'
$ClangExe = Join-Path $LlvmBinDir 'clang.exe'
$StdStore = Join-Path $BloodHome 'share\blood\std-store'

foreach ($p in @($BloodExe, $ClangExe, $StdStore)) {
    if (-not (Test-Path -LiteralPath $p)) {
        throw "missing toolchain path: $p"
    }
}

# Candidate-local compiler cache under .cache (outside the Blood package checkout).
$CacheRoot = Join-Path $FullDir '.cache'
$LocalAppData = Join-Path $CacheRoot 'localappdata'
New-Item -ItemType Directory -Force -Path $LocalAppData, $BuildDir | Out-Null

# Process-only environment; never writes user profile, registry or system PATH.
$env:BLOOD_HOME = $BloodHome
$env:BLOOD_STD_STORE = $StdStore
$env:BLOOD_CC = $ClangExe
$env:LOCALAPPDATA = $LocalAppData
$env:BLOOD_OFFLINE = '1'
$env:PATH = "$BloodBinDir;$LlvmBinDir;$env:PATH"

Push-Location $PkgDir
try {
    $versionLine = (& $BloodExe --version 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "blood --version failed: $versionLine" }

    & $BloodExe check
    if ($LASTEXITCODE -ne 0) { throw 'blood check failed' }

    if ($CheckOnly) {
        Write-Host "ok: check ($versionLine)"
        exit 0
    }

    & $BloodExe build jiangshan_full.main --target wasm32-unknown-unknown --emit cdylib --release -o $OutWasm
    if ($LASTEXITCODE -ne 0) { throw 'blood build failed' }
} finally {
    Pop-Location
}

# Static module verification: required exports present, zero imports, ABI version 2.
$verifyJs = @'
const fs = require('fs');
const crypto = require('crypto');
const wasmPath = process.argv[1];
const bytes = fs.readFileSync(wasmPath);
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
const mod = new WebAssembly.Module(bytes);
const exportsList = WebAssembly.Module.exports(mod).map(e => e.name);
const imports = WebAssembly.Module.imports(mod);
const required = [
  'memory', 'blood_alloc', 'blood_free', 'geo_api_version',
  'geo_project', 'geo_unproject', 'geo_great_circle_km',
  'geo_decode_ring', 'geo_point_in_ring', 'geo_point_in_polygon',
  'pool_init', 'pool_load_vlq_ring', 'pool_load_raw_ring', 'pool_get_ring_info',
  'pool_register_shapes', 'pool_point_in_shape', 'pool_hit_test_shapes',
  'pool_hit_test_batch', 'pool_stats', 'pool_reset',
  'geo_project_ring_from_pool', 'geo_project_points_batch',
  'geo_nearest_points_batch', 'geo_layout_labels_batch',
];
const missing = required.filter(n => !exportsList.includes(n));
if (missing.length) { console.error('missing exports: ' + missing.join(',')); process.exit(1); }
if (imports.length) { console.error('unexpected imports: ' + JSON.stringify(imports)); process.exit(1); }
const inst = new WebAssembly.Instance(mod, {});
if (typeof inst.exports.__wasm_call_ctors === 'function') inst.exports.__wasm_call_ctors();
const apiVersion = inst.exports.geo_api_version();
if (apiVersion !== 2) { console.error('unexpected api version ' + apiVersion); process.exit(1); }
console.log(JSON.stringify({ bytes: bytes.length, sha256, apiVersion, exports: exportsList, imports }));
'@

$nodeOut = & node -e $verifyJs $OutWasm
if ($LASTEXITCODE -ne 0) { throw 'WASM verification failed' }
$meta = $nodeOut | ConvertFrom-Json
$hash = $meta.sha256

$info = [ordered]@{
    builtAt      = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    bloodVersion = $versionLine
    target       = 'wasm32-unknown-unknown'
    emit         = 'cdylib'
    wasm         = 'atlas_full.wasm'
    bytes        = $meta.bytes
    sha256       = $hash
    apiVersion   = $meta.apiVersion
    exports      = $meta.exports
    imports      = $meta.imports
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($InfoJson, ($info | ConvertTo-Json -Depth 5), $utf8NoBom)

Write-Host "ok: $OutWasm ($($meta.bytes) bytes, sha256 $hash)"
Write-Host "ok: $InfoJson"
