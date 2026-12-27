/**
 * Collection Breadcrumb for Zotero
 * ============================================================================
 *
 * 在左侧收藏夹栏（collections pane）顶部插入一条面包屑，显示当前选中分类的
 * 完整层级路径：
 *
 *     我的文库 › 超导理论 › NbC12 › 能带结构
 *
 * - 每一段可点击，点击即跳到该层级（中间层可直接跳回父分类）。
 * - 鼠标悬停在收藏夹树的任意分类行上，会以 tooltip 显示该分类的完整路径。
 *
 * 设计要点
 * ---------------------------------------------------------------------------
 * 只使用 Zotero 7~10 公开且稳定的 API：
 *   ZoteroPane.collectionsView.getSelectedCollections()  取当前选中的分类
 *   ZoteroPane.collectionsView.onSelect                  选中变化事件
 *   ZoteroPane.collectionsView.selectCollection(id)      跳转到某个分类
 *   ZoteroPane.collectionsView.selectLibrary(id)         跳转到某个文库
 *   Zotero.Collections.get(id)                           同步取分类对象
 *   Zotero.Libraries.get(libraryID)                      同步取文库对象
 *   收藏夹树行 DOM id 形如 `<treeId>-row-<index>`，可反推行号 → view.getRow(index)
 *
 * 不修改 Zotero 自身的任何文件/数据，只往 DOM 里插一个 div。
 */

var ZCB = {
	// (libraryView || win) -> { win, libraryView, suffix, bar, view, refresh, tree, onMouseOver, notifierID, ... }
	_states: new Map(),
	_breadcrumbStates: new WeakMap(),
	// (libraryView || win) -> { win, timerID }（collectionsView 未就绪时的重试定时器）
	_retryTimers: new Map(),
	_instanceSeq: 0,
	_stopped: false,
};

ZCB.getMainWindows = function () {
	try {
		if (typeof Zotero.getMainWindows === 'function') {
			const wins = Zotero.getMainWindows();
			if (Array.isArray(wins) && wins.length) {
				return wins;
			}
		}
	}
	catch (e) {
		// ignore
	}
	try {
		const win = Zotero.getMainWindow?.();
		return win ? [win] : [];
	}
	catch (e) {
		return [];
	}
};

ZCB.usesLibraryViews = function (win) {
	return Array.isArray(win?.ZoteroPane?.libraryViews);
};

ZCB.viewContext = function (win, libraryView) {
	return libraryView || win?.ZoteroPane || null;
};

ZCB.getViewElement = function (win, libraryView, id) {
	if (libraryView && typeof libraryView.getElement === 'function') {
		return libraryView.getElement(id);
	}
	return win?.document?.getElementById?.(id) || null;
};

ZCB.resolveSuffix = function (win, libraryView) {
	if (libraryView && typeof libraryView._idSuffix === 'string' && libraryView._idSuffix) {
		return libraryView._idSuffix;
	}
	if (libraryView && win?.document?.getElementById?.('zcb-breadcrumb')) {
		return '-' + (++ZCB._instanceSeq);
	}
	return '';
};

ZCB.clearRetryTimer = function (key) {
	const entry = ZCB._retryTimers.get(key);
	if (!entry) return;
	try {
		entry.win?.clearTimeout?.(entry.timerID);
	}
	catch (e) {
		// ignore
	}
	ZCB._retryTimers.delete(key);
};

function install(data, reason) {}

function uninstall(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
	ZCB._stopped = false;
	await Zotero.initializationPromise;
	if (ZCB._stopped) {
		return;
	}
	ZCB.loadSettings();
	await ZCB.registerSettingsPane(id, rootURI || resourceURI?.spec);
	if (ZCB._stopped) return;
	// 注意：Zotero 启动时往往先开主窗口再启动插件，
	// 这里主动扫描所有已打开窗口（以及 Zotero 11 的全部 libraryView）。
	await ZCB.tryInit();
}

/**
 * 等待主窗口和收藏夹树就绪，然后注入路径条与历史导航。
 * 兼容 Zotero 7~10（单 ZoteroPane）与 Zotero 11（多窗口 + 多 libraryView）。
 */
ZCB.tryInit = async function (attempt = 0) {
	if (ZCB._stopped) {
		return false;
	}
	const wins = ZCB.getMainWindows();
	let ready = false;
	for (const win of wins) {
		if (ZCB.usesLibraryViews(win)) {
			const views = win.ZoteroPane.libraryViews;
			for (const lv of views) {
				if (lv && lv.collectionsView) {
					ZCB.init(win, lv);
					ready = true;
				}
			}
			// Zotero 11 允许主窗口当前只有阅读器标签页、暂时没有 libraryView；
			// 后续新开文库标签页时将由 onLibraryViewLoad 接管。
			if (!ready && views.length === 0 && win.ZoteroPane) {
				ready = true;
			}
		}
		else if (win && win.ZoteroPane && win.ZoteroPane.collectionsView) {
			Zotero.debug('[Collection Breadcrumb] main window ready, injecting');
			ZCB.init(win);
			ready = true;
		}
	}
	if (ready) {
		return true;
	}
	if (attempt >= 60) {
		// 最多等 30 秒
		Zotero.warn('[Collection Breadcrumb] main window never became ready');
		ZCB.selfTest(wins[0] || null, null, null);
		return false;
	}
	await Zotero.Promise.delay(500);
	if (ZCB._stopped) {
		return false;
	}
	return ZCB.tryInit(attempt + 1);
};

/**
 * Zotero 11+ 文库标签页加载钩子（每个窗口可包含多个独立 libraryView）。
 */
async function onLibraryViewLoad({ window, libraryView }, reason) {
	try {
		const win = window || libraryView?.ownerDocument?.defaultView;
		if (win && libraryView) {
			ZCB.init(win, libraryView);
		}
	}
	catch (e) {
		Zotero.logError(e);
	}
}

async function onLibraryViewUnload({ window, libraryView }, reason) {
	try {
		const win = window || libraryView?.ownerDocument?.defaultView;
		ZCB.destroy(win, libraryView);
	}
	catch (e) {
		Zotero.logError(e);
	}
}

/**
 * Zotero 会在主窗口加载完成时调用这个钩子（bootstrap 作用域的全局函数）。
 * Zotero 11 中 onMainWindowLoad 早于 libraryView 创建，因此只挂载已就绪的 libraryView，
 * 其余交由 onLibraryViewLoad 挂载；Zotero 7~10 走原有单窗口挂载。
 */
async function onMainWindowLoad({ window }, reason) {
	try {
		if (ZCB.usesLibraryViews(window)) {
			for (const lv of window.ZoteroPane.libraryViews) {
				if (lv) ZCB.init(window, lv);
			}
			return;
		}
		ZCB.init(window);
	}
	catch (e) {
		Zotero.logError(e);
	}
}

async function onMainWindowUnload({ window }, reason) {
	ZCB.destroy(window);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
	ZCB._stopped = true;
	ZCB.unregisterSettingsPane();
	for (const key of Array.from(ZCB._retryTimers.keys())) {
		ZCB.clearRetryTimer(key);
	}
	for (const [key, state] of Array.from(ZCB._states.entries())) {
		ZCB.destroy(state.win, state.libraryView || (key === state.win ? null : key));
	}
	// 兜底：即使状态表里没有记录（注入中途失败过），也把所有主窗口的残留元素清干净
	for (const win of ZCB.getMainWindows()) {
		try {
			const doc = win?.document;
			if (!doc) continue;
			for (const bar of Array.from(doc.querySelectorAll?.('.zcb-breadcrumb, #zcb-breadcrumb') || [])) {
				ZCB.destroyBreadcrumb(win, bar);
			}
			for (const el of Array.from(doc.querySelectorAll?.('.zcb-breadcrumb-popups, #zcb-breadcrumb-popups, .zcb-history-nav, #zcb-history-nav, #zcb-nav-spacer, #zcb-style') || [])) {
				el.remove();
			}
			// 极简 mock 兜底（无 querySelectorAll 时）
			if (!doc.querySelectorAll) {
				ZCB.destroyBreadcrumb(win, doc.getElementById('zcb-breadcrumb'));
				doc.getElementById('zcb-breadcrumb-popups')?.remove();
				doc.getElementById('zcb-history-nav')?.remove();
				doc.getElementById('zcb-nav-spacer')?.remove();
				doc.getElementById('zcb-style')?.remove();
			}
		}
		catch (e) {
			// ignore
		}
	}
}

// 设置仅保存在当前设备，不写入 Zotero 文库。缺省采取悬停展开模式。
ZCB.DEFAULT_SETTINGS = Object.freeze({ mode: 'hover', delay: 150 });
ZCB.PREF_MODE = 'collection-breadcrumb.displayMode';
ZCB.PREF_DELAY = 'collection-breadcrumb.hoverDelay';
ZCB._settings = { ...ZCB.DEFAULT_SETTINGS };

ZCB.normalizeSettings = function (settings) {
	return {
		mode: settings?.mode === 'menu' ? 'menu' : 'hover',
		delay: [0, 150, 300, 500].includes(settings?.delay) ? settings.delay : 150,
	};
};

ZCB.getSettings = function () {
	return { ...ZCB._settings };
};

ZCB.loadSettings = function () {
	let mode, delay;
	try { mode = Zotero.Prefs.get(ZCB.PREF_MODE); } catch (e) {}
	try { delay = Zotero.Prefs.get(ZCB.PREF_DELAY); } catch (e) {}
	ZCB._settings = ZCB.normalizeSettings({ mode, delay });
	ZCB.refreshSettingsLayouts();
};

ZCB.setSettings = function (patch) {
	const previous = ZCB._settings;
	const next = ZCB.normalizeSettings({ ...previous, ...patch });
	if (next.mode === previous.mode && next.delay === previous.delay) return ZCB.getSettings();
	// 仅更改发生变化的首选项；先持久化，再刷新 UI。
	if (next.mode !== previous.mode) Zotero.Prefs.set(ZCB.PREF_MODE, next.mode);
	if (next.delay !== previous.delay) Zotero.Prefs.set(ZCB.PREF_DELAY, next.delay);
	ZCB._settings = next;
	ZCB.refreshSettingsLayouts();
	return ZCB.getSettings();
};

ZCB.refreshSettingsLayouts = function () {
	for (const [key, state] of ZCB._states) {
		const layout = ZCB._breadcrumbStates.get(state.bar);
		const win = state.win || layout?.win || key;
		if (layout && win) ZCB.layoutBreadcrumb(win, state.bar, layout);
	}
};

