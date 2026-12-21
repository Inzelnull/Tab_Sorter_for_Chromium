#Requires -Version 5.1
# Tab Sorter for Chromium - セキュリティ & 整合性検証スクリプト
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path

$failures = New-Object System.Collections.Generic.List[string]

function Assert-Condition {
    param(
        [bool]$Condition,
        [string]$Message
    )
    if ($Condition) {
        Write-Output "[PASS] $Message"
    } else {
        Write-Output "[FAIL] $Message"
        $failures.Add($Message)
    }
}

Write-Output '=== 1. Manifest V3 & バージョン整合性チェック ==='
$manifestPath = Join-Path $repoRoot 'manifest.json'
$packagePath = Join-Path $repoRoot 'package.json'
$optionsHtmlPath = Join-Path $repoRoot 'options.html'

$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$pkg = Get-Content -LiteralPath $packagePath -Raw -Encoding UTF8 | ConvertFrom-Json
$optionsHtml = Get-Content -LiteralPath $optionsHtmlPath -Raw -Encoding UTF8

Assert-Condition ($manifest.manifest_version -eq 3) 'manifest_version が 3 であること'
Assert-Condition ($manifest.version -match '^\d+\.\d+\.\d+$') "manifest.json の version が SemVer 形式であること ($($manifest.version))"
Assert-Condition ($manifest.version -eq $pkg.version) "manifest.json と package.json の version が一致すること ($($manifest.version))"
Assert-Condition ($optionsHtml -match ([regex]::Escape("v$($manifest.version)"))) 'options.html のフォールバックバージョン表示が一致すること'
Assert-Condition ([int]$manifest.minimum_chrome_version -ge 120) "minimum_chrome_version が 120 以上であること ($($manifest.minimum_chrome_version))"
Assert-Condition ($manifest.background.type -eq 'module') 'background service_worker が ES Module (type: module) であること'

Write-Output "`n=== 2. 最小権限・CSP セキュリティチェック ==="
$allowedPermissions = @('tabs', 'tabGroups', 'contextMenus', 'storage')
$unexpectedPermissions = @($manifest.permissions | Where-Object { $_ -notin $allowedPermissions })
Assert-Condition ($unexpectedPermissions.Count -eq 0) '不要・過剰な権限が宣言されていないこと'
Assert-Condition ($null -eq $manifest.PSObject.Properties['host_permissions']) 'host_permissions を要求していないこと'
Assert-Condition ($null -eq $manifest.PSObject.Properties['web_accessible_resources']) 'web_accessible_resources を不要に公開していないこと'
Assert-Condition ($null -eq $manifest.PSObject.Properties['externally_connectable']) 'externally_connectable を公開していないこと'

$csp = [string]$manifest.content_security_policy.extension_pages
Assert-Condition ($csp -match "default-src 'self'") "CSP に default-src 'self' が含まれること"
Assert-Condition ($csp -match "script-src 'self'") "CSP に script-src 'self' が含まれること"
Assert-Condition ($csp -match "object-src 'none'") "CSP に object-src 'none' が含まれること"
Assert-Condition ($csp -match "base-uri 'none'") "CSP に base-uri 'none' が含まれること"
Assert-Condition ($csp -match "form-action 'none'") "CSP に form-action 'none' が含まれること"
Assert-Condition ($csp -match "frame-ancestors 'none'") "CSP に frame-ancestors 'none' が含まれること"
Assert-Condition ($csp -notmatch 'unsafe-eval|unsafe-inline|http:|https:') 'CSP に危険な緩和指定がないこと'

Write-Output "`n=== 3. ゼロ依存（サプライチェーン保護）チェック ==="
$hasDeps = ($null -ne $pkg.PSObject.Properties['dependencies']) -and ($pkg.dependencies.PSObject.Properties.Count -gt 0)
$hasDevDeps = ($null -ne $pkg.PSObject.Properties['devDependencies']) -and ($pkg.devDependencies.PSObject.Properties.Count -gt 0)
Assert-Condition (-not $hasDeps -and -not $hasDevDeps) 'package.json に外部サードパーティ依存が存在しないこと'

