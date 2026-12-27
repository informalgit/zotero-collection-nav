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
		dispatch(type, event = {}) { for (const fn of [...(this.listeners[type] || [])]) fn({ target: this, preventDefault() {}, stopPropagation() {}, ...event }); },
		getContext() { return { measureText: text => ({ width: Array.from(text).length * 10 }) }; },
		openPopup(anchor, position) { this.anchor = anchor; this.position = position; this.open = true; },
		hidePopup() { this.open = false; this.dispatch('popuphidden'); },
		removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); },
		querySelector() { return null; },
		contains(node) { return this === node || this.children.some(c => c.contains(node)); },
		setAttribute(k, v) { this.attributes[k] = v; },
	});
	const docEvents = makeEl('document');
	return { createElement: makeEl, createXULElement: makeEl, getElementById: () => null, documentElement: makeEl('html'), head: makeEl('head'),
		addEventListener: docEvents.addEventListener.bind(docEvents), removeEventListener: docEvents.removeEventListener.bind(docEvents),
		dispatch: docEvents.dispatch.bind(docEvents), listeners: docEvents.listeners };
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

// 新的省略算法：从最外层连续展开，不给当前分类强行预留空间。
const widthOf = s => Array.from(s).length * 10;
const pathNames = ['Root', '原始计算', '分类Aasdasda', 'Leaf'];
const layoutSegments = pathNames.map(name => ({ name }));
const layoutAt = (width, mode = 'hover') => ZCB.fitBreadcrumb(layoutSegments, width, widthOf, mode);
const asText = result => result.visible.map(s => s.text).join('|');
check('宽侧栏完整显示', asText(layoutAt(450)), pathNames.join('|'));
check('宽侧栏不显示展开按钮', layoutAt(450).trigger, null);
const narrow = layoutAt(180);
check('最外层分类完整显示', narrow.visible[0].text, 'Root');
check('优先保留第二层而不是末层', narrow.visible[1].text, '原始计算');
check('剩余宽度用于下一分类名称后缀', narrow.visible[2].text, '…asda');
check('部分与完全隐藏的分类均被记录', narrow.hidden.join(','), '2,3');
check('悬停模式不牺牲完整分类以放置指示器', asText(layoutAt(93)), 'Root|原始计算');
check('极窄栏优先保留顶层分类', asText(layoutAt(45)), 'Root');
check('最外层能放下时不省略它且不强行保留叶子', asText(layoutAt(57)), 'Root');
check('长单层名称前缀省略', asText(ZCB.fitBreadcrumb([{ name: '分类Aasdasda' }], 87, widthOf)), '…asdasda');
check('单层部分折叠也在隐藏层级中', ZCB.fitBreadcrumb([{ name: '分类Aasdasda' }], 87, widthOf).hidden.join(','), '0');
check('Unicode 字素不被切断', ZCB.suffixLabel('前缀😀汉字', 30, widthOf), '…汉字');

