/**
 * Tab Sorter for Chromium - オプション設定スクリプト (options.js / ES Module)
 *
 * 【主な役割】
 * 1. 登録されているキーボードショートカット一覧の動的取得・安全なDOM描画 (chrome.commands.getAll)
 * 2. ブラウザ（Chrome / Edge）に応じたショートカット設定ページへの誘導・タブオープン
 * 3. ユーザー設定（ソート基準、ソート方向、URL比較方式）の検証付き取得・保存 (chrome.storage.sync)
 * 4. 設定変更時の自動保存とフィードバック（トースト通知）
 *
 * 【セキュリティ方針】
 * - innerHTML を一切使用せず、DOM API（createElement / textContent / replaceChildren）のみで描画
 * - 非推奨API（document.execCommand 等）を使用せず、標準 Clipboard API のみを使用
 * - ストレージ読み書き時に必ずホワイトリスト検証（sanitizeSettings）を実施
 */

import { DEFAULT_SETTINGS, sanitizeSettings } from './lib/core.js';

// =============================================================================
// 定数定義
// =============================================================================

/**
 * 各コマンド名に対する人間向けのわかりやすい日本語表示ラベル
 */
const COMMAND_LABELS = Object.freeze({
  sort_url_asc: 'URL昇順ソート (ドメイン・パス順)',
  sort_url_desc: 'URL降順ソート (ドメイン・パス順)',
  sort_title_asc: 'タイトル昇順ソート (A → Z, 1 → 9)',
  sort_title_desc: 'タイトル降順ソート (Z → A, 9 → 1)'
});

const COMMAND_ORDER = Object.freeze([
  'sort_url_asc',
  'sort_url_desc',
  'sort_title_asc',
  'sort_title_desc'
]);

/**
 * 許可されたブラウザ内部ショートカット設定URL（ホワイトリスト固定）
 */
const BROWSER_SHORTCUTS_URLS = Object.freeze({
  edge: 'edge://extensions/shortcuts',
  chrome: 'chrome://extensions/shortcuts'
});

// =============================================================================
// ブラウザ判定とショートカット設定URLの決定
// =============================================================================

/**
 * ユーザーが利用しているブラウザ（Chrome または Edge）を判定し、
 * 対応するショートカット設定画面の内部URLを返します。
 *
 * @returns {string} 'edge://extensions/shortcuts' または 'chrome://extensions/shortcuts'
 */
function getBrowserShortcutsUrl() {
  const ua = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
    ? navigator.userAgent
    : '';
  if (ua.includes('Edg/')) {
    return BROWSER_SHORTCUTS_URLS.edge;
  }
  return BROWSER_SHORTCUTS_URLS.chrome;
}

// =============================================================================
// DOM要素の参照
// =============================================================================
const versionBadgeEl = document.getElementById('versionBadge');
const shortcutsListEl = document.getElementById('shortcutsList');
const btnOpenShortcuts = document.getElementById('btnOpenShortcuts');
const btnCopyShortcutsUrl = document.getElementById('btnCopyShortcutsUrl');
const shortcutsUrlTextEl = document.getElementById('shortcutsUrlText');
const manualGuideDetailsEl = document.getElementById('manualGuideDetails');

const selectSortBy = document.getElementById('defaultSortBy');
const selectDescending = document.getElementById('defaultDescending');
const selectUrlSortMode = document.getElementById('urlSortMode');
const selectEnablePageContextMenu = document.getElementById('enablePageContextMenu');
const toastEl = document.getElementById('toast');

// =============================================================================
// 安全なDOM生成ヘルパー（innerHTML 不使用）
// =============================================================================

/**
 * プレースホルダーメッセージ要素を安全に描画します。
 *
 * @param {HTMLElement} container
 * @param {string} message
 */
function renderPlaceholder(container, message) {
  const placeholder = document.createElement('div');
  placeholder.className = 'loading-placeholder';
  placeholder.textContent = message;
  container.replaceChildren(placeholder);
}