Write-Output "`n=== 4. 実行時ソースコード静的セキュリティスキャン ==="
$runtimeCodeFiles = @(
    'background.js',
    'lib\core.js',
    'options.js',
    'options.html',
    'options.css'
)

$forbiddenPatterns = @(
    @{ Name = 'innerHTML'; Regex = '\.innerHTML\b' },
    @{ Name = 'outerHTML'; Regex = '\.outerHTML\b' },
    @{ Name = 'insertAdjacentHTML'; Regex = '\binsertAdjacentHTML\s*\(' },
    @{ Name = 'document.write'; Regex = '\bdocument\.write\s*\(' },
    @{ Name = 'eval()'; Regex = '\beval\s*\(' },
    @{ Name = 'new Function()'; Regex = '\bnew\s+Function\s*\(' },
    @{ Name = 'document.execCommand()'; Regex = '\bexecCommand\s*\(' },
    @{ Name = 'alert()'; Regex = '\balert\s*\(' },
    @{ Name = 'inline event handler (on*=)'; Regex = '\bon(click|load|error|mouseover|change|input)\s*=' },
    @{ Name = 'data: URI in runtime assets'; Regex = 'url\(\s*["'']?data:' },
    @{ Name = 'external fetch/XHR/CDN URL'; Regex = '(https?://|//cdn\.|fetch\s*\(|XMLHttpRequest|WebSocket)' }
)

foreach ($relPath in $runtimeCodeFiles) {
    $fullPath = Join-Path $repoRoot $relPath
    Assert-Condition (Test-Path -LiteralPath $fullPath -PathType Leaf) "ファイルが存在すること: $relPath"
    $rawContent = Get-Content -LiteralPath $fullPath -Raw -Encoding UTF8
    # コメント（JS/CSSブロックコメント・JS行コメント・HTMLコメント）を除外してコード本体のみを検査
    $codeOnly = [regex]::Replace($rawContent, '/\*[\s\S]*?\*/', '')
    $codeOnly = [regex]::Replace($codeOnly, '<!--[\s\S]*?-->', '')
    if ($relPath -like '*.js') {
        $codeOnly = [regex]::Replace($codeOnly, '(?m)^\s*//.*$', '')
    }

    foreach ($pat in $forbiddenPatterns) {
        $matched = [regex]::IsMatch($codeOnly, $pat.Regex)
        Assert-Condition (-not $matched) "$relPath に禁止パターン [$($pat.Name)] が含まれないこと"
    }
}

Write-Output "`n=== 5. アセット参照整合性チェック ==="
$requiredAssets = @(
    'icons\icon16.png',
    'icons\icon32.png',
    'icons\icon48.png',
    'icons\icon128.png',
    'icons\chevron.svg'
)
foreach ($asset in $requiredAssets) {
    $assetPath = Join-Path $repoRoot $asset
    Assert-Condition (Test-Path -LiteralPath $assetPath -PathType Leaf) "アセットファイルが存在すること: $asset"
}

Write-Output "`n=== 6. Node.js ユニットテスト実行チェック ==="
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($null -ne $nodeCmd) {
    & node --test (Join-Path $repoRoot 'test_suite.js')
    Assert-Condition ($LASTEXITCODE -eq 0) 'Node.js ユニットテストがすべてパスすること'
} else {
    Write-Output '[INFO] ローカル環境に Node.js が未インストールのため、Node テスト実行はスキップされました（CI または Node 22+ 環境で npm test 実行可能）。'
}

Write-Output "`n========================================"
if ($failures.Count -gt 0) {
    Write-Error "検証失敗 ($($failures.Count) 件): $($failures -join '; ')"
    exit 1
}
Write-Output 'ALL SECURITY & INTEGRITY CHECKS PASSED!'
