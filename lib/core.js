/**
 * Tab Sorter for Chromium - コアロジックモジュール (lib/core.js)
 *
 * 副作用のない純粋関数（設定サニタイズ、自然順比較、URL解析、タブ/グループ比較、
 * 同一ドメイングループ化計画）を ES Module として集約しています。
 * background.js・options.js・test_suite.js のすべてから共通利用されます。
 */

// =============================================================================
// 定数および設定スキーマ
// =============================================================================

/**
 * 拡張機能のデフォルト設定値（変更不可）
 */
export const DEFAULT_SETTINGS = Object.freeze({
  // アイコンクリック時のソート基準: 'url' (URL順) または 'title' (タイトル順)
  defaultSortBy: 'url',
  // アイコンクリック時の並び順: false (昇順), true (降順)
  defaultDescending: false,
  // URLソート時の方式: 'domain' (ドメイン優先・サイトごとにまとめる), 'full' (URL全体直接比較)
  urlSortMode: 'domain',
  // ページ上の右クリックコンテキストメニューを表示するか: true (表示), false (非表示)
  enablePageContextMenu: true
});

const VALID_SORT_BY = new Set(['url', 'title']);
const VALID_URL_SORT_MODE = new Set(['domain', 'full']);

/**
 * 文字列正規化・比較時の最大文字長（巨大な data: URI 等による DoS / パフォーマンス低下を防止）
 */
export const MAX_COMPARE_STRING_LENGTH = 2048;

/**
 * ストレージや外部から受け取った設定オブジェクトをホワイトリスト検証し、
 * 安全なプレーンオブジェクトとして返します（プロトタイプ汚染・不正値対策）。
 *
 * @param {unknown} raw - 未検証の設定データ
 * @returns {{ defaultSortBy: 'url'|'title', defaultDescending: boolean, urlSortMode: 'domain'|'full', enablePageContextMenu: boolean }}
 */
export function sanitizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};

  const defaultSortBy =
    typeof source.defaultSortBy === 'string' && VALID_SORT_BY.has(source.defaultSortBy)
      ? source.defaultSortBy
      : DEFAULT_SETTINGS.defaultSortBy;

  const defaultDescending =
    typeof source.defaultDescending === 'boolean'
      ? source.defaultDescending
      : DEFAULT_SETTINGS.defaultDescending;

  const urlSortMode =
    typeof source.urlSortMode === 'string' && VALID_URL_SORT_MODE.has(source.urlSortMode)
      ? source.urlSortMode
      : DEFAULT_SETTINGS.urlSortMode;

  const enablePageContextMenu =
    typeof source.enablePageContextMenu === 'boolean'
      ? source.enablePageContextMenu
      : DEFAULT_SETTINGS.enablePageContextMenu;

  return {
    defaultSortBy,
    defaultDescending,
    urlSortMode,
    enablePageContextMenu
  };
}

// =============================================================================
// 文字列比較・正規化ロジック
// =============================================================================

/**
 * 自然順（1, 2, 10 等）および大文字小文字・アクセントを考慮した文字列比較用 Collator。
 * numeric: true により、文字列内の数値を数値順として自然に比較します。
 */
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
});

/**
 * 比較用に文字列を正規化します。
 * - 最大文字長で上限を設け、極端に長い文字列（巨大 data: URI 等）での処理負荷を抑制
 * - NFKC正規化により、全角英数（'１' -> '1', 'Ａ' -> 'A'）などを半角に統一
 * - 前後の余分な空白文字をトリム
 *
 * @param {string|null|undefined} str - 正規化対象の文字列
 * @returns {string} 正規化後の文字列
 */
export function normalizeForComparison(str) {
  if (typeof str !== 'string') return '';
  const bounded = str.length > MAX_COMPARE_STRING_LENGTH
    ? str.slice(0, MAX_COMPARE_STRING_LENGTH)
    : str;
  return bounded.normalize('NFKC').trim();
}