/**
 * ショートカット文字列（例: "Alt+Shift+S"）を、
 * 立体感のあるキートップ要素（<kbd>）の DocumentFragment として生成します。
 *
 * @param {string|undefined|null} shortcutStr
 * @returns {DocumentFragment}
 */
function createShortcutKeysFragment(shortcutStr) {
  const fragment = document.createDocumentFragment();

  if (!shortcutStr || typeof shortcutStr !== 'string' || shortcutStr.trim() === '') {
    const noneSpan = document.createElement('span');
    noneSpan.className = 'key-none';
    noneSpan.textContent = '未割り当て';
    fragment.appendChild(noneSpan);
    return fragment;
  }

  const keys = shortcutStr.split('+');
  keys.forEach((key, index) => {
    if (index > 0) {
      const sep = document.createElement('span');
      sep.className = 'key-separator';
      sep.textContent = '+';
      fragment.appendChild(sep);
    }
    const kbd = document.createElement('kbd');
    kbd.textContent = key.trim();
    fragment.appendChild(kbd);
  });

  return fragment;
}

/**
 * 現在ブラウザに登録されているショートカット情報を取得し、
 * オプション画面の一覧部分に安全にレンダリングします。
 */
async function loadAndRenderShortcuts() {
  if (!shortcutsListEl) return;

  if (!chrome.commands || !chrome.commands.getAll) {
    renderPlaceholder(shortcutsListEl, 'ショートカットAPIに対応していません。');
    return;
  }

  try {
    const commands = await chrome.commands.getAll();
    const validCommands = commands
      .filter(cmd => cmd.name && cmd.name !== '_execute_action')
      .sort((a, b) => {
        const idxA = COMMAND_ORDER.indexOf(a.name);
        const idxB = COMMAND_ORDER.indexOf(b.name);
        const orderA = idxA === -1 ? Number.MAX_SAFE_INTEGER : idxA;
        const orderB = idxB === -1 ? Number.MAX_SAFE_INTEGER : idxB;
        return orderA - orderB;
      });

    if (validCommands.length === 0) {
      renderPlaceholder(shortcutsListEl, 'ショートカットが見つかりませんでした。');
      return;
    }

    const fragment = document.createDocumentFragment();

    for (const cmd of validCommands) {
      const row = document.createElement('div');
      row.className = 'shortcut-row';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'shortcut-name';
      nameSpan.textContent = Object.prototype.hasOwnProperty.call(COMMAND_LABELS, cmd.name)
        ? COMMAND_LABELS[cmd.name]
        : (cmd.description || cmd.name);

      const keysDiv = document.createElement('div');
      keysDiv.className = 'shortcut-keys';
      keysDiv.appendChild(createShortcutKeysFragment(cmd.shortcut));

      row.appendChild(nameSpan);
      row.appendChild(keysDiv);
      fragment.appendChild(row);
    }

    shortcutsListEl.replaceChildren(fragment);
  } catch (err) {
    console.error('Tab Sorter: ショートカット一覧の取得に失敗しました。', err);
    renderPlaceholder(shortcutsListEl, 'ショートカットの取得に失敗しました。');
  }
}

// =============================================================================
// ショートカット変更画面を開く処理
// =============================================================================

/**
 * ブラウザの拡張機能ショートカット設定ページを開きます。
 * セキュリティ制限で直接開けない場合は、手動手順を展開しURLをコピーします。
 */
async function openShortcutsPage() {
  const url = getBrowserShortcutsUrl();
  try {
    await chrome.tabs.create({ url });
  } catch (error) {
    console.warn('Tab Sorter: ショートカット画面の直接オープンに失敗しました。', error);
    if (manualGuideDetailsEl) {
      manualGuideDetailsEl.open = true;
    }
    const copied = await copyShortcutsUrl(false);
    if (copied) {
      showToast('直接開けなかったためURLをコピーしました。アドレスバーに貼り付けてください');
    } else {
      showToast('下の案内手順に沿ってアドレスバーからショートカット設定画面を開いてください');
    }
  }
}