ZCB.registerSettingsPane = async function (id, rootURI) {
	if (!Zotero.PreferencePanes?.register || !rootURI) return;
	const api = { getSettings: ZCB.getSettings, setSettings: ZCB.setSettings };
	ZCB._settingsAPI = api;
	Zotero.CollectionNav = api;
	try {
		const paneID = await Zotero.PreferencePanes.register({
			pluginID: id,
			src: rootURI + 'content/preferences.xhtml',
			scripts: [rootURI + 'content/preferences.js'],
			stylesheets: [rootURI + 'content/preferences.css'],
			label: 'Collection Nav',
			image: rootURI + 'icon.svg',
		});
		if (ZCB._stopped) {
			Zotero.PreferencePanes.unregister?.(paneID);
		}
		else {
			ZCB._settingsPaneID = paneID;
		}
	}
	catch (e) {
		Zotero.logError(e);
	}
};

ZCB.unregisterSettingsPane = function () {
	try {
		if (ZCB._settingsPaneID) Zotero.PreferencePanes?.unregister?.(ZCB._settingsPaneID);
	}
	catch (e) {
		Zotero.logError(e);
	}
	ZCB._settingsPaneID = null;
	if (Zotero.CollectionNav === ZCB._settingsAPI) delete Zotero.CollectionNav;
	ZCB._settingsAPI = null;
};

// ============================================================================
// 样式
// ============================================================================

ZCB.STYLE = `
.zcb-history-nav {
	flex: 0 0 auto;
	display: inline-flex;
	align-items: center;
	gap: 2px;
	margin: 0;
}
.zcb-history-nav .zcb-nav-sep {
	width: 1px;
	height: 16px;
	margin: 0 4px;
	background-color: var(--color-border, rgba(0, 0, 0, .14));
	flex: 0 0 auto;
}
.zcb-history-nav .zcb-nav-btn {
	appearance: none;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 28px;
	height: 28px;
	padding: 0;
	margin: 0;
	border: none;
	border-radius: 4px;
	background: transparent;
	color: var(--fill-secondary, rgba(0, 0, 0, .58));
	cursor: pointer;
	box-sizing: border-box;
	transition: background-color .1s ease, opacity .1s ease;
}
.zcb-history-nav .zcb-nav-btn:hover:not(:disabled) {
	background-color: var(--fill-quinary, rgba(0, 0, 0, .06));
}
.zcb-history-nav .zcb-nav-btn:active:not(:disabled) {
	background-color: var(--fill-quarternary, rgba(0, 0, 0, .12));
}
.zcb-history-nav .zcb-nav-btn:disabled {
	opacity: .32;
	cursor: default;
}
.zcb-history-nav .zcb-nav-btn svg {
	width: 18px;
	height: 18px;
	display: block;
	pointer-events: none;
}
.zcb-history-nav .zcb-nav-btn[data-dir="back"] svg {
	transform: rotate(90deg);
}
.zcb-history-nav .zcb-nav-btn[data-dir="forward"] svg {
	transform: rotate(-90deg);
}
.zcb-breadcrumb,
#zcb-breadcrumb {
	flex: 0 0 auto;
	display: flex;
	flex-wrap: nowrap;
	align-self: stretch;
	align-items: center;
	width: 100%;
	min-width: 0;
	max-width: 100%;
	height: 30px;
	min-height: 30px;
	max-height: 30px;
	padding: 0 8px;
	margin: 0;
	border-bottom: 1px solid var(--color-border, rgba(128, 128, 128, .2));
	font-size: 12px;
	font-weight: 400;
	line-height: 20px;
	color: var(--fill-secondary, #555);
	box-sizing: border-box;
	overflow: hidden;
	white-space: nowrap;
}
.zcb-breadcrumb .zcb-sep {
	flex: 0 0 13px;
	width: 13px;
	text-align: center;
	opacity: .55;
	user-select: none;
}
.zcb-breadcrumb .zcb-crumb {
	flex: 0 0 auto;
	min-width: 0;
	white-space: nowrap;
	border-radius: 3px;
}
.zcb-breadcrumb a.zcb-crumb {
	color: var(--accent-blue, #376fa8);
	cursor: pointer;
	text-decoration: none;
}
.zcb-breadcrumb a.zcb-crumb:hover {
	background-color: var(--fill-quinary, rgba(128, 128, 128, .12));
}
.zcb-breadcrumb .zcb-lib,
.zcb-breadcrumb .zcb-current {
	font-weight: 600;
}
.zcb-breadcrumb .zcb-current {
	color: var(--fill-primary, #000);
}
.zcb-breadcrumb .zcb-overflow {
	appearance: none;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex: 0 0 24px;
	width: 24px;
	height: 22px;
	margin: 0 3px 0 0;
	padding: 0;
	border: none;
	border-radius: 4px;
	box-sizing: border-box;
	background: var(--fill-quinary, rgba(128, 128, 128, .12));
	color: var(--fill-secondary, #555);
	font: inherit;
	font-size: 16px;
	font-weight: 600;
	cursor: pointer;
}
.zcb-breadcrumb .zcb-overflow:hover,
.zcb-breadcrumb .zcb-overflow[aria-expanded="true"] {
	background: var(--fill-quarternary, rgba(128, 128, 128, .24));
}
.zcb-breadcrumb .zcb-expand {
	appearance: none;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex: 0 0 15px;
	width: 15px;
	height: 22px;
	margin: 0 0 0 auto;
	padding: 0;
	border: 0;
	border-radius: 3px;
	background: transparent;
	color: var(--fill-secondary, #555);
	cursor: pointer;
	font: inherit;
}
.zcb-breadcrumb .zcb-expand:hover {
	background: var(--fill-quinary, rgba(128, 128, 128, .12));
}
.zcb-breadcrumb a:focus-visible,
.zcb-breadcrumb button:focus-visible,
.zcb-breadcrumb:focus-visible {
	outline: 1px solid var(--accent-blue, #376fa8);
	outline-offset: -1px;
}
.zcb-breadcrumb-hover-panel {
	box-sizing: border-box;
	padding: 0;
	margin: 0;
	--panel-padding: 0px;
	--panel-border-radius: 0px 0px 5px 5px;
	--panel-border-color: var(--color-border, rgba(128, 128, 128, .35));
}
.zcb-breadcrumb-hover-panel::part(content) {
	padding: 0;
}
.zcb-breadcrumb-hover-panel .zcb-hover-path {
	display: block;
	box-sizing: border-box;
	width: 100%;
	min-width: 0;
	min-height: 30px;
	padding: 4px 7px;
	overflow: auto;
	overflow-wrap: anywhere;
	white-space: normal;
	font-size: 12px;
	font-weight: 400;
	line-height: 22px;
	color: var(--fill-primary, CanvasText);
	background: var(--material-background, Canvas);
}
.zcb-breadcrumb-hover-panel .zcb-crumb {
	white-space: normal;
	overflow-wrap: anywhere;
	border-radius: 3px;
}
.zcb-breadcrumb-hover-panel a.zcb-crumb {
	color: var(--accent-blue, #376fa8);
	cursor: pointer;
	text-decoration: none;
}
.zcb-breadcrumb-hover-panel a.zcb-crumb:hover {
	background: var(--fill-quinary, rgba(128, 128, 128, .12));
}
.zcb-breadcrumb-hover-panel .zcb-sep {
	opacity: .55;
	user-select: none;
}
.zcb-breadcrumb-hover-panel .zcb-current,
.zcb-breadcrumb-hover-panel .zcb-lib {
	font-weight: 600;
}
`;

// ============================================================================
// 生命周期
// ============================================================================

ZCB.init = function (win, libraryView = null) {
	const key = libraryView || win;
	if (!win || !key || ZCB._stopped || ZCB._states.has(key)) {
		return;
	}
	try {
		ZCB.inject(win, libraryView);
	}
	catch (e) {
		Zotero.logError(e);
		// 注入到一半失败就把可能已经插进去的残留撤掉，保证界面干净
		try {
			const suffix = libraryView?._idSuffix || '';
			const doc = win?.document;
			ZCB.destroyBreadcrumb(win, doc?.getElementById('zcb-breadcrumb' + suffix));
			doc?.getElementById('zcb-breadcrumb-popups' + suffix)?.remove();
			doc?.getElementById('zcb-history-nav' + suffix)?.remove();
			if (!ZCB.hasActiveStateInWindow(win)) {
				doc?.getElementById('zcb-nav-spacer')?.remove();
				doc?.getElementById('zcb-style')?.remove();
			}
		}
		catch (_) {
			// ignore
		}
	}
};

ZCB.hasActiveStateInWindow = function (win) {
	for (const state of ZCB._states.values()) {
		if (state.win === win) return true;
	}
	return false;
};

