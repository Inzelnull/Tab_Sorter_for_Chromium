/**
 * Tab Sorter for Chromium - Chrome & Edge Extension
 * バックグラウンド・サービスワーカー (Service Worker / ES Module)
 *
 * 【主な機能】
 * 1. タブおよびタブグループの整然としたソート（昇順 / 降順）
 * 2. 「タイトル順」および「URL順（ドメイン階層優先）」の両対応
 * 3. 自然順ソート（例: 1, 2, 10）および全角英数字の正規化対応（例: １, ２, Ａ）
 * 4. タブグループの所属構造を完全維持し、グループ外タブの後ろ（ウィンドウ末尾）に整列
 * 5. 同一ドメインの未所属Webタブ（http/https）を自動でタブグループ化（右クリックメニュー対応）
 * 6. キーボードショートカット（manifest commands）の受信と即時実行
 * 7. ユーザー設定（ストレージ）のホワイトリスト検証とデフォルト挙動反映
 * 8. 外部ライブラリ依存ゼロ（Vanilla JS）＆ 最小権限で安全な設計
 */

import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  compareTabs,
  compareGroups,
  isUngroupedTab,
  planDomainGroups
} from './lib/core.js';

// =============================================================================
// ユーザー設定の読み込み（ホワイトリスト検証付き）
// =============================================================================

/**
 * Chrome Storage からユーザー設定を読み込み、ホワイトリスト検証済みの設定を返します。
 * 読み込みに失敗した場合や未保存・不正値の場合は安全なデフォルト値にフォールバックします。
 *
 * @returns {Promise<{ defaultSortBy: 'url'|'title', defaultDescending: boolean, urlSortMode: 'domain'|'full', enablePageContextMenu: boolean }>}
 */
async function getSettings() {
  try {
    if (chrome.storage && chrome.storage.sync) {
      const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      return sanitizeSettings(stored);
    }
  } catch (error) {
    console.warn('Tab Sorter: 設定の取得に失敗したためデフォルト設定を使用します。', error);
  }
  return sanitizeSettings(DEFAULT_SETTINGS);
}

// =============================================================================
// タブ並び替え（ソート実行）エンジン
// =============================================================================

// 多重実行防止用の排他制御フラグ（連打によるタブインデックスの不整合を抑止）
let isSorting = false;

/**
 * 現在アクティブなウィンドウ内のタブおよびタブグループを並び替えます。
 *
 * 【並び替えのルール】
 * 1. 最前列: ピン留めされたタブ（ピン留めタブ内でのみソート）
 * 2. 中間列: タブグループに属さない通常タブ（グループ外タブ同士でソート）
 * 3. 末尾列: タブグループ（グループ名順に末尾へ配置し、各グループ内でもタブをソート）
 *
 * @param {Object} [options]
 * @param {'title'|'url'} [options.sortBy='title'] - ソート基準 ('title' or 'url')
 * @param {boolean} [options.descending=false] - true: 降順, false: 昇順
 * @param {number} [options.windowId] - 対象ウィンドウID（未指定時は現在のウィンドウ）
 */
