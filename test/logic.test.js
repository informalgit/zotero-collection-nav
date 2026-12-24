/**
 * 离线逻辑测试：用 mock 替换 Zotero API，验证路径计算与渲染逻辑。
 * 运行： node test/logic.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const bootstrapSrc = fs.readFileSync(path.join(__dirname, '..', 'bootstrap.js'), 'utf8');

// ---------------------------------------------------------------- mock 数据
const libraries = {
	1: { id: 1, name: '我的文库', isGroup: false },
	2: { id: 2, name: '课题组共享库', isGroup: true },
};

const collections = {
	10: { id: 10, name: '超导理论', libraryID: 1, parentID: false },
	11: { id: 11, name: 'NbC12', libraryID: 1, parentID: 10 },
	12: { id: 12, name: '能带结构', libraryID: 1, parentID: 11 },
	13: { id: 13, name: '超导计算', libraryID: 1, parentID: 10 },
	20: { id: 20, name: '顶刊精读', libraryID: 2, parentID: false },
	91: { id: 91, name: '环A', libraryID: 1, parentID: 92 },
	92: { id: 92, name: '环B', libraryID: 1, parentID: 91 },
};

const items = {
	101: { id: 101, getField: (f) => (f === 'title' ? 'Altermagnetism in RuO2' : '') },
	102: { id: 102, getField: (f) => (f === 'title' ? 'Strain Control of Spin Splitting in Altermagnets With Very Long Title Over Thirty Two Chars' : '') },
	201: { id: 201, getField: (f) => (f === 'title' ? 'Orbital Chern Number Theory' : '') },
};

const Zotero = {
	Collections: { get: (id) => collections[id] || null },
	Libraries: { get: (id) => libraries[id] || null },
	Items: { get: (id) => items[id] || null },
	logError: (e) => { throw e; },
	debug: () => {},
	warn: () => {},
	version: '10.0.6',
	Promise: { delay: () => Promise.resolve() },
};

// ---------------------------------------------------------------- 极简 DOM
function makeDoc() {
	const makeEl = (tag) => ({
		tagName: tag.toUpperCase(),
		className: '',
		children: [],
		attributes: {},
		_text: '',
		get textContent() { return this._text; },
		set textContent(value) { this._text = value; this.children = []; },
		title: '',
		style: {},
		appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
		insertBefore(c) { return this.appendChild(c); },
		remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; },
		listeners: {},
		addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
		dispatch(type) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {} }); },
		getContext() { return { measureText: text => ({ width: Array.from(text).length * 10 }) }; },
		openPopup(anchor) { this.anchor = anchor; this.open = true; },
		hidePopup() { this.open = false; this.dispatch('popuphidden'); },
		removeEventListener() {},
		querySelector() { return null; },
		setAttribute(k, v) { this.attributes[k] = v; },
	});
	return { createElement: makeEl, createXULElement: makeEl, getElementById: () => null, documentElement: makeEl('html'), head: makeEl('head') };
}

const sandbox = {
	Zotero,
	Services: {},
	Components: {},
	console,
	Map,
	Set,
	Array,
	Promise,
	setTimeout: () => {},
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(bootstrapSrc, sandbox);

const ZCB = sandbox.ZCB;

// ---------------------------------------------------------------- 用例
let pass = 0, fail = 0;
function check(label, actual, expected) {
	const ok = actual === expected;
	ok ? pass++ : fail++;
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}` + (ok ? '' : `\n        got:      ${JSON.stringify(actual)}\n        expected: ${JSON.stringify(expected)}`));
}

check('ancestorChain 顶层', ZCB.ancestorChain(collections[10]).map(c => c.id).join(','), '10');
check('ancestorChain 三层', ZCB.ancestorChain(collections[12]).map(c => c.id).join(','), '10,11,12');
check('ancestorChain 跨文库顶层', ZCB.ancestorChain(collections[20]).map(c => c.id).join(','), '20');
check('pathString 三层', ZCB.pathString(collections[12]), '我的文库 › 超导理论 › NbC12 › 能带结构');
check('pathString 顶层', ZCB.pathString(collections[10]), '我的文库 › 超导理论');
check('pathString 群组库', ZCB.pathString(collections[20]), '课题组共享库 › 顶刊精读');
check('pathString null', ZCB.pathString(null), '');

// 渲染：选中第 3 层
const win = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: {
			getSelectedCollections: () => [collections[12]],
			selectCollection: () => {},
		},
	},
};
const bar = win.document.createElement('div');
ZCB.render(win, bar);
const texts = bar.children.map(c => c.textContent);
// 个人库「我的文库」不显示，所以只剩 3 级分类 + 2 个分隔符
check('渲染段数（个人库不含文库名）', texts.length, 5);
check('渲染内容（个人库不含文库名）', texts.join('|'), '超导理论|›|NbC12|›|能带结构');
check('当前段高亮', bar.children[4].className, 'zcb-crumb zcb-current');
check('父段可点击', bar.children[0].tagName, 'A');

// 群组库：文库名要保留
const winLib = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: {
			getSelectedCollections: () => [collections[20]],
			selectCollection: () => {},
		},
	},
};
const barLib = winLib.document.createElement('div');
ZCB.render(winLib, barLib);
check('群组库保留文库名', barLib.children.map(c => c.textContent).join('|'), '课题组共享库|›|顶刊精读');

// tooltip 仍给出完整路径（含个人库）
check('tooltip 含个人库', ZCB.pathString(collections[12]), '我的文库 › 超导理论 › NbC12 › 能带结构');

// 渲染：选中文库（非分类）
const win2 = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: { getSelectedCollections: () => [] },
		getSelectedLibraryIDs: () => [1],
	},
};
const bar2 = win2.document.createElement('div');
ZCB.render(win2, bar2);
check('选中文库时只显示文库', bar2.children.map(c => c.textContent).join('|'), '我的文库');

// 渲染：选中已保存的搜索
const win4 = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: {
			getSelectedCollections: () => [],
			getSelectedSearches: () => [{ id: 99, name: '我的精读' }],
		},
		getSelectedLibraryIDs: () => [1],
	},
};
const bar4 = win4.document.createElement('div');
ZCB.render(win4, bar4);
check('选中搜索时显示搜索名', bar4.children.map(c => c.textContent).join('|'), '我的精读');

// 渲染：无选中
const win3 = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: { getSelectedCollections: () => [] },
		getSelectedLibraryIDs: () => [],
	},
};
const bar3 = win3.document.createElement('div');
ZCB.render(win3, bar3);
check('无选中时仍保留固定高度', bar3.style.display, '');
check('无选中时路径为空', bar3.children.length, 0);

// 自适应面包屑：确定性文字测量与 DOM mock。
const widthOf = s => Array.from(s).length * 10;
const pathNames = ['Root', '完全隐藏的外部分类', '分类Aasdasda', 'Leaf'];
const layoutSegments = pathNames.map(name => ({ name }));
const layoutAt = width => ZCB.fitBreadcrumb(layoutSegments, width, widthOf);
const asText = result => result.visible.map(s => s.text).join('|');
check('宽侧栏完整显示，不产生溢出菜单', asText(layoutAt(450)), pathNames.join('|'));
check('宽侧栏无隐藏段', layoutAt(450).hidden.length, 0);
const narrow = layoutAt(180);
check('窄侧栏最外层完整显示', narrow.visible[0].text, 'Root');
check('窄侧栏当前分类完整显示', narrow.visible.at(-1).text, 'Leaf');
check('利用剩余空间显示长名称尾部', narrow.visible[1].text, '…da');
check('被完全与部分折叠的分类均收录于菜单', narrow.hidden.join(','), '1,2');
const expanded = layoutAt(240);
check('加宽时优先展开最近父级名称', expanded.visible[1].text.endsWith('asdasda'), true);
check('长单层名称前缀省略', asText(ZCB.fitBreadcrumb([{ name: '分类Aasdasda' }], 87, widthOf)), '…dasda');
check('单层部分折叠也在溢出菜单中', ZCB.fitBreadcrumb([{ name: '分类Aasdasda' }], 87, widthOf).hidden.join(','), '0');
check('Unicode 字素不被切断', ZCB.suffixLabel('前缀😀汉字', 30, widthOf), '…汉字');
check('超窄布局仍保留当前分类后缀', asText(layoutAt(57)), '…af');

// 枚举宽度，确保不超过实际可用空间、顺序正确、菜单恰好列出所有未完整显示的分类。
const fitsAll = Array.from({ length: 424 }, (_, i) => i + 27).every(width => {
	const { visible, hidden } = layoutAt(width);
	const cost = visible.reduce((sum, item, i) => sum + widthOf(item.text)
		+ (i ? (item.i - visible[i - 1].i > 1 ? 25 : 13) : 0), hidden.length ? 27 : 0);
	const correctOrder = visible.every((item, i) => i === 0 || item.i > visible[i - 1].i);
	const correctHidden = layoutSegments.every((s, i) =>
		hidden.includes(i) === !visible.some(item => item.i === i && item.text === s.name));
	return cost <= width && correctOrder && correctHidden;
});
check('424 个宽度：无溢出、路径顺序与菜单内容均正确', fitsAll, true);
check('固定高度、禁止换行与横向溢出', /#zcb-breadcrumb\s*\{[^}]*flex-wrap: nowrap;[^}]*height: 30px;[^}]*min-height: 30px;[^}]*max-height: 30px;[^}]*overflow: hidden;/s.test(ZCB.STYLE), true);

// 实际渲染路径、ResizeObserver、溢出菜单点击与销毁。
collections[30] = { id: 30, name: pathNames[0], libraryID: 1, parentID: false };
for (let i = 1; i < pathNames.length; i++)
	collections[30 + i] = { id: 30 + i, name: pathNames[i], libraryID: 1, parentID: 29 + i };

let selectedLayout = collections[33], collectionReads = 0, clickedId = null, observer;
const layoutWin = {
	document: makeDoc(),
	ZoteroPane: { collectionsView: {
		getSelectedCollections() { collectionReads++; return selectedLayout ? [selectedLayout] : []; },
		selectCollection(id) { clickedId = id; },
	} },
	ResizeObserver: class {
		constructor(cb) { this.cb = cb; observer = this; }
		observe(target) { this.target = target; }
		disconnect() { this.disconnected = true; }
	},
};
const layoutBar = layoutWin.document.createElement('div');
layoutWin.document.documentElement.appendChild(layoutBar);
layoutBar.clientWidth = 196;
ZCB.render(layoutWin, layoutBar);
const moreButton = layoutBar.children[0];
check('窄侧栏左侧有溢出按钮', moreButton.className, 'zcb-overflow');
check('实际渲染中间缺失标记', layoutBar.children.some(c => c.textContent === '›…›'), true);
check('实际渲染保留长名称末尾', layoutBar.children.some(c => c.className === 'zcb-crumb' && c.textContent.startsWith('…')), true);
moreButton.dispatch('click');
const layoutState = ZCB._breadcrumbStates.get(layoutBar);
const menu = layoutState.popup;
check('原生菜单独立于路径栏和分类树', layoutState.popupSet.parentNode, layoutWin.document.documentElement);
check('菜单含完整隐藏和部分折叠名称', menu.children.map(c => c.attributes.label).join('|'), pathNames.slice(1, 3).join('|'));
check('菜单打开并锚定左侧按钮', menu.open && menu.anchor === moreButton, true);
menu.children[1].dispatch('command');
check('点击部分折叠分类跳转原分类 ID', clickedId, 32);
check('菜单跳转后关闭', menu.open, false);
moreButton.dispatch('click');
layoutBar.clientWidth = 500;
observer.cb();
check('拖宽侧栏后恢复完整路径', layoutBar.children.map(c => c.textContent).join('|'), pathNames.join('|›|'));
check('侧栏重排不重新读取 Zotero 分类或触发历史', collectionReads, 1);
check('拖宽时旧菜单关闭', menu.open, false);
selectedLayout = null;
ZCB.render(layoutWin, layoutBar);
check('深层切换到无选中仍保留固定栏', layoutBar.style.display, '');
check('切换无选中后无旧路径', layoutBar.children.length, 0);
ZCB.destroyBreadcrumb(layoutWin, layoutBar);
check('停用时断开 ResizeObserver', observer.disconnected, true);
check('停用时移除路径栏和原生菜单', layoutWin.document.documentElement.children.length, 0);
check('停用时移除布局状态', ZCB._breadcrumbStates.has(layoutBar), false);
observer.cb();
check('销毁后迟到的 ResizeObserver 不重排', layoutBar.children.length, 0);

// 环路保护：父子成环不死循环
check('ancestorChain 环路保护', ZCB.ancestorChain(collections[91]).map(c => c.id).join(','), '92,91');

// 特殊节点（回收站）不误显示文库名
const winTrash = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: { getSelectedCollections: () => [] },
		getCollectionTreeRows: () => [{ isLibrary: () => false, getName: () => '回收站' }],
		getSelectedLibraryIDs: () => [1],
	},
};
const barTrash = winTrash.document.createElement('div');
ZCB.render(winTrash, barTrash);
check('回收站显示节点名而非文库名', barTrash.children.map(c => c.textContent).join('|'), '回收站');
check('回收站样式为 current', barTrash.children[0].className, 'zcb-crumb zcb-current');

// 群组库段支持点击跳转
let jumpedLibId = null;
const winGroupClick = {
	document: makeDoc(),
	ZoteroPane: {
		collectionsView: {
			getSelectedCollections: () => [collections[20]],
			selectCollection: () => {},
			selectLibrary: (id) => { jumpedLibId = id; },
		},
	},
};
const clickHandlers = [];
const origCreate = winGroupClick.document.createElement;
winGroupClick.document.createElement = (tag) => {
	const el = origCreate(tag);
	el.addEventListener = (ev, fn) => { if (ev === 'click') clickHandlers.push({ el, fn }); };
	return el;
};
const barGroup = winGroupClick.document.createElement('div');
ZCB.render(winGroupClick, barGroup);
check('群组库段可点击', barGroup.children[0].tagName, 'A');
clickHandlers[0].fn({ preventDefault() {}, stopPropagation() {} });
check('群组库点击调用 selectLibrary', jumpedLibId, 2);

// shutdown 后中止挂起初始化
sandbox.ZCB._stopped = true;
sandbox.ZCB.init(win);
check('shutdown 后 init 不再注入', sandbox.ZCB._states.has(win), false);
sandbox.ZCB._stopped = false;

// ============================================================================
// 视图与条目浏览历史（前进 / 后退）测试
// ============================================================================

function makeFakeClock() {
	let nextId = 1;
	const timers = new Map();
	return {
		setTimer(fn) {
			const id = nextId++;
			timers.set(id, fn);
			return id;
		},
		clearTimer(id) {
			timers.delete(id);
		},
		flushAll() {
			for (const [id, fn] of Array.from(timers.entries())) {
				timers.delete(id);
				fn();
			}
		},
		pendingCount() {
			return timers.size;
		},
	};
}

// 1. 跨分类跳转 + 新视图首次选中条目就地补全（不产生空选中僵尸历史）
{
	const h = ZCB.createHistory();
	h.recordViewChange({ viewID: 'C10', label: '超导理论', itemIDs: [101] });
	h.recordViewChange({ viewID: 'C11', label: 'NbC12', itemIDs: [] });
	h.recordItemChange({ viewID: 'C11', label: '', itemIDs: [201] });

	check('跨分类后新视图就地补全，总计 2 条', h.size(), 2);
	check('跨分类后可后退', h.canGoBack(), true);
	check('跨分类后不可前进', h.canGoForward(), false);

	const back = h.step(-1);
	check('一次后退直回旧分类', back.viewID, 'C10');
	check('一次后退恢复旧条目', back.itemIDs.join(','), '101');
	check('后退后可前进', h.canGoForward(), true);

	const fwd = h.step(1);
	check('前进回到新分类', fwd.viewID, 'C11');
	check('前进恢复新条目', fwd.itemIDs.join(','), '201');
}

// 2. O(1) 全选与大批量多选守门（绝不调用 getSelectedItems）
{
	let getSelectedCalls = 0;
	const makeItemsView = (selCount, rowCount, ids) => ({
		selection: { count: selCount },
		rowCount,
		getSelectedItems() {
			getSelectedCalls++;
			return ids;
		},
	});

	// 全选 500 篇：O(1) 跳过，不调用 getSelectedItems
	const fullSel = ZCB.readSelectedItemIDs(makeItemsView(500, 500, []));
	check('全选 500 篇直接跳过', fullSel.skipped, true);
	check('全选不调用 getSelectedItems', getSelectedCalls, 0);

	// 批量多选超过上限（25 > 20）：O(1) 跳过，不调用 getSelectedItems
	const bulkSel = ZCB.readSelectedItemIDs(makeItemsView(25, 100, []));
	check('超过 20 条多选直接跳过', bulkSel.skipped, true);
	check('超大批量多选不调用 getSelectedItems', getSelectedCalls, 0);

	// 未选中：O(1) 返回空，不调用 getSelectedItems
	const emptySel = ZCB.readSelectedItemIDs(makeItemsView(0, 50, []));
	check('未选中返回空数组', emptySel.itemIDs.length, 0);
	check('未选中不调用 getSelectedItems', getSelectedCalls, 0);

	// 只有 1 篇文献的分类：单选那 1 篇不能误判为全选
	const singleRow = ZCB.readSelectedItemIDs(makeItemsView(1, 1, [101]));
	check('单条目分类选中 1 篇不误判为全选', singleRow.skipped, false);
	check('单条目分类正常拿到 itemID', singleRow.itemIDs.join(','), '101');
	check('正常单选调用 1 次 getSelectedItems', getSelectedCalls, 1);
}

// 3. 长按方向键热路径零开销验证（通过真实 inject 端到端测试）
{
	const clock = makeFakeClock();
	let treeRowsCalls = 0;
	let getSelectedCalls = 0;
	let pathStringCalls = 0;
	const origPathString = ZCB.pathString;
	ZCB.pathString = function (...args) {
		pathStringCalls++;
		return origPathString.apply(this, args);
	};

	let currentItemID = 101;
	let currentSelCount = 1;
	let currentRowCount = 50;
	const colListeners = [];
	const itemListeners = [];

	const makeRichDoc = () => {
		const byId = new Map();
		const makeEl = (tag) => ({
			tagName: tag.toUpperCase(),
			id: '',
			className: '',
			children: [],
			parentNode: null,
			attributes: {},
			textContent: '',
			title: '',
			disabled: false,
			style: {},
			appendChild(c) { c.parentNode = this; this.children.push(c); if (c.id) byId.set(c.id, c); return c; },
			insertBefore(c, ref) {
				c.parentNode = this;
				const idx = ref ? this.children.indexOf(ref) : -1;
				if (idx >= 0) this.children.splice(idx, 0, c);
				else this.children.push(c);
				if (c.id) byId.set(c.id, c);
				return c;
			},
			remove() {
				if (this.parentNode) {
					const i = this.parentNode.children.indexOf(this);
					if (i >= 0) this.parentNode.children.splice(i, 1);
				}
				if (this.id) byId.delete(this.id);
			},
			addEventListener() {},
			removeEventListener() {},
			querySelector(sel) { return this.children.find(c => c.tagName === sel.toUpperCase()) || null; },
			setAttribute(k, v) { this.attributes[k] = v; },
		});
		const doc = {
			createElement: makeEl,
			createElementNS: (_ns, tag) => makeEl(tag),
			getElementById: (id) => byId.get(id) || null,
			documentElement: makeEl('html'),
			head: makeEl('head'),
		};
		const pane = makeEl('vbox'); pane.id = 'zotero-collections-pane'; byId.set(pane.id, pane);
		const toolbar = makeEl('toolbar'); toolbar.id = 'zotero-toolbar-collection-tree'; pane.appendChild(toolbar);
		const hbox = makeEl('hbox'); hbox.id = 'zotero-collections-toolbar'; toolbar.appendChild(hbox);
		const addBtn = makeEl('toolbarbutton'); addBtn.id = 'zotero-tb-collection-add'; hbox.appendChild(addBtn);
		const spacer = makeEl('spacer'); hbox.appendChild(spacer);
		return doc;
	};

	const liveWin = {
		document: makeRichDoc(),
		setTimeout: (fn, ms) => clock.setTimer(fn, ms),
		clearTimeout: (id) => clock.clearTimer(id),
		ZoteroPane: {
			getCollectionTreeRows() {
				treeRowsCalls++;
				return [{ id: 'C10', isCollection: () => true, ref: collections[10], getName: () => '超导理论' }];
			},
			collectionsView: {
				getSelectedCollections: () => [collections[10]],
				onSelect: { addListener: (fn) => colListeners.push(fn), removeListener: () => {} },
			},
			itemsView: {
				get selection() { return { count: currentSelCount }; },
				get rowCount() { return currentRowCount; },
				getSelectedItems() {
					getSelectedCalls++;
					return [currentItemID];
				},
				onSelect: { addListener: (fn) => itemListeners.push(fn), removeListener: () => {} },
			},
		},
	};

	ZCB.inject(liveWin);
	// 归零初始化阶段计数，专注测长按期间开销
	treeRowsCalls = 0;
	getSelectedCalls = 0;
	pathStringCalls = 0;

	// 模拟长按方向键连续触发 20 次 onSelect
	for (let i = 1; i <= 20; i++) {
		currentItemID = 101 + i;
		itemListeners.forEach(fn => fn());
	}

	check('长按 20 次期间不调用 getCollectionTreeRows', treeRowsCalls, 0);
	check('长按 20 次期间不调用 getSelectedItems', getSelectedCalls, 0);
	check('长按 20 次期间不调用 pathString', pathStringCalls, 0);
	check('长按期间只保留 1 个活跃防抖定时器', clock.pendingCount(), 1);

	// 松手到期：只采集 1 次，且不调用 pathString
	clock.flushAll();
	check('松手后只调用 1 次 getSelectedItems', getSelectedCalls, 1);
	check('同分类松手后不重算分类路径（pathString 仅用于 tooltip 查最新名或 0 次）', treeRowsCalls, 1);
	const st = ZCB._states.get(liveWin);
	check('长按 20 条最终只新增 1 条历史（共 2 条）', st.history.size(), 2);
	check('历史栈顶为最终停靠条目 121', st.history.current().itemIDs.join(','), '121');

	// 再测试在当前分类按 Ctrl+A 全选：完全不生效、不入栈、不调用 getSelectedItems
	getSelectedCalls = 0;
	currentSelCount = 50;
	currentRowCount = 50;
	itemListeners.forEach(fn => fn());
	clock.flushAll();
	check('全选触发后不调用 getSelectedItems', getSelectedCalls, 0);
	check('全选不入栈（仍为 2 条）', st.history.size(), 2);
	check('全选后栈顶仍保留 121', st.history.current().itemIDs.join(','), '121');

	// 校验方案 C 按钮位置：紧挨 addBtn 后、原生 spacer 前，且带竖线分隔与折线 data-dir
	const hbox = liveWin.document.getElementById('zotero-collections-toolbar');
	check('方案 C 导航组紧挨新建分类右侧（index=1）', hbox.children[1].id, 'zcb-history-nav');
	check('方案 C 导航组在原生 spacer 左侧（index=2）', hbox.children[2].tagName, 'SPACER');
	check('方案 C 首节点为竖线分隔符', hbox.children[1].children[0].className, 'zcb-nav-sep');
	check('方案 C 后退按钮 data-dir=back', st.navUI.backBtn.attributes['data-dir'], 'back');
	check('方案 C 前进按钮 data-dir=forward', st.navUI.forwardBtn.attributes['data-dir'], 'forward');

	ZCB.destroy(liveWin);
	check('destroy 后卸载干净', liveWin.document.getElementById('zcb-history-nav'), null);
	ZCB.pathString = origPathString;
}

// 4. 同分类切条目跳路径重算（includeLabel: false）
{
	let pathCalls = 0;
	const origPath = ZCB.pathString;
	ZCB.pathString = function (...args) {
		pathCalls++;
		return origPath.apply(this, args);
	};
	const snapWin = {
		ZoteroPane: {
			getCollectionTreeRows: () => [{ id: 'C12', isCollection: () => true, ref: collections[12] }],
			collectionsView: {},
			itemsView: { selection: { count: 1 }, rowCount: 10, getSelectedItems: () => [101] },
		},
	};
	const snap = ZCB.captureSnapshot(snapWin, { includeLabel: false });
	check('includeLabel=false 跳过 pathString', pathCalls, 0);
	check('includeLabel=false 仍正确采集 viewID 与 itemIDs', `${snap.viewID}:${snap.itemIDs.join(',')}`, 'C12:101');
	ZCB.pathString = origPath;
}

// 5. 后退后新导航截断前进历史 + 同分类清空选中不压空记录 + 上限截断
{
	const h = ZCB.createHistory({ maxEntries: 3 });
	h.recordViewChange({ viewID: 'C10', itemIDs: [101] });
	h.recordViewChange({ viewID: 'C11', itemIDs: [102] });
	h.recordViewChange({ viewID: 'C12', itemIDs: [201] });
	h.step(-1); // 在 C11
	h.recordViewChange({ viewID: 'C13', itemIDs: [201] });
	check('新分支截断旧前进历史', h.canGoForward(), false);
	check('当前在 C13', h.current().viewID, 'C13');

	h.recordItemChange({ viewID: 'C13', itemIDs: [] });
	check('同分类清空选中不压入空记录', h.current().itemIDs.join(','), '201');

	h.recordViewChange({ viewID: 'L1', itemIDs: [] });
	check('超过 maxEntries=3 时截断最早记录', h.size(), 3);
	check('保留最近 3 条', h.snapshot().entries.map(e => e.viewID).join(','), 'C11,C13,L1');
}

// 6. Tooltip 格式化（动态分类路径 + 条目标题截断）
check(
	'tooltip 显示路径与条目标题',
	ZCB.formatHistoryTooltip('后退', { viewID: 'C11', label: 'old', itemIDs: [101] }),
	'后退：我的文库 › 超导理论 › NbC12 · Altermagnetism in RuO2'
);
check(
	'tooltip 长标题截断到 32 字符',
	ZCB.formatHistoryTooltip('前进', { viewID: 'C10', label: '', itemIDs: [102] }),
	'前进：我的文库 › 超导理论 · Strain Control of Spin Splitting…'
);

// 7. 异步回放（含跨分类、同分类、删除分类自动跳过）
(async () => {
	const oldRelease = ZCB.HISTORY_RELEASE_MS;
	ZCB.HISTORY_RELEASE_MS = 0;

	const ops = [];
	const deletedViews = new Set(['C11']);
	let activeViewID = 'C12';
	let activeItemIDs = [201];

	const navWin = {
		document: makeDoc(),
		ZoteroPane: {
			getCollectionTreeRows: () => [{ id: activeViewID, isCollection: () => false, getName: () => activeViewID }],
			collectionsView: {
				getSelectedCollections: () => [],
				async selectByID(id) {
					ops.push('view:' + id);
					if (deletedViews.has(id)) {
						return false;
					}
					activeViewID = id;
					return true;
				},
			},
			itemsView: {
				getSelectedItems: () => activeItemIDs.slice(),
				async waitForLoad() { ops.push('waitLoad'); },
				async selectItems(ids, noRecurse) {
					ops.push(`items:${ids.join(',')}:${noRecurse}`);
					activeItemIDs = ids.slice();
				},
			},
		},
	};

	const h = ZCB.createHistory();
	h.recordViewChange({ viewID: 'C10', label: 'A', itemIDs: [101] });
	h.recordViewChange({ viewID: 'C11', label: 'Deleted', itemIDs: [102] });
	h.recordViewChange({ viewID: 'C12', label: 'C', itemIDs: [201] });

	const navUI = ZCB.createHistoryNav(navWin);
	const navState = {
		bar: navWin.document.createElement('div'),
		navUI,
		history: h,
		navigating: false,
		navToken: 0,
		releaseTimer: null,
	};

	// 后退时 C11 已删，应自动跳过 C11 落到 C10 + 101
	const okBack = await ZCB.navigateHistory(navWin, navState, -1);
	check('后退自动跳过已删分类', okBack, true);
	check('后退最终落在 C10', activeViewID, 'C10');
	check('后退选中条目 101', activeItemIDs.join(','), '101');
	check('回放操作顺序（先查 C11 失败 → 再切 C10 → waitLoad → selectItems）', ops.join('|'), 'view:C11|view:C10|waitLoad|items:101:true');
	check('失效记录已从历史栈清理（剩 C10,C12）', h.snapshot().entries.map(e => e.viewID).join(','), 'C10,C12');

	// 再测试前进跳过已删分类：[C10, C99(已删), C12]，从 C10 前进应直达 C12
	ops.length = 0;
	deletedViews.add('C99');
	const h2 = ZCB.createHistory();
	h2.recordViewChange({ viewID: 'C10', itemIDs: [101] });
	h2.recordViewChange({ viewID: 'C99', itemIDs: [102] });
	h2.recordViewChange({ viewID: 'C12', itemIDs: [201] });
	h2.step(-1);
	h2.step(-1); // 回到 C10
	activeViewID = 'C10';
	activeItemIDs = [101];
	navState.history = h2;

	const okFwd = await ZCB.navigateHistory(navWin, navState, 1);
	check('前进自动跳过已删分类', okFwd, true);
	check('前进最终落在 C12', activeViewID, 'C12');
	check('前进选中条目 201', activeItemIDs.join(','), '201');
	check('前进失效清理后剩 C10,C12 且 index=1', `${h2.snapshot().entries.map(e => e.viewID).join(',')}:${h2.currentIndex()}`, 'C10,C12:1');

	// 同分类内后退不触发 selectByID / waitForLoad
	ops.length = 0;
	const h3 = ZCB.createHistory({ debounceMs: 0, setTimer: (fn) => { fn(); return 1; }, clearTimer: () => {} });
	h3.recordViewChange({ viewID: 'C12', itemIDs: [201] });
	h3.recordItemChange({ viewID: 'C12', itemIDs: [101] });
	activeViewID = 'C12';
	activeItemIDs = [101];
	navState.history = h3;

	const okSame = await ZCB.navigateHistory(navWin, navState, -1);
	check('同分类后退成功', okSame, true);
	check('同分类后退直接 selectItems 不重切视图', ops.join('|'), 'items:201:true');

	ZCB.HISTORY_RELEASE_MS = oldRelease;

	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})().catch((err) => {
	console.error(err);
	process.exit(1);
});