ZCB.inject = function (win, libraryView = null) {
	const key = libraryView || win;
	const doc = win.document;
	const ctx = ZCB.viewContext(win, libraryView);
	const pane = ZCB.getViewElement(win, libraryView, 'zotero-collections-pane');
	if (!pane) {
		return;
	}
	// collectionsView 可能还没建好，稍后重试
	const view = ctx?.collectionsView;
	if (!view) {
		if (!ZCB._stopped && !ZCB._retryTimers.has(key)) {
			const timerID = win.setTimeout(() => {
				ZCB._retryTimers.delete(key);
				ZCB.init(win, libraryView);
			}, 300);
			ZCB._retryTimers.set(key, { win, timerID });
		}
		return;
	}

	// 样式每个窗口只注入一次
	if (!doc.getElementById('zcb-style')) {
		const style = doc.createElement('style');
		style.id = 'zcb-style';
		style.textContent = ZCB.STYLE;
		(doc.head || doc.documentElement).appendChild(style);
	}

	const suffix = ZCB.resolveSuffix(win, libraryView);

	// 仅清理当前视图上的残留节点，避免影响同窗口内其他文库标签页
	ZCB.destroyBreadcrumb(win, doc.getElementById('zcb-breadcrumb' + suffix));
	doc.getElementById('zcb-breadcrumb-popups' + suffix)?.remove();
	doc.getElementById('zcb-history-nav' + suffix)?.remove();
	if (!suffix) {
		doc.getElementById('zcb-nav-spacer')?.remove();
	}

	// 历史导航按钮组：紧挨左侧收藏夹工具栏「新建分类」右侧（竖线分区）
	const navUI = ZCB.createHistoryNav(win, suffix);
	const collectionsToolbar = ZCB.getViewElement(win, libraryView, 'zotero-collections-toolbar');
	if (collectionsToolbar && navUI) {
		const nativeSpacer = collectionsToolbar.querySelector('spacer');
		if (nativeSpacer) {
			collectionsToolbar.insertBefore(navUI.container, nativeSpacer);
		}
		else {
			collectionsToolbar.appendChild(navUI.container);
		}
	}

	// 路径条容器：插在收藏夹树工具栏正下方、树容器正上方。
	// 锚点做了多级兜底：万一将来 Zotero 改了元素 id，还能退回到直接插进 pane 顶部，
	// 而不是整个功能静默失效。
	const bar = doc.createElement('div');
	bar.id = 'zcb-breadcrumb' + suffix;
	bar.className = 'zcb-breadcrumb';
	const toolbar = ZCB.getViewElement(win, libraryView, 'zotero-toolbar-collection-tree');
	if (toolbar && toolbar.parentNode) {
		toolbar.parentNode.insertBefore(bar, toolbar.nextSibling);
	}
	else {
		const treeContainer = ZCB.getViewElement(win, libraryView, 'zotero-collections-tree-container');
		if (treeContainer && treeContainer.parentNode) {
			treeContainer.parentNode.insertBefore(bar, treeContainer);
		}
		else {
			pane.insertBefore(bar, pane.firstChild);
		}
	}

	const history = ZCB.createHistory({
		maxEntries: ZCB.HISTORY_MAX,
		onChange: () => ZCB.updateHistoryButtons(win, state),
	});

	const state = {
		win,
		libraryView,
		suffix,
		bar,
		view,
		itemsView: null,
		itemsRetryTimer: null,
		itemDebounceTimer: null,
		refresh: null,
		onItemSelect: null,
		tree: null,
		onMouseOver: null,
		notifierID: null,
		navUI,
		history,
		navigating: false,
		navToken: 0,
		releaseTimer: null,
		lastBtnState: null,
	};

	const cancelItemDebounce = () => {
		if (state.itemDebounceTimer != null) {
			win.clearTimeout(state.itemDebounceTimer);
			state.itemDebounceTimer = null;
		}
	};

	const flushItemSelection = () => {
		cancelItemDebounce();
		if (state.navigating) {
			return;
		}
		// 同分类条目变化跳过分类路径重算；全选或超大批量多选时直接跳过不生效
		const snap = ZCB.captureSnapshot(win, { includeLabel: false, libraryView });
		if (!snap || snap.skippedSelection) {
			return;
		}
		history.recordItemChange(snap);
	};
	state.flushItemSelection = flushItemSelection;
	state.cancelItemDebounce = cancelItemDebounce;

	const onCollectionSelect = () => {
		ZCB.render(win, bar, libraryView);
		if (state.navigating) {
			return;
		}
		// 切到新视图时丢弃尚未满防抖期的过渡条目定时器
		cancelItemDebounce();
		const snap = ZCB.captureSnapshot(win, { includeLabel: true, libraryView });
		if (snap) {
			history.recordViewChange(snap);
		}
	};

	// 热路径极致降载：长按方向键快速翻列表时只做 clearTimeout + setTimeout，
	// 零 Zotero API 调用、零数组分配、零 DOM 写入；停手后再统一采样一次。
	const onItemSelect = () => {
		if (state.navigating) {
			return;
		}
		if (state.itemDebounceTimer != null) {
			win.clearTimeout(state.itemDebounceTimer);
		}
		state.itemDebounceTimer = win.setTimeout(flushItemSelection, ZCB.HISTORY_DEBOUNCE_MS);
	};

	state.refresh = onCollectionSelect;
	state.onItemSelect = onItemSelect;

	view.onSelect.addListener(onCollectionSelect);

	// 绑定 itemsView.onSelect（若启动早期 itemsView 尚未就绪则短延迟重试）
	const attachItemsView = (attempt = 0) => {
		if (ZCB._stopped || !ZCB._states.has(key)) {
			return;
		}
		const iv = ZCB.viewContext(win, libraryView)?.itemsView;
		if (iv && iv.onSelect?.addListener) {
			state.itemsView = iv;
			iv.onSelect.addListener(onItemSelect);
			// 若首次初始化时 itemsView 刚就绪且已有选中条目，补齐初始快照的 itemIDs
			if (!state.navigating) {
				const snap = ZCB.captureSnapshot(win, { includeLabel: false, libraryView });
				if (snap && !snap.skippedSelection && snap.itemIDs.length) {
					history.recordItemChange(snap);
				}
			}
			return;
		}
		if (attempt < 40) {
			state.itemsRetryTimer = win.setTimeout(() => {
				state.itemsRetryTimer = null;
				attachItemsView(attempt + 1);
			}, 250);
		}
	};

	if (navUI) {
		navUI.backBtn.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			ZCB.navigateHistory(win, state, -1);
		});
		navUI.forwardBtn.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			ZCB.navigateHistory(win, state, 1);
		});
		navUI.locateBtn?.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			ZCB.locateCurrentCollection(win, state);
		});
	}

	// 分类重命名 / 移动 / 删除时刷新路径条与按钮提示
	let notifierID = null;
	if (Zotero.Notifier?.registerObserver) {
		notifierID = Zotero.Notifier.registerObserver({
			notify(event, type) {
				if (type === 'collection' && (event === 'modify' || event === 'move' || event === 'delete' || event === 'trash')) {
					ZCB.render(win, bar, libraryView);
					ZCB.updateHistoryButtons(win, state);
				}
			},
		}, ['collection'], 'zotero-collection-nav');
	}
	state.notifierID = notifierID;

	// 悬停 tooltip：显示任意分类行的完整路径
	const tree = ZCB.getViewElement(win, libraryView, 'zotero-collections-tree');
	const onMouseOver = (event) => {
		const row = event.target?.closest?.('.row');
		if (!row || !row.id) {
			return;
		}
		// 行 id 形如 "zotero-collections-tree-row-42"（或带后缀）
		const match = /-row-(\d+)$/.exec(row.id);
		if (!match) {
			return;
		}
		let treeRow;
		try {
			treeRow = view.getRow(Number(match[1]));
		}
		catch (e) {
			return;
		}
		if (!treeRow || !treeRow.isCollection || !treeRow.isCollection()) {
			return;
		}
		const label = row.querySelector('span.cell-text');
		if (label) {
			label.title = ZCB.pathString(treeRow.ref);
		}
	};
	tree?.addEventListener('mouseover', onMouseOver);
	state.tree = tree;
	state.onMouseOver = onMouseOver;

	// 预初始化路径条布局状态，记录当前视图 ID 后缀避免多标签页 popup ID 冲突
	ZCB.breadcrumbState(win, bar, suffix);
	ZCB._states.set(key, state);

	// 首次渲染并记录初始视图快照
	ZCB.render(win, bar, libraryView);
	const initialSnap = ZCB.captureSnapshot(win, { libraryView });
	if (initialSnap) {
		history.recordViewChange(initialSnap);
	}
	ZCB.updateHistoryButtons(win, state);
	attachItemsView();

	Zotero.debug('[Collection Breadcrumb] injected, bar text = "' + bar.textContent + '"');

	// 可选自检：把启动诊断写到日志文件（默认关闭）
	ZCB.selfTest(win, bar, view, libraryView);
};

/**
 * 清理单个视图（或整个窗口的全部视图）：摘掉路径条、历史按钮、注销监听；
 * 仅当该窗口已无其他活跃视图时移除共享样式。
 */
ZCB.destroy = function (win, libraryView = null) {
	if (libraryView) {
		ZCB.clearRetryTimer(libraryView);
		ZCB._destroyState(libraryView);
		return;
	}
	// 按窗口清理（onMainWindowUnload 或旧版单视图调用）
	for (const [key, entry] of Array.from(ZCB._retryTimers.entries())) {
		if (key === win || entry.win === win) {
			ZCB.clearRetryTimer(key);
		}
	}
	const keys = [];
	if (ZCB._states.has(win)) {
		keys.push(win);
	}
	for (const [key, state] of ZCB._states.entries()) {
		if (key !== win && state.win === win) {
			keys.push(key);
		}
	}
	for (const key of keys) {
		ZCB._destroyState(key);
	}
};

ZCB._destroyState = function (key) {
	const state = ZCB._states.get(key);
	if (!state) {
		return;
	}
	const win = state.win || key;
	try {
		ZCB.destroyBreadcrumb(win, state.bar);
	}
	catch (e) {
		// ignore
	}
	try {
		state.cancelItemDebounce?.();
		state.history?.dispose?.();
		if (state.itemsRetryTimer != null) {
			win?.clearTimeout?.(state.itemsRetryTimer);
			state.itemsRetryTimer = null;
		}
		if (state.releaseTimer != null) {
			win?.clearTimeout?.(state.releaseTimer);
			state.releaseTimer = null;
		}
		state.view?.onSelect?.removeListener(state.refresh);
		state.itemsView?.onSelect?.removeListener(state.onItemSelect);
		state.tree?.removeEventListener('mouseover', state.onMouseOver);
		if (state.notifierID && Zotero.Notifier?.unregisterObserver) {
			Zotero.Notifier.unregisterObserver(state.notifierID);
		}
		state.navUI?.container?.remove();
	}
	catch (e) {
		// ignore
	}
	ZCB._states.delete(key);
	try {
		// 仅当该窗口下再无活跃视图时移除共享样式，避免关掉第 2 个标签页把第 1 个的样式删掉
		if (!ZCB.hasActiveStateInWindow(win)) {
			win?.document?.getElementById('zcb-style')?.remove();
		}
	}
	catch (e) {
		// ignore
	}
};

// ============================================================================
// 路径计算
// ============================================================================

/**
 * 从分类对象向上回溯，得到 [最上层, ..., 自身] 的数组。
 * 每一项是 Zotero.Collection 对象。
 */
ZCB.ancestorChain = function (collection) {
	const chain = [];
	const seen = new Set();
	let current = collection;
	// parentID 在顶层分类上为 false；用 while 而不是递归，避免深树爆栈，并防环路死循环
	while (current && !seen.has(current.id)) {
		seen.add(current.id);
		chain.unshift(current);
		current = current.parentID ? Zotero.Collections.get(current.parentID) : null;
	}
	return chain;
};

/**
 * 生成 "我的文库 / 父分类 / 当前分类" 这样的完整路径字符串。
 */
ZCB.pathString = function (collection) {
	if (!collection) {
		return '';
	}
	const parts = ZCB.ancestorChain(collection).map(c => c.name);
	const library = ZCB.libraryOf(collection);
	if (library) {
		parts.unshift(library.name);
	}
	return parts.join(' › ');
};

ZCB.libraryOf = function (collection) {
	try {
		return collection?.libraryID ? Zotero.Libraries.get(collection.libraryID) : null;
	}
	catch (e) {
		return null;
	}
};

/**
 * 面包屑里是否显示文库名。
 *
 * 「我的文库」是个人库，所有分类都在它下面，显示出来只是冗余前缀，所以不显示。
 * 群组库的名字则是有用信息（能看出这份分类属于哪个共享库），保留。
 *
 * 注意：tooltip 用的是 pathString()，仍然给出完整路径，不受这里影响。
 */
