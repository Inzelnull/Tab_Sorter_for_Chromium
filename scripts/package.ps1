#Requires -Version 5.1
# Tab Sorter for Chromium - 最小構成リリースZIPパッケージングスクリプト
# テストコード・ドキュメント・開発スクリプトを除外し、実行に必要な最小ファイルのみを同梱します。
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path

# マニフェスト読み込みとバージョン取得
$manifestPath = Join-Path $repoRoot 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+$') {
    throw "manifest.json の version 形式が不正です: $version"
}

# 配布物に含める実行時ファイル（ホワイトリスト方式）
$runtimeFiles = @(
    'manifest.json',
    'background.js',
    'lib\core.js',
    'options.html',
    'options.css',
    'options.js',
    'icons\icon16.png',
    'icons\icon32.png',
    'icons\icon48.png',
    'icons\icon128.png',
    'icons\chevron.svg'
)

foreach ($relPath in $runtimeFiles) {
    $fullPath = Join-Path $repoRoot $relPath
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "必須の実行時ファイルが見つかりません: $relPath"
    }
}

$distDir = Join-Path $repoRoot 'dist'
if (-not (Test-Path -LiteralPath $distDir -PathType Container)) {
    New-Item -ItemType Directory -Path $distDir | Out-Null
}

$zipName = "Tab_Sorter_for_Chromium-v$version.zip"
$zipPath = Join-Path $distDir $zipName
if (Test-Path -LiteralPath $zipPath) {
    Remove-Item -LiteralPath $zipPath -Force
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($relPath in $runtimeFiles) {
        $fullPath = Join-Path $repoRoot $relPath
        # ZIP標準に従いパス区切りを '/' に統一
        $entryName = $relPath.Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip,
            $fullPath,
            $entryName,
            [System.IO.Compression.CompressionLevel]::Optimal
        ) | Out-Null
    }
} finally {
    $zip.Dispose()
}

# SHA-256 チェックサム出力
$hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$checksumPath = "$zipPath.sha256"
Set-Content -LiteralPath $checksumPath -Value "$hash  $zipName" -Encoding Ascii

Write-Output "パッケージ生成完了: $zipPath"
Write-Output "SHA-256: $hash"
Write-Output "同梱ファイル数: $($runtimeFiles.Count)"
