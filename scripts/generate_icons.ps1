#Requires -Version 5.1
# Tab Sorter for Chromium - アイコン自動生成スクリプト
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$csPath = Join-Path $scriptDir 'IconGenerator.cs'
$iconsDir = Resolve-Path (Join-Path $scriptDir '..\icons')

if (-not (Test-Path -LiteralPath $csPath -PathType Leaf)) {
    throw "IconGenerator.cs が見つかりません: $csPath"
}

Add-Type -LiteralPath $csPath -ReferencedAssemblies System.Drawing

$sizes = @(16, 32, 48, 128)
foreach ($size in $sizes) {
    $outPath = Join-Path $iconsDir.Path "icon$size.png"
    [IconGenerator]::Generate($size, $outPath)
    Write-Output "アイコン生成完了: $outPath ($size x $size)"
}