ZCB.shouldShowLibrary = function (library) {
	if (!library) {
		return false;
	}
	try {
		// isGroup 是 Zotero.Library 原型上的 getter（library.js:159），返回 libraryType == 'group'
		return library.isGroup === true;
	}
	catch (e) {
		return false;
	}
	// 注意：isGroup 若为 undefined（未来 API 变化），不会误显示个人库，
	// 因为只有严格 true 才显示。
};

// ============================================================================
// 渲染
// ============================================================================

// 路径布局与 Zotero 数据/DOM 分离，便于离线测试。宽度与上方 CSS 一致。
ZCB.BREADCRUMB_METRICS = { padding: 16, separator: 13, arrow: 15, overflow: 27 };

ZCB.graphemes = function (text) {
	if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
		return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), x => x.segment);
	}
	return Array.from(text);
};

// 只省略名称的前部：尽量多保留末尾字符，不截断 Unicode 字素。
ZCB.suffixLabel = function (name, limit, measure) {
	if (measure(name) <= limit) return name;
	if (measure('…') > limit) return '';
	const chars = ZCB.graphemes(name);
	let lo = 0, hi = chars.length;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (measure('…' + chars.slice(-mid).join('')) <= limit) lo = mid;
		else hi = mid - 1;
	}
	return lo ? '…' + chars.slice(-lo).join('') : '…';
};

/**
 * 从最外层起连续保留完整名称，不为末尾或近端父级预留空间。
 * 第一项放不下的名称允许显示尽可能长的后缀，其后层级收起。
 * 菜单模式保留左侧溢出按钮；悬停模式的右侧展开指示器不得牺牲完整层级。
 */
ZCB.fitBreadcrumb = function (segments, width, measure, mode = 'hover') {
	const m = ZCB.BREADCRUMB_METRICS;
	const fullWidths = segments.map(s => measure(s.name, s));
	const total = fullWidths.reduce((sum, n) => sum + n, 0) + Math.max(0, segments.length - 1) * m.separator;
	if (!segments.length || total <= width) {
		return { visible: segments.map((s, i) => ({ i, text: s.name })), hidden: [], trigger: null };
	}
	function fit(limit) {
		const visible = [];
		let fullCount = 0;
		for (let i = 0; i < segments.length; i++) {
			const room = limit - (i ? m.separator : 0);
			if (fullWidths[i] <= room) {
				visible.push({ i, text: segments[i].name });
				fullCount++;
				limit = room - fullWidths[i];
				continue;
			}
			const part = ZCB.suffixLabel(segments[i].name, room, s => measure(s, segments[i]));
			if (part && (part !== '…' || i === 0)) visible.push({ i, text: part });
			break;
		}
		return { visible, fullCount };
	}
	let fitted, trigger;
	if (mode === 'menu') {
		trigger = 'menu';
		fitted = fit(Math.max(0, width - m.overflow));
	}
	else {
		const solo = fit(width);
		const withArrow = fit(Math.max(0, width - m.arrow));
		// 不因装饰性的展开指示器而牺牲一个本来能完整显示的分类。
		if (withArrow.fullCount > 0 && withArrow.fullCount === solo.fullCount) {
			trigger = 'hover';
			fitted = withArrow;
		}
		else {
			trigger = null;
			fitted = solo;
		}
	}
	const hidden = segments.map((s, i) => i).slice(fitted.fullCount);
	return { visible: fitted.visible, hidden, trigger };
};

/**
 * 每个主窗口一个布局状态；拖动侧栏只重新排版缓存的路径，不访问 Zotero 数据，
 * 也不触发集合历史记录。实际文字宽度采用当前字体的 Canvas 测量。
 */
ZCB.breadcrumbState = function (win, bar, suffix = '') {
	let state = ZCB._breadcrumbStates.get(bar);
	if (state) return state;
	state = { win, bar, suffix, segments: [], hidden: [], width: null, popupSet: null, popup: null, trigger: null,
		hoverOpen: false, pointerInBar: false, pointerInPanel: false, hoverOpenTimer: null, hoverCloseTimer: null };
	ZCB._breadcrumbStates.set(bar, state);
	try {
		const canvas = win.document.createElementNS?.('http://www.w3.org/1999/xhtml', 'canvas')
			|| win.document.createElement('canvas');
		state.context = canvas.getContext?.('2d');
	}
	catch (e) {
		// 特殊窗口不可用时使用保守的备用测量。
	}
	state.resize = () => {
		if (ZCB._breadcrumbStates.get(bar) === state && state.width !== bar.clientWidth) {
			ZCB.layoutBreadcrumb(win, bar, state);
		}
	};
	if (typeof win.ResizeObserver === 'function') {
		state.observer = new win.ResizeObserver(state.resize);
		state.observer.observe(bar);
	}
	else {
		win.addEventListener?.('resize', state.resize);
	}
	state.onEnter = () => {
		state.pointerInBar = true;
		ZCB.scheduleHoverOpen(state);
	};
	state.onLeave = () => {
		state.pointerInBar = false;
		ZCB.scheduleHoverClose(state);
	};
	state.onBarKey = event => {
		if (event.target === bar && (event.key === 'Enter' || event.key === ' ')) {
			if (state.mode === 'hover' && state.hidden.length) {
				event.preventDefault();
				ZCB.openHover(state, true);
			}
		}
	};
	state.onHoverOutside = event => {
		if (!state.bar.contains?.(event.target) && !state.hoverPanel?.contains?.(event.target)) ZCB.closeHover(state);
	};
	state.onHoverBlur = () => ZCB.closeHover(state);
	state.onHoverEscape = event => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			ZCB.closeHover(state);
			(state.hoverTrigger || state.bar).focus?.();
		}
	};
	bar.addEventListener('mouseenter', state.onEnter);
	bar.addEventListener('mouseleave', state.onLeave);
	bar.addEventListener('keydown', state.onBarKey);

	return state;
};

// 原生 popupset 中的 panel 作为覆盖层，绝不参与分类树的布局。
ZCB.HOVER_CLOSE_DELAY = 170;

ZCB.cancelHoverTimers = function (state) {
	for (const key of ['hoverOpenTimer', 'hoverCloseTimer']) {
		if (state[key] != null) {
			state.win.clearTimeout?.(state[key]);
			state[key] = null;
		}
	}
};

ZCB.closeHover = function (state, hide = true) {
	ZCB.cancelHoverTimers(state);
	const wasOpen = state.hoverOpen;
	state.hoverOpen = false;
	state.pointerInPanel = false;
	state.hoverTrigger?.setAttribute('aria-expanded', 'false');
	state.bar.setAttribute('aria-expanded', 'false');
	if (wasOpen) {
		state.win.document.removeEventListener?.('mousedown', state.onHoverOutside, true);
		state.win.document.removeEventListener?.('keydown', state.onHoverEscape, true);
		state.win.removeEventListener?.('blur', state.onHoverBlur);
	}
	if (wasOpen && hide) {
		try { state.hoverPanel?.hidePopup?.(); } catch (e) {}
	}
};

ZCB.scheduleHoverOpen = function (state) {
	if (state.mode !== 'hover' || !state.hidden?.length) return;
	ZCB.cancelHoverTimers(state);
	if (state.hoverOpen) return;
	if (ZCB._settings.delay === 0) {
		ZCB.openHover(state);
		return;
	}
	state.hoverOpenTimer = state.win.setTimeout(() => {
		state.hoverOpenTimer = null;
		if (state.pointerInBar && ZCB._breadcrumbStates.get(state.bar) === state) ZCB.openHover(state);
	}, ZCB._settings.delay);
};

ZCB.scheduleHoverClose = function (state) {
	ZCB.cancelHoverTimers(state);
	if (!state.hoverOpen) return;
	state.hoverCloseTimer = state.win.setTimeout(() => {
		state.hoverCloseTimer = null;
		if (!state.pointerInBar && !state.pointerInPanel
			&& !state.bar.matches?.(':hover') && !state.hoverPanel?.matches?.(':hover')) {
			ZCB.closeHover(state);
		}
	}, ZCB.HOVER_CLOSE_DELAY);
};

ZCB.createXULElement = function (win, name) {
	const doc = win.document;
	return doc.createXULElement
		? doc.createXULElement(name)
		: doc.createElementNS('http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul', name);
};

ZCB.ensurePopupSet = function (win, state) {
	if (!state.popupSet) {
		state.popupSet = ZCB.createXULElement(win, 'popupset');
		state.popupSet.id = 'zcb-breadcrumb-popups' + (state.suffix || '');
		state.popupSet.className = 'zcb-breadcrumb-popups';
		win.document.documentElement.appendChild(state.popupSet);
	}
	return state.popupSet;
};

ZCB.crumbNode = function (win, entry, text, close = null) {
	const el = ZCB.el(win, entry.activate ? 'a' : 'span', entry.className, text);
	el.title = entry.title;
	if (entry.activate) {
		el.href = '#';
		el.addEventListener('click', event => {
			event.preventDefault();
			event.stopPropagation();
			close?.();
			entry.activate();
		});
	}
	return el;
};