async function sortTabsInCurrentWindow({ sortBy = 'title', descending = false, windowId: targetWindowId } = {}) {
  if (isSorting) {
    return;
  }
  isSorting = true;

  const safeSortBy = sortBy === 'url' ? 'url' : 'title';
  const safeDescending = Boolean(descending);

  try {
    // 実行中表示: ツールバーアイコンのバッジにローディングインジケータを表示
    await setActionBadgeSafe('...', '#6366F1');

    // ユーザー設定（URLソート時のドメイン優先フラグなど）を取得
    const settings = await getSettings();
    const urlSortMode = settings.urlSortMode;

    // 対象ウィンドウに所属するタブをすべて取得
    const queryOptions = typeof targetWindowId === 'number' && targetWindowId >= 0
      ? { windowId: targetWindowId }
      : { currentWindow: true };
    const tabs = await chrome.tabs.query(queryOptions);
    if (!tabs || tabs.length <= 1) {
      showBadgeFeedback(safeSortBy, safeDescending);
      return;
    }

    const windowId = tabs[0].windowId;

    // -------------------------------------------------------------------------
    // ステップ 1: タブの種別分類
    // -------------------------------------------------------------------------
    const pinnedTabs = [];      // ピン留めタブ
    const ungroupedTabs = [];   // グループ外の通常タブ
    const groupedTabs = [];     // いずれかのタブグループに属するタブ

    const TAB_GROUP_NONE = (chrome.tabGroups && chrome.tabGroups.TAB_GROUP_ID_NONE) !== undefined
      ? chrome.tabGroups.TAB_GROUP_ID_NONE
      : -1;

    for (const tab of tabs) {
      if (tab.pinned) {
        pinnedTabs.push(tab);
      } else if (isUngroupedTab(tab, TAB_GROUP_NONE)) {
        ungroupedTabs.push(tab);
      } else {
        groupedTabs.push(tab);
      }
    }

    // -------------------------------------------------------------------------
    // ステップ 2: ピン留めタブおよびグループ外タブのソート
    // -------------------------------------------------------------------------
    pinnedTabs.sort((a, b) => compareTabs(a, b, safeSortBy, safeDescending, urlSortMode));
    ungroupedTabs.sort((a, b) => compareTabs(a, b, safeSortBy, safeDescending, urlSortMode));

    // -------------------------------------------------------------------------
    // ステップ 3: タブグループ情報の収集とグループのソート
    // -------------------------------------------------------------------------
    const groupMap = new Map();
    if (chrome.tabGroups && chrome.tabGroups.get && groupedTabs.length > 0) {
      const distinctGroupIds = [...new Set(groupedTabs.map(t => t.groupId))];
      for (const gid of distinctGroupIds) {
        try {
          const groupInfo = await chrome.tabGroups.get(gid);
          groupMap.set(gid, groupInfo);
        } catch {
          groupMap.set(gid, { id: gid, title: '' });
        }
      }
    }

    const sortedGroups = Array.from(groupMap.values()).sort((a, b) => compareGroups(a, b, safeDescending));

    // -------------------------------------------------------------------------
    // ステップ 4: タブの物理移動を実行
    // -------------------------------------------------------------------------

    // (A) ピン留めタブをウィンドウ先頭 (インデックス 0〜) に整列
    for (let i = 0; i < pinnedTabs.length; i++) {
      try {
        await chrome.tabs.move(pinnedTabs[i].id, { index: i });
      } catch (err) {
        console.warn('Tab Sorter: ピン留めタブの移動に失敗しました。', err);
      }
    }

    // (B) グループ外タブをピン留めタブの直後に整列
    const pinnedCount = pinnedTabs.length;
    for (let i = 0; i < ungroupedTabs.length; i++) {
      try {
        await chrome.tabs.move(ungroupedTabs[i].id, { index: pinnedCount + i });
      } catch (err) {
        console.warn('Tab Sorter: 非グループタブの移動に失敗しました。', err);
      }
    }

    // (C) 各タブグループをグループ名順に末尾へ配置し、各グループ内のタブも整列
    if (chrome.tabGroups && sortedGroups.length > 0) {
      for (const group of sortedGroups) {
        try {
          await chrome.tabGroups.move(group.id, { index: -1 });
        } catch (err) {
          console.warn('Tab Sorter: タブグループの末尾移動に失敗しました。', err);
        }
      }

      for (const group of sortedGroups) {
        try {
          const currentGroupTabs = await chrome.tabs.query({ windowId, groupId: group.id });
          if (!currentGroupTabs || currentGroupTabs.length <= 1) {
            continue;
          }

          currentGroupTabs.sort((a, b) => compareTabs(a, b, safeSortBy, safeDescending, urlSortMode));

          let targetIndex = Math.min(...currentGroupTabs.map(t => t.index));

          for (const tab of currentGroupTabs) {
            await chrome.tabs.move(tab.id, { index: targetIndex });
            targetIndex++;
          }
        } catch (err) {
          console.warn('Tab Sorter: グループ内のタブ移動に失敗しました。', err);
        }
      }
    }

    showBadgeFeedback(safeSortBy, safeDescending);

  } catch (error) {
    console.error('Tab Sorter 処理エラー:', error);
    await showErrorBadge();
  } finally {
    isSorting = false;
  }
}