/**
 * 自然順・全角英数対応の汎用文字列比較関数
 *
 * @param {string|null|undefined} a - 比較対象文字列 A
 * @param {string|null|undefined} b - 比較対象文字列 B
 * @param {boolean} [descending=false] - true の場合は降順、false の場合は昇順
 * @returns {number} 比較結果（負数: aが先、0: 等価、正数: bが先）
 */
export function compareStrings(a, b, descending = false) {
  const normA = normalizeForComparison(a);
  const normB = normalizeForComparison(b);
  let res = collator.compare(normA, normB);

  // 正規化後に同等と判定された場合（全角と半角の違いなど）、
  // 元の文字列を使ってタイブレーク（順序の決定論的安定性を保つ）
  if (res === 0) {
    const rawA = typeof a === 'string' ? a.slice(0, MAX_COMPARE_STRING_LENGTH) : '';
    const rawB = typeof b === 'string' ? b.slice(0, MAX_COMPARE_STRING_LENGTH) : '';
    res = rawA.localeCompare(rawB, undefined, { numeric: true });
  }

  return descending ? -res : res;
}

/**
 * URL文字列をホスト名、パス、生URL、Webスキーム判定に分解します。
 * セキュリティおよびプライバシー保護のため、http: / https: スキームのみを
 * Webドメインとして抽出し、chrome://・edge://・chrome-extension://・file://・
 * data:・javascript: 等の内部/非Webスキームはホスト名抽出から除外します。
 *
 * @param {string|null|undefined} urlStr - 対象URL文字列
 * @returns {{ host: string, path: string, raw: string, isWebUrl: boolean }}
 */
export function parseUrlForSort(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') {
    return { host: '', path: '', raw: '', isWebUrl: false };
  }

  const boundedRaw = urlStr.length > MAX_COMPARE_STRING_LENGTH
    ? urlStr.slice(0, MAX_COMPARE_STRING_LENGTH)
    : urlStr;

  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      // www. の有無で同一サイトが分散しないよう、ホスト名から 'www.' を除去して小文字化
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const path = (parsed.pathname + parsed.search + parsed.hash).slice(0, MAX_COMPARE_STRING_LENGTH);
      return { host, path, raw: boundedRaw, isWebUrl: Boolean(host) };
    }
    // 非HTTP(S)スキーム（chrome://, edge://, chrome-extension://, file://, data:, javascript: 等）は
    // ドメインとして扱わず、生のURL文字列のみで比較する
    return { host: '', path: '', raw: boundedRaw, isWebUrl: false };
  } catch {
    return { host: '', path: '', raw: boundedRaw, isWebUrl: false };
  }
}

/**
 * 2つのタブを比較するメイン比較関数
 *
 * @param {{ id?: number, title?: string, url?: string }} tabA - 比較対象タブ A
 * @param {{ id?: number, title?: string, url?: string }} tabB - 比較対象タブ B
 * @param {'title'|'url'} [sortBy='title'] - ソート基準 ('title' または 'url')
 * @param {boolean} [descending=false] - true の場合は降順、false の場合は昇順
 * @param {'domain'|'full'} [urlSortMode='domain'] - URL比較時の方式
 * @returns {number} 比較結果
 */
export function compareTabs(tabA, tabB, sortBy = 'title', descending = false, urlSortMode = 'domain') {
  let res = 0;

  if (sortBy === 'url') {
    if (urlSortMode === 'domain') {
      const infoA = parseUrlForSort(tabA.url);
      const infoB = parseUrlForSort(tabB.url);

      // 1. ドメイン（ホスト名）優先比較
      res = compareStrings(infoA.host, infoB.host, descending);

      // 2. ホスト名が同一の場合は、パス・クエリで比較
      if (res === 0) {
        res = compareStrings(infoA.path, infoB.path, descending);
      }

      // 3. パスも同一の場合は、完全URL文字列で比較
      if (res === 0) {
        res = compareStrings(infoA.raw, infoB.raw, descending);
      }
    } else {
      res = compareStrings(tabA.url, tabB.url, descending);
    }

    // 4. URLが同一の場合は、ページタイトルでタイブレーク
    if (res === 0) {
      res = compareStrings(tabA.title, tabB.title, descending);
    }
  } else {
    // 1. ページタイトルで自然順比較
    res = compareStrings(tabA.title, tabB.title, descending);

    // 2. タイトルが完全に同じ場合は、URLでタイブレーク
    if (res === 0) {
      res = compareStrings(tabA.url, tabB.url, descending);
    }
  }

  // 最終タイブレーク: タブIDによる一意性の担保
  if (res === 0) {
    const idA = tabA.id || 0;
    const idB = tabB.id || 0;
    res = descending ? (idB - idA) : (idA - idB);
  }

  return res;
}