const widths = Array.from({ length: 424 }, (_, i) => i + 27);
for (const mode of ['hover', 'menu']) {
	const fitsAll = widths.every(width => {
		const { visible, hidden, trigger } = layoutAt(width, mode);
		const cost = visible.reduce((sum, item, i) => sum + widthOf(item.text) + (i ? 13 : 0),
			trigger === 'menu' ? 27 : trigger === 'hover' ? 15 : 0);
		const contiguous = visible.every((item, i) => item.i === i);
		const onlyLastPartial = visible.slice(0, -1).every(item => item.text === pathNames[item.i]);
		const correctHidden = layoutSegments.every((s, i) =>
			hidden.includes(i) === !visible.some(item => item.i === i && item.text === s.name));
		const rootFits = width - (trigger === 'menu' ? 27 : trigger === 'hover' ? 15 : 0) >= widthOf(pathNames[0]);
		return cost <= width && contiguous && onlyLastPartial && correctHidden
			&& (!rootFits || visible[0]?.text === pathNames[0]);
	});
	check(mode + '：424 种宽度，路径连续且外层优先，无溢出，隐藏索引正确', fitsAll, true);
}
check('固定高度、禁止换行与横向溢出', /#zcb-breadcrumb\s*\{[^}]*flex-wrap: nowrap;[^}]*height: 30px;[^}]*min-height: 30px;[^}]*max-height: 30px;[^}]*overflow: hidden;/s.test(ZCB.STYLE), true);

// 设置本地持久化及即时应用
const prefData = new Map(), prefWrites = [];
Zotero.Prefs = {
	get: key => prefData.get(key),
	set(key, value) { prefData.set(key, value); prefWrites.push([key, value]); },
};
ZCB.loadSettings();
check('新安装默认悬停展开', ZCB.getSettings().mode, 'hover');
check('默认展开延迟 150ms', ZCB.getSettings().delay, 150);
check('非法首选项安全回退', JSON.stringify(ZCB.normalizeSettings({ mode: 'unexpected', delay: -2 })), JSON.stringify({ mode: 'hover', delay: 150 }));
ZCB.setSettings({ mode: 'menu', delay: 300 });
check('模式持久化为 Zotero 本地 preference', prefData.get(ZCB.PREF_MODE), 'menu');
check('延迟持久化为整数', prefData.get(ZCB.PREF_DELAY), 300);
ZCB.setSettings({ mode: 'menu', delay: 300 });
check('不重复写入相同的首选项', prefWrites.length, 2);
ZCB.loadSettings();
check('重新载入时恢复用户模式和延迟', JSON.stringify(ZCB.getSettings()), JSON.stringify({ mode: 'menu', delay: 300 }));

collections[30] = { id: 30, name: pathNames[0], libraryID: 1, parentID: false };
for (let i = 1; i < pathNames.length; i++)
	collections[30 + i] = { id: 30 + i, name: pathNames[i], libraryID: 1, parentID: 29 + i };

let selectedLayout = collections[33], collectionReads = 0, clickedId = null, observer;
let timerID = 0;
const hoverTimers = new Map();
const tick = () => {
	for (const [id, { fn }] of Array.from(hoverTimers.entries())) {
		hoverTimers.delete(id);
		fn();
	}
};
const layoutWin = {
	document: makeDoc(),
	innerHeight: 700,
	ZoteroPane: { collectionsView: {
		getSelectedCollections() { collectionReads++; return selectedLayout ? [selectedLayout] : []; },
		selectCollection(id) { clickedId = id; },
	} },
	ResizeObserver: class {
		constructor(cb) { this.cb = cb; observer = this; }
		observe(target) { this.target = target; }
		disconnect() { this.disconnected = true; }
	},
	setTimeout(fn, ms) { hoverTimers.set(++timerID, { fn, ms }); return timerID; },
	clearTimeout(id) { hoverTimers.delete(id); },
};
const layoutBar = layoutWin.document.createElement('div');
layoutWin.document.documentElement.appendChild(layoutBar);
layoutBar.clientWidth = 220;
layoutBar.getBoundingClientRect = () => ({ width: layoutBar.clientWidth, top: 50 });
ZCB.render(layoutWin, layoutBar);
ZCB._states.set(layoutWin, { bar: layoutBar });

const moreButton = layoutBar.children[0];
check('菜单模式窄侧栏有左侧溢出按钮', moreButton.className, 'zcb-overflow');
check('实际渲染根优先完整显示', layoutBar.children[1].textContent, pathNames[0]);
check('实际渲染第二层未被叶子抢占', layoutBar.children[3].textContent, pathNames[1]);
check('实际渲染保留折叠名称尾部', layoutBar.children.some(c => c.className === 'zcb-crumb' && c.textContent.startsWith('…')), true);
moreButton.dispatch('click');
const layoutState = ZCB._breadcrumbStates.get(layoutBar);
const menu = layoutState.popup;
check('原生菜单独立于路径栏和分类树', layoutState.popupSet.parentNode, layoutWin.document.documentElement);
check('菜单含部分折叠与所有后续层级全名', menu.children.map(c => c.attributes.label).join('|'), pathNames.slice(2).join('|'));
check('菜单打开并锚定左侧按钮', menu.open && menu.anchor === moreButton, true);
menu.children[0].dispatch('command');
check('点击部分折叠分类跳转原分类 ID', clickedId, 32);
check('菜单跳转后关闭', menu.open, false);

moreButton.dispatch('click');
ZCB.setSettings({ mode: 'hover' });
check('实时切换为悬停模式并关闭旧菜单', menu.open, false);
check('悬停模式不占用左侧按钮空间', layoutBar.children[0].textContent, 'Root');
check('切换模式不读取 Zotero 分类', collectionReads, 1);

layoutBar.dispatch('mouseenter');
check('进入导航栏采用用户设置的延迟', Array.from(hoverTimers.values())[0]?.ms, 300);
layoutBar.dispatch('mouseleave');
check('提前移出取消尚未展开的定时任务', hoverTimers.size, 0);
layoutBar.dispatch('mouseenter');
tick();
const panel = layoutState.hoverPanel;
check('悬停时展开原生浮层', panel.open, true);
check('浮层宽度等于侧栏', panel.style.width, '220px');
check('浮层以覆盖模式锚定路径栏', panel.position, 'overlap');
check('浮层独立绘制且复用 popupset', panel.parentNode, layoutState.popupSet);
check('完整路径每一级都在浮层中显示', layoutState.hoverBody.children.filter(c => c.className !== 'zcb-sep').map(c => c.textContent).join('|'), pathNames.join('|'));
check('原生浮层禁止自动抢焦点', panel.attributes.noautofocus, 'true');
check('展开时树上方路径栏未加高或隐藏', layoutBar.style.display, '');
layoutBar.dispatch('mouseleave');
panel.dispatch('mouseenter');
tick();
check('从导航栏移到浮层不闪退', panel.open, true);
panel.dispatch('mouseleave');
check('离开浮层使用收起宽限时间', Array.from(hoverTimers.values())[0]?.ms, 170);
tick();
check('离开导航栏和浮层后收起', panel.open, false);

ZCB.setSettings({ delay: 0 });
layoutBar.dispatch('mouseenter');
check('立即模式无需等待定时器', panel.open && hoverTimers.size === 0, true);
clickedId = null;
layoutState.hoverBody.children[2].dispatch('click');
check('浮层父分类可直接跳转', clickedId, 31);
check('点击浮层路径立即关闭', panel.open, false);
layoutBar.dispatch('mouseenter');
check('重复进入后可再次展开', panel.open, true);
layoutWin.document.dispatch('mousedown', { target: layoutState.hoverBody.children[0] });
check('点击展开面板内不会误判为外部点击', panel.open, true);
layoutWin.document.dispatch('keydown', { key: 'Escape' });
check('Esc 可关闭展开浮层', panel.open, false);
layoutBar.dispatch('mouseenter');
layoutWin.document.dispatch('mousedown', { target: layoutWin.document.documentElement });
check('点击面板之外关闭且不拦截导航操作', panel.open, false);
check('浮层关闭清理全局临时监听', layoutWin.document.listeners.mousedown.length + layoutWin.document.listeners.keydown.length, 0);
layoutBar.dispatch('mouseenter');
layoutBar.clientWidth = 500;
observer.cb();
check('拖宽侧栏后恢复完整路径', layoutBar.children.map(c => c.textContent).join('|'), pathNames.join('|›|'));
check('拖宽关闭浮层', panel.open, false);
check('设置和尺寸变化均不重新读取分类或历史', collectionReads, 1);
selectedLayout = null;
ZCB.render(layoutWin, layoutBar);
check('深层切换到无选中仍保留固定栏', layoutBar.style.display, '');
check('切换无选中无旧路径', layoutBar.children.length, 0);

selectedLayout = collections[33];
layoutBar.clientWidth = 220;
ZCB.render(layoutWin, layoutBar);
ZCB.setSettings({ delay: 150 });
layoutBar.dispatch('mouseenter');
check('待展开时存在可取消的定时器', hoverTimers.size, 1);
ZCB.destroyBreadcrumb(layoutWin, layoutBar);
ZCB._states.delete(layoutWin);
check('停用时断开 ResizeObserver', observer.disconnected, true);
check('停用时取消所有悬停计时器', hoverTimers.size, 0);
check('停用时移除路径栏和全部原生浮层', layoutWin.document.documentElement.children.length, 0);
check('停用时注销路径栏悬停监听', layoutBar.listeners.mouseenter.length, 0);
check('停用时移除布局状态', ZCB._breadcrumbStates.has(layoutBar), false);
observer.cb();
check('销毁后迟到的 ResizeObserver 不重排', layoutWin.document.documentElement.children.length, 0);

// 设置页面脚本：用 DOM mock 验证绑定和禁用状态。
{
	const radioHover = { value: 'hover' }, radioMenu = { value: 'menu' }, select = {}, status = {};
	let change, initialized = false;
	const prefRoot = {
		hasAttribute: () => initialized,
		setAttribute: () => { initialized = true; },
		querySelectorAll: () => [radioHover, radioMenu],
		querySelector: sel => sel === '#zcb-hover-delay' ? select : status,
		addEventListener: (type, fn) => { change = fn; },
	};
	Zotero.CollectionNav = { getSettings: ZCB.getSettings, setSettings: ZCB.setSettings };
	vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'content/preferences.js'), 'utf8'), {
		Zotero, document: { getElementById: () => prefRoot }, window: {},
	});
	check('设置页反映当前悬停模式', radioHover.checked, true);
	check('悬停模式可选择展开延迟', select.disabled, false);
	radioMenu.checked = true;
	change({ target: radioMenu });
	check('从设置页直接切换菜单模式', ZCB.getSettings().mode, 'menu');
	check('菜单模式禁用展开延迟选项', select.disabled, true);
	radioHover.checked = true;
	change({ target: radioHover });
	select.value = '500';
	change({ target: select });
	check('通过设置页保存延迟', ZCB.getSettings().delay, 500);
	delete Zotero.CollectionNav;
	ZCB.setSettings({ mode: 'hover', delay: 150 });
}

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
	let registration, unregistered = [];
	Zotero.PreferencePanes = {
		async register(args) { registration = args; return 'collection-nav-pane'; },
		unregister(id) { unregistered.push(id); },
	};
	await ZCB.registerSettingsPane('test-id', 'resource://test/');
	check('原生设置页正确注册插件 ID', registration.pluginID, 'test-id');
	check('设置页文件与脚本指向插件包', registration.src, 'resource://test/content/preferences.xhtml');
	check('设置 API 仅暴露给当前插件', typeof Zotero.CollectionNav?.setSettings, 'function');
	ZCB.unregisterSettingsPane();
	check('停用时注销原生设置页', unregistered.join(','), 'collection-nav-pane');
	check('停用时清理设置 API', Zotero.CollectionNav, undefined);
	Zotero.PreferencePanes.register = async () => { ZCB._stopped = true; return 'late-pane'; };
	await ZCB.registerSettingsPane('test-id', 'resource://test/');
	check('注册期间停用会注销迟到的面板', unregistered.at(-1), 'late-pane');
	ZCB.unregisterSettingsPane();
	ZCB._stopped = false;
	delete Zotero.PreferencePanes;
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

	// 8. Zotero 11 多文库标签页（libraryView）与多主窗口隔离
	{
		const makeMultiTabWindow = () => {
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
				createXULElement: makeEl,
				getElementById: (id) => byId.get(id) || null,
				documentElement: makeEl('html'),
				head: makeEl('head'),
			};
			const makeLibraryView = (suffix, initialCol, initialItemID) => {
				let curCol = initialCol;
				let curItem = initialItemID;
				const colListeners = [];
				const itemListeners = [];
				const elements = new Map();
				const pane = makeEl('vbox'); pane.id = 'zotero-collections-pane' + suffix; byId.set(pane.id, pane); elements.set('zotero-collections-pane', pane);
				const toolbar = makeEl('toolbar'); toolbar.id = 'zotero-toolbar-collection-tree' + suffix; pane.appendChild(toolbar); elements.set('zotero-toolbar-collection-tree', toolbar);
				const hbox = makeEl('hbox'); hbox.id = 'zotero-collections-toolbar' + suffix; toolbar.appendChild(hbox); elements.set('zotero-collections-toolbar', hbox);
				const addBtn = makeEl('toolbarbutton'); addBtn.id = 'zotero-tb-collection-add' + suffix; hbox.appendChild(addBtn);
				const spacer = makeEl('spacer'); hbox.appendChild(spacer);
				const tree = makeEl('div'); tree.id = 'zotero-collections-tree' + suffix; pane.appendChild(tree); elements.set('zotero-collections-tree', tree);
				const lv = {
					_idSuffix: suffix,
					ownerDocument: doc,
					getElement: (baseID) => elements.get(baseID) || null,
					getCollectionTreeRows: () => [{ id: 'C' + curCol.id, isCollection: () => true, ref: curCol, getName: () => curCol.name }],
					collectionsView: {
						getSelectedCollections: () => [curCol],
						onSelect: { addListener: (fn) => colListeners.push(fn), removeListener: (fn) => { const i = colListeners.indexOf(fn); if (i >= 0) colListeners.splice(i, 1); } },
						async selectByID(id) {
							const num = Number(id.slice(1));
							if (collections[num]) { curCol = collections[num]; return true; }
							return false;
						},
					},
					itemsView: {
						get selection() { return { count: 1 }; },
						get rowCount() { return 5; },
						getSelectedItems: () => [curItem],
						onSelect: { addListener: (fn) => itemListeners.push(fn), removeListener: (fn) => { const i = itemListeners.indexOf(fn); if (i >= 0) itemListeners.splice(i, 1); } },
					},
					_selectCol(col) { curCol = col; colListeners.forEach(fn => fn()); },
				};
				return lv;
			};
			const win = {
				document: doc,
				setTimeout: () => 1,
				clearTimeout: () => {},
				ZoteroPane: { libraryViews: [] },
			};
			doc.defaultView = win;
			return { win, makeLibraryView };
		};

		const { win: w11, makeLibraryView } = makeMultiTabWindow();
		// onMainWindowLoad 时 libraryViews 为空，不应失败或挂坏状态
		await sandbox.onMainWindowLoad({ window: w11 });
		check('Zotero 11 onMainWindowLoad 空 libraryViews 不提前建状态', ZCB._states.size, 0);

		const lv1 = makeLibraryView('', collections[10], 101);
		const lv2 = makeLibraryView('-2', collections[12], 201);
		w11.ZoteroPane.libraryViews.push(lv1, lv2);

		await sandbox.onLibraryViewLoad({ window: w11, libraryView: lv1 });
		await sandbox.onLibraryViewLoad({ window: w11, libraryView: lv2 });

		const st1 = ZCB._states.get(lv1);
		const st2 = ZCB._states.get(lv2);
		check('多文库标签页分别建立独立 state', !!st1 && !!st2 && st1 !== st2, true);
		check('标签页 1 路径条保留主 ID 与 class', `${st1.bar.id}:${st1.bar.className}`, 'zcb-breadcrumb:zcb-breadcrumb');
		check('标签页 2 路径条带后缀 ID 与共用 class', `${st2.bar.id}:${st2.bar.className}`, 'zcb-breadcrumb-2:zcb-breadcrumb');
		check('标签页 2 导航组带后缀 ID 且未删掉标签页 1', `${!!w11.document.getElementById('zcb-history-nav')}:${!!w11.document.getElementById('zcb-history-nav-2')}`, 'true:true');
		check('标签页 1 与 2 各自渲染自身选中分类', `${st1.bar.children.map(c => c.textContent).join('')}|${st2.bar.children.map(c => c.textContent).join('')}`, '超导理论|超导理论›NbC12›能带结构');

		// 仅切换标签页 2 分类，不影响标签页 1 的历史与路径
		lv2._selectCol(collections[13]);
		check('标签页 2 切分类只更新自身历史', `${st1.history.size()}:${st2.history.size()}`, '1:2');
		check('标签页 1 路径条不受标签页 2 切换影响', st1.bar.children.map(c => c.textContent).join(''), '超导理论');

		// 关闭标签页 2：卸载自身节点但保留共享 #zcb-style 供标签页 1 使用
		await sandbox.onLibraryViewUnload({ window: w11, libraryView: lv2 });
		check('关闭标签页 2 后标签页 2 路径条已移除', w11.document.getElementById('zcb-breadcrumb-2'), null);
		check('关闭标签页 2 后标签页 1 路径条完好', !!w11.document.getElementById('zcb-breadcrumb'), true);
		check('关闭标签页 2 后共享样式仍保留', !!w11.document.getElementById('zcb-style'), true);

		// 关闭整个窗口：剩余标签页 1 与共享样式全部清干净
		await sandbox.onMainWindowUnload({ window: w11 });
		check('关闭窗口后所有状态清零', ZCB._states.size, 0);
		check('关闭窗口后共享样式一并移除', w11.document.getElementById('zcb-style'), null);
	}

	// 9. 定位当前分类按钮（图标结构、tooltip、居中滚动、折叠祖先自动展开还原、不污染历史）
	{
		const locateDoc = makeDoc();
		const locateWin = { document: locateDoc };
		const nav = ZCB.createHistoryNav(locateWin, '-t2');
		check('定位按钮紧跟在前进按钮之后', nav.container.children[3], nav.locateBtn);
		check('定位按钮带视图后缀 ID', nav.locateBtn.id, 'zcb-btn-locate-t2');
		check('定位按钮 data-dir=locate', nav.locateBtn.attributes['data-dir'], 'locate');
		const svg = nav.locateBtn.children[0];
		check('定位图标包含外圆 + 四向内指刻度（无中心点）', svg.children.map(c => c.tagName).join(','), 'CIRCLE,PATH');
		check('定位 tooltip 动态格式化最新路径', ZCB.formatLocateTooltip({ viewID: 'C12', label: 'old' }), '定位当前分类：我的文库 › 超导理论 › NbC12 › 能带结构');

		// 9a. 常规滚离场景：精确滚动到可视区域正中间（row=20, rowHeight=24, winHeight=200 => start=480 => offset=480-(200-24)/2=392）
		const scrolledOffsets = [];
		const normalHistory = ZCB.createHistory();
		normalHistory.recordViewChange({ viewID: 'C12', label: '能带结构', itemIDs: [101] });
		const normalNav = ZCB.createHistoryNav(locateWin);
		let selectCalls = 0;
		const normalView = {
			getRowIndexByID: (id) => (id === 'C12' ? 20 : false),
			selection: { focused: 20, select: () => { selectCalls++; } },
			tree: {
				_jsWindow: {
					_getItemPosition: (idx) => idx * 24,
					getWindowHeight: () => 200,
					scrollTo: (offset) => scrolledOffsets.push(offset),
				},
			},
		};
		const normalState = {
			libraryView: null,
			view: normalView,
			navUI: normalNav,
			history: normalHistory,
		};
		ZCB.updateHistoryButtons(locateWin, normalState);
		check('有当前视图时定位按钮启用', normalNav.locateBtn.disabled, false);
		check('有当前视图时定位按钮 tooltip 正确', normalNav.locateBtn.title, '定位当前分类：我的文库 › 超导理论 › NbC12 › 能带结构');

		const normalWin = {
			document: locateDoc,
			ZoteroPane: {
				getCollectionTreeRows: () => [{ id: 'C12', isCollection: () => true, ref: collections[12], getName: () => '能带结构' }],
				collectionsView: normalView,
			},
		};
		const located = await ZCB.locateCurrentCollection(normalWin, normalState);
		check('常规滚离定位返回 true', located, true);
		check('常规滚离精确居中滚动到 392px', scrolledOffsets.join(','), '392');
		check('常规滚离不触发重新选中也不污染历史', `${selectCalls}:${normalHistory.size()}`, '0:1');

		// 9b. 父分类被手动折叠场景：当前打开 C12，但树选中被 Zotero 收拢到父分类 C10 且 C12 不在行表中
		let expandedID = null;
		let visibleRows = new Map([['C10', 4]]);
		let silentSelectRow = null;
		let suppressedDuringSelect = null;
		let invalidated = 0;
		const collapsedScrolls = [];
		const collapsedHistory = ZCB.createHistory();
		collapsedHistory.recordViewChange({ viewID: 'C12', label: '能带结构', itemIDs: [101] });
		const collapsedView = {
			getRowIndexByID: (id) => (visibleRows.has(id) ? visibleRows.get(id) : false),
			async _expandToID(id) {
				expandedID = id;
				visibleRows.set('C11', 5);
				visibleRows.set('C12', 6);
				return 6;
			},
			selection: {
				selectEventsSuppressed: false,
				focused: 4,
				select(idx) {
					silentSelectRow = idx;
					suppressedDuringSelect = this.selectEventsSuppressed;
				},
			},
			tree: {
				invalidate: () => { invalidated++; },
				_jsWindow: {
					_getItemPosition: (idx) => idx * 24,
					getWindowHeight: () => 120,
					scrollTo: (offset) => collapsedScrolls.push(offset),
				},
			},
		};
		const collapsedWin = {
			document: locateDoc,
			ZoteroPane: {
				getCollectionTreeRows: () => [{ id: 'C10', isCollection: () => true, ref: collections[10], getName: () => '超导理论' }],
				collectionsView: collapsedView,
			},
		};
		const locatedCollapsed = await ZCB.locateCurrentCollection(collapsedWin, {
			libraryView: null,
			view: collapsedView,
			history: collapsedHistory,
		});
		check('折叠父分类场景定位成功', locatedCollapsed, true);
		check('折叠父分类场景自动展开 C12', expandedID, 'C12');
		check('折叠父分类场景静默还原高亮到行 6', `${silentSelectRow}:${suppressedDuringSelect}:${collapsedView.selection.selectEventsSuppressed}`, '6:true:false');
		check('折叠父分类场景刷新树绘制并居中滚动到 96px', `${invalidated}:${collapsedScrolls.join(',')}`, '1:96');
		check('折叠父分类场景不新增历史记录', collapsedHistory.size(), 1);

		// 9c. 无 _jsWindow 回退路径：调用 ensureRowIsVisible + scrollIntoView({ block: 'center' })
		let ensuredRow = null;
		let scrollIntoViewArg = null;
		const fallbackView = {
			ensureRowIsVisible: (idx) => { ensuredRow = idx; },
		};
		const fallbackTree = {
			querySelector: (sel) => (sel === '[id$="-row-15"]' ? { scrollIntoView: (arg) => { scrollIntoViewArg = arg; } } : null),
		};
		ZCB.scrollCollectionRowToCenter(fallbackView, 15, fallbackTree);
		check('回退路径调用 ensureRowIsVisible(15)', ensuredRow, 15);
		check('回退路径调用 scrollIntoView(center)', scrollIntoViewArg?.block, 'center');
	}

	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})().catch((err) => {
	console.error(err);
	process.exit(1);
});