// =============================================================================
// 同一ドメインでのタブグループ自動作成エンジン
// =============================================================================

/**
 * 現在アクティブなウィンドウ内の未所属Webタブ（http/https）を
 * 同一ドメインごとに自動でタブグループ化します。
 *
 * 【動作仕様】
 * 1. どのタブグループにも所属していない非ピン留めの http/https タブのみを対象とする
 * 2. 同一ドメインのタブが2つ以上存在する場合のみグループを作成する
 * 3. タブグループの位置は、所属タブの中で一番先頭（最小インデックス）にあった位置とする
 * 4. タブグループ内の並びは機能を実行する前の並びのままとする
 * 5. タブグループ名はドメイン名（'www.' を除いたホスト名）とする
 * @param {Object} [options]
 * @param {number} [options.windowId] - 対象ウィンドウID（未指定時は現在のウィンドウ）
 */
async function groupTabsByDomainInCurrentWindow({ windowId: targetWindowId } = {}) {
  if (isSorting) {
    return;
  }
  isSorting = true;

  try {
    await setActionBadgeSafe('...', '#6366F1');

    if (!chrome.tabGroups || !chrome.tabs.group) {
      console.warn('Tab Sorter: お使いのブラウザはタブグループAPIに対応していません。');
      showBadgeMessage('N/A', '#EF4444', 'タブグループAPI非対応');
      return;
    }

    const queryOptions = typeof targetWindowId === 'number' && targetWindowId >= 0
      ? { windowId: targetWindowId }
      : { currentWindow: true };
    const tabs = await chrome.tabs.query(queryOptions);
    if (!tabs || tabs.length <= 1) {
      showBadgeMessage('0GRP', '#10B981', '対象となるタブがありません');
      return;
    }

    const TAB_GROUP_NONE = (chrome.tabGroups && chrome.tabGroups.TAB_GROUP_ID_NONE) !== undefined
      ? chrome.tabGroups.TAB_GROUP_ID_NONE
      : -1;

    // 1〜3. 作成対象グループおよび理想の最終並び順を計算
    const { groupsToCreate, finalTabs } = planDomainGroups(tabs, TAB_GROUP_NONE);

    if (groupsToCreate.length === 0) {
      showBadgeMessage('0GRP', '#10B981', 'グループ化対象の同一ドメインタブがありません');
      return;
    }

    // 4. 新規タブグループの作成とタイトル設定
    const tabToGroupIdMap = new Map();
    for (const g of groupsToCreate) {
      try {
        const tabIds = g.tabs.map(t => t.id);
        const groupId = await chrome.tabs.group({ tabIds });
        await chrome.tabGroups.update(groupId, { title: g.domain });
        for (const t of g.tabs) {
          tabToGroupIdMap.set(t.id, groupId);
        }
      } catch (err) {
        // プライバシー保護のため、閲覧ドメイン名はログへ出力しない
        console.warn('Tab Sorter: タブグループの作成に失敗しました。', err);
      }
    }

    // 5. finalTabs をアイテム（新規/既存グループまたは単独タブ）ごとにまとめて左から順に整列
    const items = [];
    let currentItem = null;

    for (const tab of finalTabs) {
      const gId = tabToGroupIdMap.has(tab.id) ? tabToGroupIdMap.get(tab.id) : tab.groupId;
      const isGrouped = gId !== undefined && gId !== null && gId !== TAB_GROUP_NONE && gId >= 0;

      if (isGrouped) {
        if (!currentItem || currentItem.type !== 'group' || currentItem.groupId !== gId) {
          currentItem = { type: 'group', groupId: gId, tabIds: [tab.id] };
          items.push(currentItem);
        } else {
          currentItem.tabIds.push(tab.id);
        }
      } else {
        currentItem = { type: 'tab', tabId: tab.id, tabIds: [tab.id] };
        items.push(currentItem);
      }
    }

    let currentIndex = 0;
    for (const item of items) {
      try {
        if (item.type === 'group') {
          await chrome.tabGroups.move(item.groupId, { index: currentIndex });
          currentIndex += item.tabIds.length;
        } else {
          await chrome.tabs.move(item.tabId, { index: currentIndex });
          currentIndex += 1;
        }
      } catch (moveErr) {
        console.warn('Tab Sorter: アイテム移動エラー:', moveErr);
      }
    }

    // 6. 各グループ内の並び順が元通りの順序になっているか確認・担保
    for (const g of groupsToCreate) {
      const gId = tabToGroupIdMap.get(g.tabs[0].id);
      if (gId === undefined) continue;
      try {
        const currentGTabs = await chrome.tabs.query({ windowId: tabs[0].windowId, groupId: gId });
        if (currentGTabs && currentGTabs.length > 1) {
          const startIndex = Math.min(...currentGTabs.map(t => t.index));
          for (let i = 0; i < g.tabs.length; i++) {
            await chrome.tabs.move(g.tabs[i].id, { index: startIndex + i });
          }
        }
      } catch (innerErr) {
        console.warn('Tab Sorter: グループ内タブ並び調整エラー:', innerErr);
      }
    }

    const groupCount = groupsToCreate.length;
    showBadgeMessage(`${groupCount}GRP`, '#10B981', `同一ドメインで ${groupCount} 個のタブグループを作成完了`);

  } catch (error) {
    console.error('Tab Sorter グループ作成エラー:', error);
    await showErrorBadge();
  } finally {
    isSorting = false;
  }
}

