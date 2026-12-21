# Security Policy

## サポート対象バージョン

| バージョン | サポート状況 |
| :--- | :--- |
| 1.3.x | サポート対象（現行リリース） |
| 1.2.x | セキュリティ修正のみ |
| < 1.2.0 | サポート終了 |

## セキュリティ設計原則

Tab Sorter for Chromium は以下のセキュリティ基準に基づいて設計・検証されています。

1. **サプライチェーン・ゼロ依存**
   - 実行時・テスト時ともにサードパーティ製 npm パッケージおよび外部 CDN に一切依存しません。
2. **最小権限の原則（Least Privilege）**
   - 要求する権限は `tabs`, `tabGroups`, `contextMenus`, `storage` の4つのみです。
   - `host_permissions`、Webページへのコンテンツスクリプト注入、外部ネットワーク通信（`fetch` / `XMLHttpRequest` / `WebSocket`）、テレメトリ収集は一切行いません。
3. **厳格な Content Security Policy (CSP)**
   - `manifest.json` にて `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';` を明示適用しています。
4. **DOM-based XSS 対策**
   - `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `eval` / `new Function` を一切使用せず、`createElement` と `textContent` のみでUIを構築しています。
5. **入力検証・プライバシー・DoS 緩和**
   - `chrome.storage.sync` から読み込む設定値にはホワイトリスト検証（`sanitizeSettings`）を適用し、不正値やプロトタイプ汚染を防止しています。
   - ドメイングループ化は `http:` / `https:` スキームのみを対象とし、`chrome://`, `edge://`, `chrome-extension://`, `file://`, `data:`, `javascript:` 等の内部URLや拡張機能IDをドメインとして扱いません。
   - 文字列比較・正規化時の文字長上限（`MAX_COMPARE_STRING_LENGTH`）により、極端に長い文字列での処理負荷増大を防止しています。
   - 閲覧中のドメイン名・URLはコンソールログへ出力しません。
6. **最小構成パッケージング**
   - `scripts/package.ps1` により、テストコードやドキュメントを除いた実行時ファイルのみを ZIP 化し、SHA-256 チェックサムを併せて生成します。

## 脆弱性の報告

セキュリティ上の問題を発見された場合は、公開 Issue ではなくリポジトリ管理者の GitHub Security Advisories（Private Vulnerability Reporting）または直接の連絡手段よりご報告ください。