ZCB.openHover = function (state, focus = false) {
	if (state.mode !== 'hover' || !state.hidden?.length || state.hoverOpen) return;
	const { win, bar } = state;
	const doc = win.document;
	ZCB.cancelHoverTimers(state);
	if (!state.hoverPanel) {
		const panel = ZCB.createXULElement(win, 'panel');
		panel.id = 'zcb-breadcrumb-hover-panel' + (state.suffix || '');
		panel.className = 'zcb-breadcrumb-hover-panel';
		panel.setAttribute('noautofocus', 'true');
		panel.setAttribute('noautohide', 'true');
		panel.setAttribute('animate', 'false');
		panel.setAttribute('level', 'top');
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-label', '完整分类路径');
		const body = ZCB.el(win, 'div', 'zcb-hover-path');
		body.setAttribute('tabindex', '-1');
		panel.appendChild(body);
		ZCB.ensurePopupSet(win, state).appendChild(panel);
		state.hoverPanel = panel;
		state.hoverBody = body;
		panel.addEventListener('mouseenter', () => {
			state.pointerInPanel = true;
			ZCB.cancelHoverTimers(state);
		});
		panel.addEventListener('mouseleave', () => {
			state.pointerInPanel = false;
			ZCB.scheduleHoverClose(state);
		});
		panel.addEventListener('popuphidden', () => ZCB.closeHover(state, false));
	}
	const rect = bar.getBoundingClientRect?.();
	const width = rect?.width || bar.clientWidth;
	if (!width) return;
	const body = state.hoverBody;
	const panel = state.hoverPanel;
	// 面板从路径条的左上角覆盖原路径条，并向下铺开；限制宽度和极深路径的最大高度。
	panel.style.width = width + 'px';
	panel.style.minWidth = width + 'px';
	panel.style.maxWidth = width + 'px';
	panel.setAttribute('width', String(Math.round(width)));
	body.style.maxWidth = Math.max(0, width - 2) + 'px';
	body.style.maxHeight = Math.min(360, Math.max(30, (win.innerHeight || 600) - (rect?.top || 0) - 8)) + 'px';
	body.textContent = '';
	for (let i = 0; i < state.segments.length; i++) {
		const entry = state.segments[i];
		if (i) {
			const sep = ZCB.el(win, 'span', 'zcb-sep', ' › ');
			sep.setAttribute('aria-hidden', 'true');
			body.appendChild(sep);
		}
		body.appendChild(ZCB.crumbNode(win, entry, entry.name, () => ZCB.closeHover(state)));
	}
	state.hoverOpen = true;
	state.hoverTrigger?.setAttribute('aria-expanded', 'true');
	bar.setAttribute('aria-expanded', 'true');
	doc.addEventListener?.('mousedown', state.onHoverOutside, true);
	doc.addEventListener?.('keydown', state.onHoverEscape, true);
	win.addEventListener?.('blur', state.onHoverBlur);
	try {
		panel.openPopup(bar, 'overlap', 0, 0, false, false);
		if (focus) {
			const first = body.querySelector?.('a.zcb-crumb') || body;
			first.focus?.();
		}
	}
	catch (e) {
		ZCB.closeHover(state);
		Zotero.logError(e);
	}
};

ZCB.closeBreadcrumbPopup = function (state) {
	ZCB.closeHover(state);
	const trigger = state.trigger;
	state.trigger = null;
	trigger?.setAttribute('aria-expanded', 'false');
	try {
		if (trigger) state.popup?.hidePopup?.();
	}
	catch (e) {
		// 窗口关闭期间 popup 可能已销毁。
	}
};

ZCB.destroyBreadcrumb = function (win, bar) {
	if (!bar) return;
	const state = ZCB._breadcrumbStates.get(bar);
	if (state) {
		state.observer?.disconnect();
		bar.removeEventListener('mouseenter', state.onEnter);
		bar.removeEventListener('mouseleave', state.onLeave);
		bar.removeEventListener('keydown', state.onBarKey);
		if (!state.observer) win.removeEventListener?.('resize', state.resize);
		ZCB.closeBreadcrumbPopup(state);
		state.popupSet?.remove();
		ZCB._breadcrumbStates.delete(bar);
	}
	bar.remove();
};

// 使用 Zotero/Gecko 原生 XUL 菜单：键盘、窗口边缘避让、点击外部关闭由原生处理，
// 菜单在 popupset 中绘制，不占用路径栏或收藏夹树的任何布局空间。
ZCB.openBreadcrumbPopup = function (win, state, button, entries) {
	const make = name => ZCB.createXULElement(win, name);
	if (state.trigger === button) {
		ZCB.closeBreadcrumbPopup(state);
		return;
	}
	ZCB.closeBreadcrumbPopup(state);
	if (!state.popup) {
		state.popup = make('menupopup');
		state.popup.id = 'zcb-breadcrumb-popup' + (state.suffix || '');
		state.popup.addEventListener('popuphidden', () => {
			state.trigger?.setAttribute('aria-expanded', 'false');
			state.trigger = null;
		});
		ZCB.ensurePopupSet(win, state).appendChild(state.popup);
	}
	state.popup.textContent = '';
	for (const entry of entries) {
		const item = make('menuitem');
		item.setAttribute('label', entry.name);
		item.setAttribute('tooltiptext', entry.title);
		if (!entry.activate) {
			item.setAttribute('disabled', 'true');
		}
		else {
			item.addEventListener('command', () => {
				ZCB.closeBreadcrumbPopup(state);
				entry.activate();
			});
		}
		state.popup.appendChild(item);
	}
	state.trigger = button;
	button.setAttribute('aria-expanded', 'true');
	try {
		state.popup.openPopup(button, 'after_start', 0, 0, false, false);
	}
	catch (e) {
		ZCB.closeBreadcrumbPopup(state);
		Zotero.logError(e);
	}
};

ZCB.layoutBreadcrumb = function (win, bar, state) {
	ZCB.closeBreadcrumbPopup(state);
	state.width = bar.clientWidth;
	const metrics = ZCB.BREADCRUMB_METRICS;
	// 初始隐藏窗口宽度为 0 时先显示完整路径，ResizeObserver 会在可见时重算。
	const available = state.width > 0 ? Math.max(0, state.width - metrics.padding) : Infinity;
	const css = win.getComputedStyle?.(bar);
	const family = css?.fontFamily || 'sans-serif';
	const fontSize = css?.fontSize || '12px';
	const cache = new Map();
	const measure = (text, entry) => {
		if (available === Infinity) return 0;
		const bold = /zcb-(lib|current)/.test(entry.className);
		const key = (bold ? 'b' : 'n') + text;
		if (!cache.has(key)) {
			let width;
			if (state.context) {
				state.context.font = `${bold ? 600 : 400} ${fontSize} ${family}`;
				width = state.context.measureText(text).width;
			}
			else {
				const px = parseFloat(fontSize) || 12;
				width = Array.from(text).reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? px : px * .65), 0);
			}
			cache.set(key, Math.ceil(width) + 1);
		}
		return cache.get(key);
	};
	state.mode = ZCB._settings.mode;
	const { visible, hidden, trigger } = ZCB.fitBreadcrumb(state.segments, available, measure, state.mode);
	state.hidden = hidden;
	state.hoverTrigger = null;
	bar.textContent = '';
	bar.tabIndex = state.mode === 'hover' && hidden.length ? 0 : -1;
	bar.setAttribute('aria-expanded', 'false');
	if (trigger === 'menu') {
		const button = ZCB.el(win, 'button', 'zcb-overflow', '···');
		button.type = 'button';
		button.title = '查看未完整显示的分类';
		button.setAttribute('aria-label', button.title);
		button.setAttribute('aria-haspopup', 'menu');
		button.setAttribute('aria-expanded', 'false');
		button.addEventListener('click', event => {
			event.preventDefault();
			event.stopPropagation();
			ZCB.openBreadcrumbPopup(win, state, button, hidden.map(i => state.segments[i]));
		});
		bar.appendChild(button);
	}
	visible.forEach((part, index) => {
		if (index) {
			const sep = ZCB.el(win, 'span', 'zcb-sep', '›');
			sep.setAttribute('aria-hidden', 'true');
			bar.appendChild(sep);
		}
		bar.appendChild(ZCB.crumbNode(win, state.segments[part.i], part.text));
	});
	if (trigger === 'hover') {
		const button = ZCB.el(win, 'button', 'zcb-expand', '⌄');
		button.type = 'button';
		button.title = '展开完整分类路径';
		button.setAttribute('aria-label', button.title);
		button.setAttribute('aria-haspopup', 'dialog');
		button.setAttribute('aria-expanded', 'false');
		button.addEventListener('click', event => {
			event.preventDefault();
			event.stopPropagation();
			if (state.hoverOpen) ZCB.closeHover(state);
			else ZCB.openHover(state, event.detail === 0);
		});
		state.hoverTrigger = button;
		bar.appendChild(button);
	}
};

ZCB.render = function (win, bar, libraryView = null) {
	const ctx = ZCB.viewContext(win, libraryView);
	const view = ctx?.collectionsView;
	if (!view) return;
	const state = ZCB.breadcrumbState(win, bar);
	const segments = [];
	const add = (name, className, title = name, activate = null) =>
		segments.push({ name, className: className ? 'zcb-crumb ' + className : 'zcb-crumb', title, activate });
	let selected = [];
	try {
		selected = view.getSelectedCollections() || [];
	}
	catch (e) {
		selected = [];
	}
	if (selected.length === 1) {
		const collection = selected[0];
		const chain = ZCB.ancestorChain(collection);
		const library = ZCB.libraryOf(collection);
		if (ZCB.shouldShowLibrary(library)) {
			add(library.name, 'zcb-lib', library.name,
				typeof view.selectLibrary === 'function' ? () => view.selectLibrary(library.id) : null);
		}
		chain.forEach((col, i) => {
			const current = i === chain.length - 1;
			add(col.name, current ? 'zcb-current' : '', ZCB.pathString(col),
				current ? null : () => view.selectCollection(col.id));
		});
	}
	else {
		// 文库、已保存搜索、回收站等保留原有显示语义；没有选中时留空但不隐藏。
		const treeRows = ctx?.getCollectionTreeRows?.();
		const row = Array.isArray(treeRows) && treeRows.length === 1 ? treeRows[0] : null;
		const name = row?.getName?.();
		if (name) {
			add(name, row.isLibrary?.() ? 'zcb-lib' : 'zcb-current');
		}
		else {
			const search = ZCB.selectedSearch(view);
			const library = search ? null : ZCB.selectedLibrary(win, view);
			if (search) add(search.name, 'zcb-current');
			else if (library) add(library.name, 'zcb-lib');
		}
	}
	state.segments = segments;
	bar.style.display = '';
	bar.title = segments.length ? segments[segments.length - 1].title : '';
	ZCB.layoutBreadcrumb(win, bar, state);
};

/**
 * 当前选中的是否为一个"已保存的搜索"。
 */
ZCB.selectedSearch = function (view) {
	try {
		const searches = view.getSelectedSearches?.();
		return Array.isArray(searches) && searches.length === 1 ? searches[0] : null;
	}
	catch (e) {
		return null;
	}
};

/**
 * 当选中的不是分类时，尽量判断当前选中的是哪个文库。
 */
ZCB.selectedLibrary = function (win, view) {
	try {
		const ids = view?.getSelectedLibraryIDs?.() || win?.ZoteroPane?.getSelectedLibraryIDs?.() || [];
		if (!ids.length) {
			return null;
		}
		return Zotero.Libraries.get(ids[0]);
	}
	catch (e) {
		return null;
	}
};

ZCB.el = function (win, tag, className, text) {
	const el = win.document.createElement(tag);
	if (className) {
		el.className = className;
	}
	if (text != null) {
		el.textContent = text;
	}
	return el;
};

// ============================================================================
// 视图与条目浏览历史（前进 / 后退）
// ============================================================================

ZCB.HISTORY_MAX = 100;
ZCB.HISTORY_MAX_ITEMS = 20;
ZCB.HISTORY_DEBOUNCE_MS = 400;
ZCB.HISTORY_RELEASE_MS = 160;
ZCB.HTML_NS = 'http://www.w3.org/1999/xhtml';
ZCB.SVG_NS = 'http://www.w3.org/2000/svg';