// =============================================================================
// バッジフィードバック表示
// =============================================================================

let badgeResetTimer = null;

/**
 * ツールバーバッジのテキストと背景色を安全に設定します。
 *
 * @param {string} text
 * @param {string} [color]
 */
async function setActionBadgeSafe(text, color) {
  try {
    await chrome.action.setBadgeText({ text });
    if (color) {
      await chrome.action.setBadgeBackgroundColor({ color });
    }
  } catch {
    // ウィンドウクローズ時など、一時的なUIコンテキスト喪失を安全に無視
  }
}

/**
 * エラー時のバッジ表示を行います。
 */
async function showErrorBadge() {
  await setActionBadgeSafe('ERR', '#EF4444');
  scheduleBadgeReset();
}

/**
 * 一定時間後にバッジとツールチップを初期状態へ戻します。
 */
function scheduleBadgeReset() {
  if (badgeResetTimer !== null) {
    clearTimeout(badgeResetTimer);
  }
  badgeResetTimer = setTimeout(() => {
    badgeResetTimer = null;
    void setActionBadgeSafe('');
    Promise.resolve(
      chrome.action.setTitle({
        title: 'タブをソート（右クリックでメニュー・オプション）'
      })
    ).catch(() => {});
  }, 1500);
}

/**
 * ツールバーアイコンに一時的なバッジとツールチップを表示します。
 *
 * @param {string} badgeText
 * @param {string} badgeColor
 * @param {string} titleText
 */
function showBadgeMessage(badgeText, badgeColor, titleText) {
  void setActionBadgeSafe(badgeText, badgeColor);
  Promise.resolve(
    chrome.action.setTitle({ title: `Tab Sorter: ${titleText}` })
  ).catch(() => {});

  scheduleBadgeReset();
}

/**
 * ソート完了時にツールバーアイコンに視覚的フィードバックを表示します。
 *
 * @param {'title'|'url'} sortBy - ソート基準
 * @param {boolean} descending - 降順かどうか
 */
function showBadgeFeedback(sortBy, descending) {
  const isUrl = sortBy === 'url';
  const badgeText = isUrl ? (descending ? 'U-DN' : 'U-UP') : (descending ? 'DESC' : 'ASC');
  const badgeColor = descending ? '#F59E0B' : '#10B981';

  const typeName = isUrl ? 'URL' : 'タイトル';
  const orderName = descending ? '降順' : '昇順';

  showBadgeMessage(badgeText, badgeColor, `${typeName}【${orderName}】で整列完了`);
}