/**
 * タブグループ同士をグループ名（タイトル）で比較する関数
 *
 * @param {{ id: number, title?: string }} groupA
 * @param {{ id: number, title?: string }} groupB
 * @param {boolean} [descending=false]
 * @returns {number}
 */
export function compareGroups(groupA, groupB, descending = false) {
  let res = compareStrings(groupA.title, groupB.title, descending);
  // グループ名が同等の場合はグループIDで安定ソート
  if (res === 0) {
    res = descending ? (groupB.id - groupA.id) : (groupA.id - groupB.id);
  }
  return res;
}

// =============================================================================
// 同一ドメインタブグループ化の計画ロジック
// =============================================================================

/**
 * タブが未所属（かつピン留めされていない）かを判定します。
 *
 * @param {{ pinned?: boolean, groupId?: number|null }} tab
 * @param {number} [tabGroupNone=-1]
 * @returns {boolean}
 */
export function isUngroupedTab(tab, tabGroupNone = -1) {
  return !tab.pinned && (
    tab.groupId === undefined ||
    tab.groupId === null ||
    tab.groupId === tabGroupNone ||
    tab.groupId < 0
  );
}

/**
 * 同一ドメインの未所属タブ（http/https のみ・2タブ以上）を自動グループ化するための
 * 作成計画および最終並び順を計算します。
 *
 * @param {Array<{ id: number, url?: string, groupId?: number|null, pinned?: boolean, index?: number }>} tabs
 * @param {number} [tabGroupNone=-1]
 * @returns {{ groupsToCreate: Array<{ domain: string, tabs: Array, firstIndex: number }>, finalTabs: Array }}
 */
export function planDomainGroups(tabs, tabGroupNone = -1) {
  const domainTabsMap = new Map();

  for (const tab of tabs) {
    if (!isUngroupedTab(tab, tabGroupNone)) continue;
    const parsed = parseUrlForSort(tab.url);
    if (parsed.isWebUrl && parsed.host) {
      if (!domainTabsMap.has(parsed.host)) {
        domainTabsMap.set(parsed.host, []);
      }
      domainTabsMap.get(parsed.host).push(tab);
    }
  }

  // 2つ以上のタブがあるドメインのみをグループ化対象とする
  const targetDomainMap = new Map();
  for (const [domain, dTabs] of domainTabsMap.entries()) {
    if (dTabs.length >= 2) {
      targetDomainMap.set(domain, dTabs);
    }
  }

  const groupsToCreate = [];
  const handledDomains = new Set();
  const finalTabs = [];

  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (isUngroupedTab(tab, tabGroupNone)) {
      const parsed = parseUrlForSort(tab.url);
      if (parsed.isWebUrl && targetDomainMap.has(parsed.host)) {
        if (!handledDomains.has(parsed.host)) {
          handledDomains.add(parsed.host);
          const dTabs = targetDomainMap.get(parsed.host);
          groupsToCreate.push({
            domain: parsed.host,
            tabs: dTabs,
            firstIndex: tab.index ?? i
          });
          for (const dt of dTabs) {
            finalTabs.push(dt);
          }
        }
        continue;
      }
    }
    finalTabs.push(tab);
  }

  return { groupsToCreate, finalTabs };
}