ZCB.normalizeItemIDs = function (itemIDs) {
	if (!Array.isArray(itemIDs) || !itemIDs.length) {
		return [];
	}
	const out = [];
	const seen = new Set();
	for (const id of itemIDs) {
		const n = Number(id);
		if (Number.isFinite(n) && n > 0 && !seen.has(n)) {
			seen.add(n);
			out.push(n);
		}
	}
	return out;
};

ZCB.sameItemIDs = function (a, b) {
	if (a.length !== b.length) {
		return false;
	}
	if (!a.length) {
		return true;
	}
	if (a.length === 1) {
		return a[0] === b[0];
	}
	const sa = a.slice().sort((x, y) => x - y);
	const sb = b.slice().sort((x, y) => x - y);
	for (let i = 0; i < sa.length; i++) {
		if (sa[i] !== sb[i]) {
			return false;
		}
	}
	return true;
};

ZCB.sameHistoryEntry = function (a, b) {
	if (!a || !b) {
		return false;
	}
	return a.viewID === b.viewID && ZCB.sameItemIDs(a.itemIDs, b.itemIDs);
};

/**
 * 纯历史栈状态机（无 DOM 依赖，便于离线单测）。
 *
 * 规则：
 * 1. 跨视图/分类切换：立即压入新视图（重复同一视图不重复压栈）。
 * 2. 新视图刚切入时若未选条目（itemIDs 为空），首次选中条目直接就地补全栈顶，
 *    避免「按一次后退先取消选中、再按一次才切回旧分类」的割裂感。
 * 3. 同视图内切换不同条目：由外层防抖（400ms，长按视作按一下）停手后调用，
 *    与当前栈顶不同则截断前进栈并压入。
 * 4. 同视图内清空选中（点击空白处）或全选/大批量多选：不压入历史，保留当前有效定位。
 */
ZCB.createHistory = function (opts = {}) {
	const maxEntries = opts.maxEntries || ZCB.HISTORY_MAX;
	const onChange = opts.onChange || (() => {});

	const entries = [];
	let index = -1;

	function cloneEntry(snap) {
		return {
			viewID: String(snap.viewID),
			label: snap.label || '',
			itemIDs: ZCB.normalizeItemIDs(snap.itemIDs),
		};
	}

	function pushEntry(entry) {
		if (index >= 0 && ZCB.sameHistoryEntry(entries[index], entry)) {
			// 相同位置只更新 label（例如分类改名后）
			if (entry.label) {
				entries[index].label = entry.label;
			}
			return false;
		}
		if (index < entries.length - 1) {
			entries.splice(index + 1);
		}
		entries.push(entry);
		if (entries.length > maxEntries) {
			entries.shift();
		}
		index = entries.length - 1;
		return true;
	}

	return {
		recordViewChange(snap) {
			if (!snap || !snap.viewID) {
				return;
			}
			const next = cloneEntry(snap);
			const cur = index >= 0 ? entries[index] : null;
			// 仍在同一视图内（Zotero 偶尔会重复派发 collectionsView.onSelect）
			if (cur && cur.viewID === next.viewID) {
				if (next.label) {
					cur.label = next.label;
				}
				if (!cur.itemIDs.length && next.itemIDs.length && !snap.skippedSelection) {
					cur.itemIDs = next.itemIDs;
					onChange();
				}
				return;
			}
			// 视图变化时如果刚好处于全选，记录视图但不记录那批全选 ID
			if (snap.skippedSelection) {
				next.itemIDs = [];
			}
			if (pushEntry(next)) {
				onChange();
			}
		},

		recordItemChange(snap) {
			if (!snap || !snap.viewID || snap.skippedSelection) {
				return;
			}
			const next = cloneEntry(snap);
			if (index < 0) {
				if (pushEntry(next)) {
					onChange();
				}
				return;
			}
			const cur = entries[index];
			if (cur.viewID !== next.viewID) {
				this.recordViewChange(next);
				return;
			}
			// 清空选中时不压入空历史
			if (!next.itemIDs.length) {
				return;
			}
			// 刚切入新视图且栈顶还没有选中条目：直接就地补全，不制造多余的空选中记录
			if (!cur.itemIDs.length) {
				cur.itemIDs = next.itemIDs;
				if (next.label) {
					cur.label = next.label;
				}
				onChange();
				return;
			}
			// 与当前栈顶相同则跳过
			if (ZCB.sameHistoryEntry(cur, next)) {
				return;
			}
			// 保留当前视图的 label（条目变化时不再重算分类路径）
			if (!next.label && cur.label) {
				next.label = cur.label;
			}
			if (pushEntry(next)) {
				onChange();
			}
		},

		canGoBack() {
			return index > 0;
		},

		canGoForward() {
			return index >= 0 && index < entries.length - 1;
		},

		peek(delta) {
			if (delta === -1) {
				return index > 0 ? entries[index - 1] : null;
			}
			if (delta === 1) {
				return index >= 0 && index < entries.length - 1 ? entries[index + 1] : null;
			}
			return null;
		},

		step(delta) {
			if (delta !== -1 && delta !== 1) {
				return null;
			}
			const nextIndex = index + delta;
			if (nextIndex < 0 || nextIndex >= entries.length) {
				return null;
			}
			index = nextIndex;
			onChange();
			return entries[index];
		},

		removeFailed(badIndex, delta) {
			if (badIndex < 0 || badIndex >= entries.length) {
				return;
			}
			entries.splice(badIndex, 1);
			if (entries.length === 0) {
				index = -1;
			}
			else if (delta === 1) {
				// 前进失败：退回出发位（badIndex - 1），下轮 step(1) 会精准尝试原 badIndex + 1
				index = Math.max(0, badIndex - 1);
			}
			else {
				// 后退失败：回到出发位（删掉 badIndex 后出发位前移到 badIndex），下轮 step(-1) 尝试 badIndex - 1
				index = Math.min(badIndex, entries.length - 1);
			}
			onChange();
		},

		currentIndex() {
			return index;
		},

		current() {
			return index >= 0 ? entries[index] : null;
		},

		size() {
			return entries.length;
		},

		snapshot() {
			return {
				index,
				entries: entries.map(e => ({ viewID: e.viewID, label: e.label, itemIDs: e.itemIDs.slice() })),
			};
		},

		dispose() {},
	};
};

/**
 * O(1) 守门读取当前选中条目 ID：
 * - 未选中：不调用 getSelectedItems，直接返回空数组。
 * - 全选（rowCount > 1 且 selection.count >= rowCount）或大批量多选（> HISTORY_MAX_ITEMS）：
 *   直接返回 skipped: true，绝不遍历大列表也不生效。
 */
ZCB.readSelectedItemIDs = function (itemsView) {
	if (!itemsView) {
		return { itemIDs: [], skipped: false };
	}
	try {
		const selCount = itemsView.selection && typeof itemsView.selection.count === 'number'
			? itemsView.selection.count
			: null;
		const rowCount = typeof itemsView.rowCount === 'number'
			? itemsView.rowCount
			: null;

		if (selCount !== null) {
			if (selCount === 0) {
				return { itemIDs: [], skipped: false };
			}
			if ((rowCount !== null && rowCount > 1 && selCount >= rowCount) || selCount > ZCB.HISTORY_MAX_ITEMS) {
				return { itemIDs: [], skipped: true };
			}
		}

		if (typeof itemsView.getSelectedItems !== 'function') {
			return { itemIDs: [], skipped: false };
		}
		const raw = itemsView.getSelectedItems(true);
		if (!Array.isArray(raw) || !raw.length) {
			return { itemIDs: [], skipped: false };
		}
		if ((rowCount !== null && rowCount > 1 && raw.length >= rowCount) || raw.length > ZCB.HISTORY_MAX_ITEMS) {
			return { itemIDs: [], skipped: true };
		}
		return { itemIDs: ZCB.normalizeItemIDs(raw), skipped: false };
	}
	catch (e) {
		return { itemIDs: [], skipped: false };
	}
};

/**
 * 采集当前主文库的左侧视图节点 ID 与中间列表选中条目 ID。
 * opts.includeLabel = false 时跳过分类祖先路径回溯（供高频条目选择路径复用）。
 */
ZCB.captureSnapshot = function (win, opts = {}) {
	const includeLabel = opts.includeLabel !== false;
	const ctx = ZCB.viewContext(win, opts.libraryView);
	if (!ctx || !ctx.collectionsView) {
		return null;
	}
	let rows = null;
	try {
		rows = ctx.getCollectionTreeRows?.();
	}
	catch (e) {
		rows = null;
	}
	const row = Array.isArray(rows) && rows.length ? rows[0] : null;
	let viewID = row?.id || null;
	let label = '';

	if (row) {
		if (includeLabel) {
			if (row.isCollection?.() && row.ref) {
				label = ZCB.pathString(row.ref);
			}
			else {
				label = row.getName?.() || '';
			}
		}
	}
	else {
		// 兼容旧版或极简 mock：退回 getSelectedCollections / getSelectedSearches / getSelectedLibraryIDs
		try {
			const cols = ctx.collectionsView.getSelectedCollections?.() || [];
			if (cols.length === 1 && cols[0]) {
				viewID = 'C' + cols[0].id;
				if (includeLabel) {
					label = ZCB.pathString(cols[0]);
				}
			}
		}
		catch (e) {
			// ignore
		}
		if (!viewID) {
			const search = ZCB.selectedSearch(ctx.collectionsView);
			if (search) {
				viewID = 'S' + search.id;
				if (includeLabel) {
					label = search.name || '';
				}
			}
		}
		if (!viewID) {
			const lib = ZCB.selectedLibrary(win, ctx.collectionsView);
			if (lib) {
				viewID = 'L' + lib.id;
				if (includeLabel) {
					label = lib.name || '';
				}
			}
		}
	}

	if (!viewID) {
		return null;
	}

	const sel = ZCB.readSelectedItemIDs(ctx.itemsView);
	return {
		viewID: String(viewID),
		label,
		itemIDs: sel.itemIDs,
		skippedSelection: sel.skipped,
	};
};

/**
 * 解析视图记录对应的最新名称/路径（分类改名后自动反映最新路径）。
 */
ZCB.resolveViewLabel = function (entry) {
	if (!entry) {
		return '';
	}
	let viewLabel = entry.label || '';
	try {
		if (entry.viewID && entry.viewID[0] === 'C') {
			const col = Zotero.Collections.get(Number(entry.viewID.slice(1)));
			if (col) {
				viewLabel = ZCB.pathString(col);
			}
		}
		else if (entry.viewID && entry.viewID[0] === 'L') {
			const lib = Zotero.Libraries.get(Number(entry.viewID.slice(1)));
			if (lib && lib.name) {
				viewLabel = lib.name;
			}
		}
	}
	catch (e) {
		// ignore
	}
	return viewLabel;
};