// =============================================================================
// イベントリスナーの登録
// =============================================================================

/**
 * 1. ツールバーアイコンの左クリック時:
 * ユーザーが保存したデフォルト設定（タイトル順 / URL順、昇順 / 降順）に従ってソートを実行します。
 */
chrome.action.onClicked.addListener(async () => {
  const settings = await getSettings();
  await sortTabsInCurrentWindow({
    sortBy: settings.defaultSortBy,
    descending: settings.defaultDescending
  });
});

/**
 * 2. キーボードショートカット（commands）受信時:
 * manifest.json に定義された各コマンドキーが押された際に即座に実行します。
 */
chrome.commands.onCommand.addListener(async (command) => {
  switch (command) {
    case 'sort_title_asc':
      await sortTabsInCurrentWindow({ sortBy: 'title', descending: false });
      break;
    case 'sort_title_desc':
      await sortTabsInCurrentWindow({ sortBy: 'title', descending: true });
      break;
    case 'sort_url_asc':
      await sortTabsInCurrentWindow({ sortBy: 'url', descending: false });
      break;
    case 'sort_url_desc':
      await sortTabsInCurrentWindow({ sortBy: 'url', descending: true });
      break;
    default:
      console.warn('Tab Sorter: 未知のコマンドを受信しました。');
      break;
  }
});

/**
 * 3. 右クリックコンテキストメニューの生成（ツールバーアイコン + Webページ右クリック対応）
 *
 * 【ツールバーアイコン (`contexts: ['action']`)】
 * Chromium 仕様 (ACTION_MENU_TOP_LEVEL_LIMIT) によりトップレベル項目は最大 6 個まで。
 * ここでは 1 クリックで素早く操作できるようトップレベル 6 項目をそのまま配置します。
 * （※設定画面はブラウザが右クリックメニューに「オプション」として自動生成）
 *
 * 【Webページ右クリック (`PAGE_MENU_CONTEXTS`)】
 * ページ上のあらゆる箇所（空白・フレーム・選択テキスト・リンク・入力欄・画像・動画・音声）での
 * 右クリック時に、単一の親サブメニュー「Tab Sorter for Chromium」配下へ全操作をまとめて表示します。
 * オプション設定 (`enablePageContextMenu`) で表示/非表示をリアルタイムに切り替え可能です。
 */
const PAGE_MENU_CONTEXTS = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio'];

let menuSetupPromise = null;
let menuSetupPending = false;

/**
 * chrome.contextMenus.create を安全に直列実行するための補助関数。
 * 親メニュー登録完了後に子メニューを作成するためコールバック完了を待機します。
 *
 * @param {chrome.contextMenus.CreateProperties} item
 * @returns {Promise<void>}
 */
function createContextMenuItem(item) {
  return new Promise((resolve) => {
    chrome.contextMenus.create(item, () => {
      if (chrome.runtime.lastError) {
        // 重複等の警告を安全に無視
        void chrome.runtime.lastError;
      }
      resolve();
    });
  });
}