/**
 * ショートカット設定画面のURLを標準 Clipboard API でクリップボードにコピーします。
 *
 * @param {boolean} [notify=true] - トースト通知を表示するか
 * @returns {Promise<boolean>} コピーに成功した場合は true
 */
async function copyShortcutsUrl(notify = true) {
  const url = getBrowserShortcutsUrl();
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      throw new Error('Clipboard API is unavailable');
    }
    await navigator.clipboard.writeText(url);
    if (notify) {
      showToast('URLをクリップボードにコピーしました！');
    }
    return true;
  } catch (err) {
    console.warn('Tab Sorter: クリップボードへのコピーに失敗しました。', err);
    if (manualGuideDetailsEl) {
      manualGuideDetailsEl.open = true;
    }
    if (notify) {
      showToast('コピーに失敗しました。下の手順欄のURLを手動でコピーしてください');
    }
    return false;
  }
}

// =============================================================================
// 設定の読み込みと保存
// =============================================================================

/**
 * 保存済みの設定をストレージから読み込み、検証後にフォーム要素へ反映します。
 */
async function loadSettings() {
  try {
    const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    const safe = sanitizeSettings(stored);

    selectSortBy.value = safe.defaultSortBy;
    selectDescending.value = safe.defaultDescending ? 'true' : 'false';
    selectUrlSortMode.value = safe.urlSortMode;
    if (selectEnablePageContextMenu) {
      selectEnablePageContextMenu.value = safe.enablePageContextMenu ? 'true' : 'false';
    }
  } catch (err) {
    console.error('Tab Sorter: 設定の読み込みに失敗しました。', err);
  }
}

/**
 * 現在のフォーム値を検証し、ストレージに自動保存します。
 */
async function saveSettings() {
  try {
    const validated = sanitizeSettings({
      defaultSortBy: selectSortBy.value,
      defaultDescending: selectDescending.value === 'true',
      urlSortMode: selectUrlSortMode.value,
      enablePageContextMenu: selectEnablePageContextMenu
        ? selectEnablePageContextMenu.value !== 'false'
        : DEFAULT_SETTINGS.enablePageContextMenu
    });

    await chrome.storage.sync.set(validated);
    showToast('設定を保存しました');
  } catch (err) {
    console.error('Tab Sorter: 設定の保存に失敗しました。', err);
    showToast('設定の保存に失敗しました');
  }
}

/**
 * トースト通知を表示する補助関数
 *
 * @param {string} message
 */
let toastTimeout = null;
function showToast(message) {
  if (!toastEl) return;
  const msgEl = toastEl.querySelector('.toast-message');
  if (msgEl) msgEl.textContent = message;

  toastEl.classList.add('show');
  if (toastTimeout) clearTimeout(toastTimeout);

  toastTimeout = setTimeout(() => {
    toastEl.classList.remove('show');
  }, 2400);
}

// =============================================================================
// イベントリスナーの登録・初期化
// =============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  // manifest.json のバージョンを動的にバッジへ反映
  if (versionBadgeEl && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
    const manifest = chrome.runtime.getManifest();
    if (manifest && typeof manifest.version === 'string') {
      versionBadgeEl.textContent = `v${manifest.version}`;
    }
  }

  // ブラウザごとのURL案内テキストを更新
  const targetUrl = getBrowserShortcutsUrl();
  if (shortcutsUrlTextEl) {
    shortcutsUrlTextEl.textContent = targetUrl;
  }

  // 設定の読み込みとショートカット一覧の描画
  await loadSettings();
  await loadAndRenderShortcuts();

  // イベントリスナーのバインド
  btnOpenShortcuts?.addEventListener('click', openShortcutsPage);
  btnCopyShortcutsUrl?.addEventListener('click', () => {
    void copyShortcutsUrl(true);
  });

  // フォーム値が変更されたら即座に自動保存
  selectSortBy?.addEventListener('change', saveSettings);
  selectDescending?.addEventListener('change', saveSettings);
  selectUrlSortMode?.addEventListener('change', saveSettings);
  selectEnablePageContextMenu?.addEventListener('change', saveSettings);
});