/**
 * 组装按钮 tooltip 文案（动态查最新分类名与首个选中条目标题）。
 */
ZCB.formatHistoryTooltip = function (prefix, entry) {
	if (!entry) {
		return prefix;
	}
	const viewLabel = ZCB.resolveViewLabel(entry);

	let itemTitle = '';
	if (entry.itemIDs && entry.itemIDs.length && Zotero.Items?.get) {
		try {
			const item = Zotero.Items.get(entry.itemIDs[0]);
			const raw = item?.getField?.('title') || item?.getDisplayTitle?.() || '';
			if (raw) {
				itemTitle = raw.length > 32 ? raw.slice(0, 32) + '…' : raw;
			}
		}
		catch (e) {
			// ignore
		}
	}

	if (viewLabel && itemTitle) {
		return `${prefix}：${viewLabel} · ${itemTitle}`;
	}
	if (viewLabel) {
		return `${prefix}：${viewLabel}`;
	}
	if (itemTitle) {
		return `${prefix}：${itemTitle}`;
	}
	return prefix;
};

ZCB.formatLocateTooltip = function (entry) {
	const label = ZCB.resolveViewLabel(entry);
	return label ? `定位当前分类：${label}` : '定位当前分类';
};

ZCB.createNavIcon = function (doc) {
	const createSvgEl = (tag) => (doc.createElementNS ? doc.createElementNS(ZCB.SVG_NS, tag) : doc.createElement(tag));
	const svg = createSvgEl('svg');
	svg.setAttribute('viewBox', '0 0 20 20');
	svg.setAttribute('width', '18');
	svg.setAttribute('height', '18');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');

	// 复用 Zotero 20px 官方 chevron 折线路径（1.25px 细线，视觉与左右原生图标一致）
	const path = createSvgEl('path');
	path.setAttribute('d', 'M17.1161 6L18 6.88389L10 14.8839L2 6.88388L2.88388 6L10 13.1161L17.1161 6Z');
	path.setAttribute('fill', 'currentColor');
	svg.appendChild(path);
	return svg;
};

ZCB.createLocateIcon = function (doc) {
	const createSvgEl = (tag) => (doc.createElementNS ? doc.createElementNS(ZCB.SVG_NS, tag) : doc.createElement(tag));
	const svg = createSvgEl('svg');
	svg.setAttribute('viewBox', '0 0 20 20');
	svg.setAttribute('width', '18');
	svg.setAttribute('height', '18');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');

	// 空心内刻度准星（外圆齐平 + 四向内指短刻度，无中心点，线宽与 Zotero 工具栏原生图标一致）
	const ring = createSvgEl('circle');
	ring.setAttribute('cx', '10');
	ring.setAttribute('cy', '10');
	ring.setAttribute('r', '7');
	ring.setAttribute('stroke', 'currentColor');
	ring.setAttribute('stroke-width', '1.35');
	svg.appendChild(ring);

	const ticks = createSvgEl('path');
	ticks.setAttribute('d', 'M10 3V6M10 14V17M3 10H6M14 10H17');
	ticks.setAttribute('stroke', 'currentColor');
	ticks.setAttribute('stroke-width', '1.35');
	ticks.setAttribute('stroke-linecap', 'round');
	svg.appendChild(ticks);

	return svg;
};

ZCB.createHistoryNav = function (win, suffix = '') {
	const doc = win.document;
	const createHtmlEl = (tag) => (doc.createElementNS ? doc.createElementNS(ZCB.HTML_NS, tag) : doc.createElement(tag));

	const container = createHtmlEl('div');
	container.id = 'zcb-history-nav' + suffix;
	container.className = 'zcb-history-nav';
	container.setAttribute('role', 'group');
	container.setAttribute('aria-label', '视图浏览历史与定位');

	const sep = createHtmlEl('div');
	sep.className = 'zcb-nav-sep';
	sep.setAttribute('aria-hidden', 'true');

	const makeBtn = (id, dir, label, icon) => {
		const btn = createHtmlEl('button');
		btn.id = id + suffix;
		btn.type = 'button';
		btn.className = 'zcb-nav-btn';
		btn.disabled = true;
		btn.title = label;
		btn.setAttribute('data-dir', dir);
		btn.setAttribute('aria-label', label);
		btn.setAttribute('tabindex', '-1');
		// 阻止 mousedown 夺走条目列表焦点，避免影响键盘导航或空格预览
		btn.addEventListener('mousedown', (event) => {
			event.preventDefault();
		});
		btn.appendChild(icon);
		return btn;
	};

	const backBtn = makeBtn('zcb-btn-back', 'back', '后退', ZCB.createNavIcon(doc));
	const forwardBtn = makeBtn('zcb-btn-forward', 'forward', '前进', ZCB.createNavIcon(doc));
	const locateBtn = makeBtn('zcb-btn-locate', 'locate', '定位当前分类', ZCB.createLocateIcon(doc));

	container.appendChild(sep);
	container.appendChild(backBtn);
	container.appendChild(forwardBtn);
	container.appendChild(locateBtn);

	return { container, sep, backBtn, forwardBtn, locateBtn };
};

ZCB.updateHistoryButtons = function (win, state) {
	const navUI = state?.navUI;
	const history = state?.history;
	if (!navUI || !history) {
		return;
	}
	const canBack = history.canGoBack();
	const canForward = history.canGoForward();
	const currentEntry = history.current();
	const backDisabled = !canBack;
	const fwdDisabled = !canForward;
	const locateDisabled = !currentEntry;
	const backTitle = canBack ? ZCB.formatHistoryTooltip('后退', history.peek(-1)) : '后退';
	const fwdTitle = canForward ? ZCB.formatHistoryTooltip('前进', history.peek(1)) : '前进';
	const locateTitle = currentEntry ? ZCB.formatLocateTooltip(currentEntry) : '定位当前分类';

	const prev = state.lastBtnState;
	if (
		prev &&
		prev.backDisabled === backDisabled &&
		prev.fwdDisabled === fwdDisabled &&
		prev.locateDisabled === locateDisabled &&
		prev.backTitle === backTitle &&
		prev.fwdTitle === fwdTitle &&
		prev.locateTitle === locateTitle
	) {
		return;
	}
	state.lastBtnState = { backDisabled, fwdDisabled, locateDisabled, backTitle, fwdTitle, locateTitle };

	if (!prev || prev.backDisabled !== backDisabled) {
		navUI.backBtn.disabled = backDisabled;
	}
	if (!prev || prev.fwdDisabled !== fwdDisabled) {
		navUI.forwardBtn.disabled = fwdDisabled;
	}
	if (navUI.locateBtn && (!prev || prev.locateDisabled !== locateDisabled)) {
		navUI.locateBtn.disabled = locateDisabled;
	}
	if (!prev || prev.backTitle !== backTitle) {
		navUI.backBtn.title = backTitle;
	}
	if (!prev || prev.fwdTitle !== fwdTitle) {
		navUI.forwardBtn.title = fwdTitle;
	}
	if (navUI.locateBtn && (!prev || prev.locateTitle !== locateTitle)) {
		navUI.locateBtn.title = locateTitle;
	}
};

/**
 * 判断 ancestorViewID（父分类或所属文库）是否为 collectionViewID 的上层节点。
 */
ZCB.isAncestorView = function (ancestorViewID, collectionViewID) {
	if (!ancestorViewID || !collectionViewID || collectionViewID[0] !== 'C') {
		return false;
	}
	try {
		const col = Zotero.Collections.get(Number(collectionViewID.slice(1)));
		if (!col) {
			return false;
		}
		if (ancestorViewID[0] === 'L') {
			return Number(ancestorViewID.slice(1)) === col.libraryID;
		}
		if (ancestorViewID[0] === 'C') {
			const ancestorID = Number(ancestorViewID.slice(1));
			const chain = ZCB.ancestorChain(col);
			return chain.some((c, idx) => idx < chain.length - 1 && c.id === ancestorID);
		}
	}
	catch (e) {
		return false;
	}
	return false;
};

/**
 * 将左侧收藏夹树滚动到指定行，并尽量把该行放在可视区域正中间。
 */
ZCB.scrollCollectionRowToCenter = function (collectionsView, rowIndex, treeEl = null) {
	if (typeof rowIndex !== 'number' || !Number.isFinite(rowIndex) || rowIndex < 0) {
		return false;
	}
	const jsWin = collectionsView?.tree?._jsWindow;
	if (
		jsWin &&
		typeof jsWin._getItemPosition === 'function' &&
		typeof jsWin.getWindowHeight === 'function' &&
		typeof jsWin.scrollTo === 'function'
	) {
		const winHeight = jsWin.getWindowHeight();
		if (winHeight > 0) {
			const startPos = jsWin._getItemPosition(rowIndex);
			const endPos = jsWin._getItemPosition(rowIndex + 1);
			const rowHeight = Math.max(0, endPos - startPos) || jsWin.itemHeight || collectionsView.tree?._rowHeight || 22;
			const targetOffset = Math.round(startPos - (winHeight - rowHeight) / 2);
			jsWin.scrollTo(targetOffset);
			return true;
		}
	}

	// 回退路径：无法读取内部虚拟列表几何信息时，先确保行进入视口，再尝试居中对齐
	if (typeof collectionsView?.ensureRowIsVisible === 'function') {
		collectionsView.ensureRowIsVisible(rowIndex);
	}
	else if (typeof collectionsView?.tree?.scrollToRow === 'function') {
		collectionsView.tree.scrollToRow(rowIndex);
	}
	const rowEl = jsWin?.getElementByIndex?.(rowIndex)
		|| treeEl?.querySelector?.(`[id$="-row-${rowIndex}"]`)
		|| null;
	if (rowEl && typeof rowEl.scrollIntoView === 'function') {
		rowEl.scrollIntoView({ block: 'center' });
	}
	return true;
};

/**
 * 展开指定视图节点（若其祖先目录被折叠），返回其在收藏夹树中的行号。
 */