function setupContextMenus() {
  if (menuSetupPromise) {
    menuSetupPending = true;
    return menuSetupPromise;
  }

  menuSetupPromise = (async () => {
    try {
      do {
        menuSetupPending = false;

        if (chrome.contextMenus && chrome.contextMenus.removeAll) {
          await chrome.contextMenus.removeAll();
        }

        const settings = await getSettings();

        // -------------------------------------------------------------------
        // (A) ツールバーアイコン右クリック用メニュー（最大6項目）
        // -------------------------------------------------------------------
        const actionMenuItems = [
          {
            id: 'sort_url_asc',
            title: 'URL昇順でソート (ドメイン・パス順)',
            contexts: ['action']
          },
          {
            id: 'sort_url_desc',
            title: 'URL降順でソート (ドメイン・パス順)',
            contexts: ['action']
          },
          {
            id: 'sort_title_asc',
            title: 'タイトル昇順でソート (A → Z, 1 → 9)',
            contexts: ['action']
          },
          {
            id: 'sort_title_desc',
            title: 'タイトル降順でソート (Z → A, 9 → 1)',
            contexts: ['action']
          },
          {
            id: 'sep_group',
            type: 'separator',
            contexts: ['action']
          },
          {
            id: 'group_by_domain',
            title: '同一ドメインでタブグループを作成',
            contexts: ['action']
          }
        ];

        for (const item of actionMenuItems) {
          await createContextMenuItem(item);
        }

        // -------------------------------------------------------------------
        // (B) Webページ右クリック用コンテキストメニュー（親サブメニュー配下に集約）
        // -------------------------------------------------------------------
        if (settings.enablePageContextMenu) {
          await createContextMenuItem({
            id: 'page_root',
            title: 'Tab Sorter for Chromium',
            contexts: PAGE_MENU_CONTEXTS
          });

          const pageMenuItems = [
            {
              id: 'page_sort_url_asc',
              parentId: 'page_root',
              title: 'URL昇順でソート (ドメイン・パス順)',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_sort_url_desc',
              parentId: 'page_root',
              title: 'URL降順でソート (ドメイン・パス順)',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_sort_title_asc',
              parentId: 'page_root',
              title: 'タイトル昇順でソート (A → Z, 1 → 9)',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_sort_title_desc',
              parentId: 'page_root',
              title: 'タイトル降順でソート (Z → A, 9 → 1)',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_sep_group',
              parentId: 'page_root',
              type: 'separator',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_group_by_domain',
              parentId: 'page_root',
              title: '同一ドメインでタブグループを作成',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_sep_options',
              parentId: 'page_root',
              type: 'separator',
              contexts: PAGE_MENU_CONTEXTS
            },
            {
              id: 'page_open_options',
              parentId: 'page_root',
              title: 'オプション設定を開く...',
              contexts: PAGE_MENU_CONTEXTS
            }
          ];

          for (const item of pageMenuItems) {
            await createContextMenuItem(item);
          }
        }
      } while (menuSetupPending);
    } catch (error) {
      console.warn('Tab Sorter: コンテキストメニューのセットアップ中にエラー:', error);
    } finally {
      menuSetupPromise = null;
    }
  })();

  return menuSetupPromise;
}

chrome.runtime.onInstalled.addListener(() => {
  void setupContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  void setupContextMenus();
});

// オプション画面でページ右クリックメニュー表示設定が変更されたら即座にメニューを再構築
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' && Object.prototype.hasOwnProperty.call(changes, 'enablePageContextMenu')) {
      void setupContextMenus();
    }
  });
}

/**
 * 4. コンテキストメニュー選択時のイベントハンドラ
 */
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const windowId = tab && typeof tab.windowId === 'number' ? tab.windowId : undefined;

  switch (info.menuItemId) {
    case 'sort_title_asc':
    case 'page_sort_title_asc':
      await sortTabsInCurrentWindow({ sortBy: 'title', descending: false, windowId });
      break;
    case 'sort_title_desc':
    case 'page_sort_title_desc':
      await sortTabsInCurrentWindow({ sortBy: 'title', descending: true, windowId });
      break;
    case 'sort_url_asc':
    case 'page_sort_url_asc':
      await sortTabsInCurrentWindow({ sortBy: 'url', descending: false, windowId });
      break;
    case 'sort_url_desc':
    case 'page_sort_url_desc':
      await sortTabsInCurrentWindow({ sortBy: 'url', descending: true, windowId });
      break;
    case 'group_by_domain':
    case 'page_group_by_domain':
      await groupTabsByDomainInCurrentWindow({ windowId });
      break;
    case 'page_open_options':
      if (chrome.runtime.openOptionsPage) {
        chrome.runtime.openOptionsPage();
      } else {
        await chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
      }
      break;
    default:
      break;
  }
});
