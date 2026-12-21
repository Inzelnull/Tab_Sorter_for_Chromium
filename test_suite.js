/**
 * Tab Sorter for Chromium - 総合テスト & セキュリティ不変条件スイート (test_suite.js)
 *
 * Node.js 組み込みテストランナー (node:test) を使用し、外部パッケージ依存ゼロで実行可能です。
 * 実装本体 (lib/core.js) を直接インポートして検証します。
 *
 * 実行方法:
 *   npm test
 *   または
 *   node --test test_suite.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SETTINGS,
  MAX_COMPARE_STRING_LENGTH,
  sanitizeSettings,
  normalizeForComparison,
  compareStrings,
  parseUrlForSort,
  compareTabs,
  compareGroups,
  planDomainGroups
} from './lib/core.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// =============================================================================
// Test 1: 自然順ソートおよび全角英数字の正規化比較
// =============================================================================
describe('Test 1: 自然順ソート（1, 2, 10）および全角数字', () => {
  it('半角・全角が混在しても自然順で整列されること', () => {
    const input = ['タブ10', 'タブ2', 'タブ1', 'タブ２０', 'タブ１', 'タブ２'];
    const asc = [...input].sort((a, b) => compareStrings(a, b, false));

    assert.equal(normalizeForComparison(asc[0]), 'タブ1');
    assert.equal(normalizeForComparison(asc[1]), 'タブ1');
    assert.equal(normalizeForComparison(asc[2]), 'タブ2');
    assert.equal(normalizeForComparison(asc[3]), 'タブ2');
    assert.equal(normalizeForComparison(asc[4]), 'タブ10');
    assert.equal(normalizeForComparison(asc[5]), 'タブ20');
  });

  it('降順ソートが正しく逆転すること', () => {
    const input = ['Item 2', 'Item 10', 'Item 1'];
    const desc = [...input].sort((a, b) => compareStrings(a, b, true));
    assert.deepEqual(desc, ['Item 10', 'Item 2', 'Item 1']);
  });
});

// =============================================================================
// Test 2: URLソート機能（ドメイン優先 & パスの自然順）
// =============================================================================
describe('Test 2: URLソート機能（ドメイン優先 & パスの自然順）', () => {
  it('www. の有無を吸収してドメイン優先・パス自然順でソートされること', () => {
    const testTabs = [
      { id: 1, title: 'GitHub Repo 10', url: 'https://github.com/user/repo10' },
      { id: 2, title: 'GitHub Repo 2', url: 'https://github.com/user/repo2' },
      { id: 3, title: 'Amazon Top', url: 'https://www.amazon.co.jp/' },
      { id: 4, title: 'Google Search', url: 'https://google.com/search?q=test' },
      { id: 5, title: 'Google About', url: 'https://google.com/about' },
      { id: 6, title: 'Amazon Item', url: 'https://amazon.co.jp/dp/B000' }
    ];

    const sorted = [...testTabs].sort((a, b) => compareTabs(a, b, 'url', false, 'domain'));

    assert.equal(parseUrlForSort(sorted[0].url).host, 'amazon.co.jp');
    assert.equal(parseUrlForSort(sorted[1].url).host, 'amazon.co.jp');
    assert.equal(sorted[2].url, 'https://github.com/user/repo2');
    assert.equal(sorted[3].url, 'https://github.com/user/repo10');
    assert.equal(sorted[4].url, 'https://google.com/about');
    assert.equal(sorted[5].url, 'https://google.com/search?q=test');
  });
});

// =============================================================================
// Test 3: タブグループの中身と配置の検証
// =============================================================================
describe('Test 3: タブグループの中身と末尾配置', () => {
  it('グループ外タブのソート・グループ末尾配置・グループ内ソートが正常に動作すること', () => {
    let tabs = [
      { id: 1, title: 'タブ10', groupId: -1, pinned: false, index: 0 },
      { id: 2, title: 'タブ2', groupId: -1, pinned: false, index: 1 },
      { id: 3, title: 'グループB-タブ10', groupId: 200, pinned: false, index: 2 },
      { id: 4, title: 'グループB-タブ2', groupId: 200, pinned: false, index: 3 },
      { id: 5, title: 'グループA-タブ2', groupId: 100, pinned: false, index: 4 },
      { id: 6, title: 'グループA-タブ1', groupId: 100, pinned: false, index: 5 }
    ];
    const groups = [
      { id: 200, title: 'プロジェクトB' },
      { id: 100, title: 'プロジェクトA' }
    ];

    function moveTab(tabId, targetIndex) {
      const idx = tabs.findIndex(t => t.id === tabId);
      const [t] = tabs.splice(idx, 1);
      if (targetIndex >= tabs.length) tabs.push(t);
      else tabs.splice(targetIndex, 0, t);
      tabs.forEach((item, i) => { item.index = i; });
    }

    function moveGroupToEnd(groupId) {
      const gTabs = tabs.filter(t => t.groupId === groupId);
      tabs = tabs.filter(t => t.groupId !== groupId);
      tabs.push(...gTabs);
      tabs.forEach((item, i) => { item.index = i; });
    }

    const ungrouped = tabs.filter(t => t.groupId < 0).sort((a, b) => compareTabs(a, b, 'title', false));
    ungrouped.forEach((t, i) => moveTab(t.id, i));

    const sortedG = [...groups].sort((a, b) => compareGroups(a, b, false));
    for (const g of sortedG) {
      moveGroupToEnd(g.id);
    }
    for (const g of sortedG) {
      const gTabs = tabs.filter(t => t.groupId === g.id).sort((a, b) => compareTabs(a, b, 'title', false));
      let tIdx = Math.min(...gTabs.map(t => t.index));
      for (const t of gTabs) {
        moveTab(t.id, tIdx);
        tIdx++;
      }
    }

    assert.deepEqual(
      tabs.map(t => t.title),
      ['タブ2', 'タブ10', 'グループA-タブ1', 'グループA-タブ2', 'グループB-タブ2', 'グループB-タブ10']
    );
  });
});

// =============================================================================
// Test 4: 同一ドメインでのタブグループ自動作成（planDomainGroups 本体検証）
// =============================================================================
describe('Test 4: 同一ドメインでのタブグループ自動作成機能', () => {
  it('未所属Webタブのみ対象・先頭位置配置・順序維持・www除去ドメイン名で計画されること', () => {
    const tabs = [
      { id: 1, title: 'Google Search 1', url: 'https://www.google.com/search?q=1', groupId: -1, pinned: false, index: 0 },
      { id: 2, title: 'GitHub Repo A', url: 'https://github.com/repoA', groupId: -1, pinned: false, index: 1 },
      { id: 3, title: '既存グループ タブ1', url: 'https://www.google.com/search?q=exist', groupId: 99, pinned: false, index: 2 },
      { id: 4, title: 'Google Search 2', url: 'https://google.com/search?q=2', groupId: -1, pinned: false, index: 3 },
      { id: 5, title: '単独タブ (Amazon)', url: 'https://www.amazon.co.jp/', groupId: -1, pinned: false, index: 4 },
      { id: 6, title: 'GitHub Repo B', url: 'https://github.com/repoB', groupId: -1, pinned: false, index: 5 },
      { id: 7, title: 'Google Search 3', url: 'https://google.com/search?q=3', groupId: -1, pinned: false, index: 6 }
    ];

    const { groupsToCreate, finalTabs } = planDomainGroups(tabs, -1);

    // 作成対象は google.com と github.com の2つのみ
    assert.equal(groupsToCreate.length, 2);
    assert.equal(groupsToCreate[0].domain, 'google.com');
    assert.equal(groupsToCreate[0].firstIndex, 0);
    assert.deepEqual(groupsToCreate[0].tabs.map(t => t.id), [1, 4, 7]);

    assert.equal(groupsToCreate[1].domain, 'github.com');
    assert.equal(groupsToCreate[1].firstIndex, 1);
    assert.deepEqual(groupsToCreate[1].tabs.map(t => t.id), [2, 6]);

    // 既存グループ(id:3)と単独タブ(id:5)を含めた最終並び順
    assert.deepEqual(finalTabs.map(t => t.id), [1, 4, 7, 2, 6, 3, 5]);
  });
});

// =============================================================================
// Test 5〜8: セキュリティ検証スイート
// =============================================================================
describe('Security 1: ストレージ設定のホワイトリスト検証とプロトタイプ汚染対策', () => {
  it('不正な型・未知の値・余分なプロパティを排除し安全な設定のみ返すこと', () => {
    const poisoned = JSON.parse(
      '{"defaultSortBy":"<script>","defaultDescending":"true","urlSortMode":"evil","enablePageContextMenu":"false","__proto__":{"polluted":true},"extra":"ignored"}'
    );
    const sanitized = sanitizeSettings(poisoned);

    assert.deepEqual(sanitized, {
      defaultSortBy: DEFAULT_SETTINGS.defaultSortBy,
      defaultDescending: DEFAULT_SETTINGS.defaultDescending,
      urlSortMode: DEFAULT_SETTINGS.urlSortMode,
      enablePageContextMenu: DEFAULT_SETTINGS.enablePageContextMenu
    });
    assert.equal(({}).polluted, undefined);
    assert.equal('extra' in sanitized, false);
  });

  it('null / undefined / プリミティブ入力でも安全にデフォルトを返すこと', () => {
    assert.deepEqual(sanitizeSettings(null), { ...DEFAULT_SETTINGS });
    assert.deepEqual(sanitizeSettings(undefined), { ...DEFAULT_SETTINGS });
    assert.deepEqual(sanitizeSettings('invalid'), { ...DEFAULT_SETTINGS });
  });

  it('正当な設定値はそのまま保持すること', () => {
    assert.deepEqual(
      sanitizeSettings({
        defaultSortBy: 'title',
        defaultDescending: true,
        urlSortMode: 'full',
        enablePageContextMenu: false
      }),
      {
        defaultSortBy: 'title',
        defaultDescending: true,
        urlSortMode: 'full',
        enablePageContextMenu: false
      }
    );
  });
});

describe('Security 2: 非Webスキーム・内部URL保護と情報漏洩防止', () => {
  it('chrome://, edge://, chrome-extension://, file://, data:, javascript: はWebドメインとして扱わないこと', () => {
    const nonWebUrls = [
      'chrome://extensions/',
      'chrome://settings/',
      'edge://extensions/shortcuts',
      'chrome-extension://abcdefghijklmnop/options.html',
      'file:///C:/Users/example/index.html',
      'about:blank',
      'javascript:alert(1)',
      'data:text/html,<h1>test</h1>'
    ];

    for (const url of nonWebUrls) {
      const parsed = parseUrlForSort(url);
      assert.equal(parsed.isWebUrl, false, `isWebUrl must be false for ${url}`);
      assert.equal(parsed.host, '', `host must be empty for ${url}`);
    }
  });

  it('同一拡張機能IDや内部ページの複数タブが自動グループ化されないこと', () => {
    const tabs = [
      { id: 1, url: 'chrome-extension://secret-ext-id/page1.html', groupId: -1, pinned: false, index: 0 },
      { id: 2, url: 'chrome-extension://secret-ext-id/page2.html', groupId: -1, pinned: false, index: 1 },
      { id: 3, url: 'chrome://settings/privacy', groupId: -1, pinned: false, index: 2 },
      { id: 4, url: 'chrome://settings/security', groupId: -1, pinned: false, index: 3 }
    ];

    const { groupsToCreate } = planDomainGroups(tabs, -1);
    assert.equal(groupsToCreate.length, 0);
  });
});

describe('Security 3: 長大文字列・巨大 data: URI に対するDoS緩和', () => {
  it('MAX_COMPARE_STRING_LENGTH を超える文字列が安全に上限キャップされること', () => {
    const huge = 'a'.repeat(MAX_COMPARE_STRING_LENGTH * 5);
    const normalized = normalizeForComparison(huge);
    assert.equal(normalized.length, MAX_COMPARE_STRING_LENGTH);

    const hugeDataUrl = `data:text/plain;base64,${'A'.repeat(100000)}`;
    const parsed = parseUrlForSort(hugeDataUrl);
    assert.equal(parsed.isWebUrl, false);
    assert.equal(parsed.raw.length, MAX_COMPARE_STRING_LENGTH);
  });
});

describe('Security 4: Manifest V3・CSP・ソースコード静的セキュリティ不変条件', () => {
  it('manifest.json が最小権限・厳格CSP・MV3最新要件を満たしていること', () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));

    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.version, pkg.version);
    assert.ok(Number(manifest.minimum_chrome_version) >= 120);
    assert.equal(manifest.background.type, 'module');

    const allowedPermissions = new Set(['tabs', 'tabGroups', 'contextMenus', 'storage']);
    for (const perm of manifest.permissions) {
      assert.ok(allowedPermissions.has(perm), `Unexpected permission: ${perm}`);
    }
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.web_accessible_resources, undefined);
    assert.equal(manifest.externally_connectable, undefined);

    const csp = manifest.content_security_policy?.extension_pages || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /base-uri 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline|https?:/);

    // サプライチェーン保護: 外部パッケージ依存ゼロ
    assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
    assert.equal(Object.keys(pkg.devDependencies || {}).length, 0);
  });

  it('実行時ソースコードに XSS シンク・危険API・外部通信が含まれないこと', () => {
    const files = ['background.js', 'lib/core.js', 'options.js', 'options.html', 'options.css'];
    const forbidden = [
      /\.innerHTML\b/,
      /\.outerHTML\b/,
      /\binsertAdjacentHTML\s*\(/,
      /\bdocument\.write\s*\(/,
      /\beval\s*\(/,
      /\bnew\s+Function\s*\(/,
      /\bexecCommand\s*\(/,
      /\balert\s*\(/,
      /url\(\s*["']?data:/,
      /\b(fetch|XMLHttpRequest|WebSocket)\b/,
      /https?:\/\//
    ];

    for (const rel of files) {
      const raw = readFileSync(join(__dirname, rel), 'utf8');
      let codeOnly = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/<!--[\s\S]*?-->/g, '');
      if (rel.endsWith('.js')) {
        codeOnly = codeOnly.replace(/^\s*\/\/.*$/gm, '');
      }

      for (const regex of forbidden) {
        assert.doesNotMatch(codeOnly, regex, `${rel} matched forbidden pattern ${regex}`);
      }
    }
  });
});