ZCB.ensureViewExpanded = async function (collectionsView, viewID) {
	if (!collectionsView || !viewID) {
		return -1;
	}
	let rowIndex = typeof collectionsView.getRowIndexByID === 'function'
		? collectionsView.getRowIndexByID(viewID)
		: false;
	if (typeof rowIndex === 'number' && rowIndex >= 0) {
		return rowIndex;
	}
	if (typeof collectionsView._expandToID === 'function') {
		rowIndex = await collectionsView._expandToID(viewID);
		if (typeof rowIndex === 'number' && rowIndex >= 0) {
			return rowIndex;
		}
	}
	if (viewID[0] === 'C' && typeof collectionsView.expandToCollection === 'function') {
		await collectionsView.expandToCollection(Number(viewID.slice(1)));
		rowIndex = typeof collectionsView.getRowIndexByID === 'function'
			? collectionsView.getRowIndexByID(viewID)
			: false;
		if (typeof rowIndex === 'number' && rowIndex >= 0) {
			return rowIndex;
		}
	}
	return -1;
};

/**
 * 定位当前打开的分类/节点：
 * - 若父级目录被折叠导致选中行被 Zotero 临时收拢到父级，自动展开并静默还原树高亮；
 * - 将对应行滚动到左侧收藏夹栏可视区域正中间；
 * - 不重加载中间条目列表、不污染浏览历史、不抢夺焦点。
 */
ZCB.locateCurrentCollection = async function (win, state) {
	const libraryView = state?.libraryView || null;
	const ctx = ZCB.viewContext(win, libraryView);
	const collectionsView = state?.view || ctx?.collectionsView;
	if (!collectionsView) {
		return false;
	}
	try {
		const currentSnap = ZCB.captureSnapshot(win, { includeLabel: false, libraryView });
		const selectedViewID = currentSnap?.viewID || null;
		const openedViewID = state?.history?.current?.()?.viewID || null;

		let targetViewID = selectedViewID || openedViewID;
		let restoreSelectionSilently = false;

		// 若当前打开的子分类因用户手动折叠父分类而被隐藏，则优先展开并定位回该子分类
		if (
			openedViewID &&
			openedViewID !== selectedViewID &&
			ZCB.isAncestorView(selectedViewID, openedViewID)
		) {
			const openedRow = typeof collectionsView.getRowIndexByID === 'function'
				? collectionsView.getRowIndexByID(openedViewID)
				: false;
			if (!(typeof openedRow === 'number' && openedRow >= 0)) {
				targetViewID = openedViewID;
				restoreSelectionSilently = true;
			}
		}

		let rowIndex = targetViewID
			? await ZCB.ensureViewExpanded(collectionsView, targetViewID)
			: -1;

		if (rowIndex < 0) {
			const focused = collectionsView.selection?.focused;
			if (typeof focused === 'number' && focused >= 0) {
				rowIndex = focused;
			}
		}
		if (rowIndex < 0) {
			return false;
		}

		// 仅在「折叠父目录后展开还原」分支下静默恢复树选中底色，避免触发 onSelect 或重刷条目列表
		if (restoreSelectionSilently && collectionsView.selection && typeof collectionsView.selection.select === 'function') {
			const prevSuppressed = collectionsView.selection.selectEventsSuppressed;
			collectionsView.selection.selectEventsSuppressed = true;
			try {
				collectionsView.selection.select(rowIndex);
			}
			finally {
				collectionsView.selection.selectEventsSuppressed = prevSuppressed;
			}
			collectionsView.tree?.invalidate?.();
		}

		return ZCB.scrollCollectionRowToCenter(collectionsView, rowIndex, state?.tree);
	}
	catch (e) {
		Zotero.logError(e);
		return false;
	}
};

/**
 * 切到指定历史视图节点。优先使用 Zotero 7~10 统一的 selectByID，
 * 并在极少数缺少 selectByID 的环境下按前缀回退。
 */
ZCB.selectViewByID = async function (collectionsView, viewID) {
	if (!collectionsView || !viewID) {
		return false;
	}
	if (typeof collectionsView.selectByID === 'function') {
		const ok = await collectionsView.selectByID(viewID, true);
		return ok !== false;
	}
	const prefix = viewID[0];
	const numID = Number(viewID.slice(1));
	if (prefix === 'C' && typeof collectionsView.selectCollection === 'function') {
		await collectionsView.selectCollection(numID);
		return true;
	}
	if (prefix === 'L' && typeof collectionsView.selectLibrary === 'function') {
		await collectionsView.selectLibrary(numID);
		return true;
	}
	if (prefix === 'S' && typeof collectionsView.selectSearch === 'function') {
		await collectionsView.selectSearch(numID);
		return true;
	}
	if (prefix === 'T' && typeof collectionsView.selectTrash === 'function') {
		await collectionsView.selectTrash(numID);
		return true;
	}
	return false;
};

/**
 * 执行一次后退（delta = -1）或前进（delta = 1）。
 * 若目标分类/搜索已被删除，自动跳过并尝试该方向的下一条有效历史。
 */
ZCB.navigateHistory = async function (win, state, delta) {
	if (!state || !state.history) {
		return false;
	}
	const libraryView = state.libraryView || null;
	const ctx = ZCB.viewContext(win, libraryView);
	const collectionsView = state.view || ctx?.collectionsView;
	if (!collectionsView) {
		return false;
	}

	// 若当前视图刚选中了新条目但防抖定时器还未到期，点后退前先同步落栈，确保能退回上一篇
	if (delta === -1 && state.itemDebounceTimer != null) {
		state.flushItemSelection?.();
	}
	else {
		state.cancelItemDebounce?.();
	}

	const history = state.history;
	const startIndex = history.currentIndex();
	const token = ++state.navToken;
	state.navigating = true;
	if (state.releaseTimer != null) {
		win.clearTimeout?.(state.releaseTimer);
		state.releaseTimer = null;
	}

	let navigated = false;
	try {
		while (true) {
			const target = history.step(delta);
			if (!target) {
				break;
			}
			const currentSnap = ZCB.captureSnapshot(win, { includeLabel: false, libraryView });
			const sameView = currentSnap && currentSnap.viewID === target.viewID;

			let viewOK = true;
			if (!sameView) {
				try {
					viewOK = await ZCB.selectViewByID(collectionsView, target.viewID);
				}
				catch (e) {
					viewOK = false;
				}
			}
			if (token !== state.navToken) {
				return false;
			}
			if (!viewOK) {
				// 分类/搜索已被删除：移出失效记录并恢复出发指针，继续向同方向尝试下一条
				const badIndex = history.currentIndex();
				history.removeFailed(badIndex, delta);
				continue;
			}

			// 视图就绪后恢复条目选中（noRecurse=true：若条目已移出该分类，不强行清空搜索或跳出当前分类）
			const itemsView = state.itemsView || ctx?.itemsView;
			if (itemsView) {
				if (!sameView && typeof itemsView.waitForLoad === 'function') {
					try {
						await itemsView.waitForLoad();
					}
					catch (e) {
						// ignore
					}
				}
				if (token !== state.navToken) {
					return false;
				}
				if (target.itemIDs.length && typeof itemsView.selectItems === 'function') {
					try {
						await itemsView.selectItems(target.itemIDs, true);
					}
					catch (e) {
						// ignore
					}
				}
				else if (!target.itemIDs.length && sameView && itemsView.selection?.clearSelection) {
					try {
						itemsView.selection.clearSelection();
					}
					catch (e) {
						// ignore
					}
				}
			}

			ZCB.render(win, state.bar, libraryView);
			navigated = true;
			break;
		}
	}
	catch (e) {
		Zotero.logError(e);
	}
	finally {
		// 等待 Zotero 异步补发的 onSelect 事件消化完后再解除 navigating 锁
		if (token === state.navToken) {
			const release = () => {
				if (token === state.navToken) {
					state.navigating = false;
					state.releaseTimer = null;
					ZCB.updateHistoryButtons(win, state);
				}
			};
			if (typeof win.setTimeout === 'function' && ZCB.HISTORY_RELEASE_MS > 0) {
				state.releaseTimer = win.setTimeout(release, ZCB.HISTORY_RELEASE_MS);
			}
			else {
				release();
			}
		}
		if (!navigated && startIndex >= 0) {
			ZCB.updateHistoryButtons(win, state);
		}
	}

	return navigated;
};

// ============================================================================
// 自检（可选）
// ============================================================================

/**
 * 把启动诊断写到日志文件，用于在没有 GUI 的情况下验证插件是否正常挂载。
 *
 * 开启方式（prefs.js）：
 *   user_pref("extensions.zotero.collection-breadcrumb.debug", true);
 *   user_pref("extensions.zotero.collection-breadcrumb.logPath", "C:\\path\\zcb.log");
 */
ZCB.selfTest = function (win, bar, view, libraryView = null) {
	let enabled = false;
	try {
		// 注意：Zotero.Prefs.get(pref, global) 中 global 为 true 时会「原样」使用 pref 名，
		// 不加 extensions.zotero. 前缀。这里要的是全局分支，所以第二个参数不能传 true。
		enabled = Zotero.Prefs.get('collection-breadcrumb.debug') === true;
	}
	catch (e) {
		enabled = false;
	}
	if (!enabled) {
		return;
	}
	try {
		let logPath = Zotero.Prefs.get('collection-breadcrumb.logPath');
		if (!logPath) {
			logPath = PathUtils.join(Zotero.DataDirectory.dir, 'zcb-selftest.json');
		}
		let selected = [];
		try {
			selected = view?.getSelectedCollections?.() || [];
		}
		catch (e) {
			selected = [];
		}
		const report = {
			time: new Date().toISOString(),
			zoteroVersion: Zotero.version,
			mainWindow: !!win,
			libraryViewMode: !!libraryView,
			collectionsPane: !!ZCB.getViewElement(win, libraryView, 'zotero-collections-pane'),
			toolbar: !!ZCB.getViewElement(win, libraryView, 'zotero-toolbar-collection-tree'),
			barInserted: !!bar?.isConnected,
			barParent: bar?.parentNode?.id || null,
			barNextSibling: bar?.nextElementSibling?.id || null,
			barDisplay: bar?.style.display ?? null,
			barText: bar?.textContent ?? null,
			barSegmentCount: bar?.children.length ?? 0,
			collectionsView: !!view,
			onSelectIsEvent: typeof view?.onSelect?.addListener === 'function',
			treeAttached: !!ZCB.getViewElement(win, libraryView, 'zotero-collections-tree'),
			selectedCount: selected.length,
			selectedName: selected.length === 1 ? selected[0].name : null,
			selectedPath: selected.length === 1 ? ZCB.pathString(selected[0]) : null,
			selectedLibrary: selected.length === 1
				? ZCB.libraryOf(selected[0])?.name || null
				: null,
		};
		IOUtils.writeUTF8(
			logPath,
			JSON.stringify(report, null, 2),
			{ tmpPath: logPath + '.tmp' }
		);
	}
	catch (e) {
		try {
			Zotero.logError(e);
		}
		catch (_) {
			// ignore
		}
	}
};
