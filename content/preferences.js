/* Collection Nav — Zotero 首选项面板。设置即时生效，无需保存或重启。 */
(function () {
	const ROOT = 'zcb-preferences';
	let observer;

	function init(root) {
		if (root.hasAttribute('data-zcb-initialized')) return;
		root.setAttribute('data-zcb-initialized', '1');
		const radios = Array.from(root.querySelectorAll('input[name="zcb-display-mode"]'));
		const delay = root.querySelector('#zcb-hover-delay');
		const status = root.querySelector('.zcb-settings-status');

		function sync() {
			const api = Zotero.CollectionNav;
			if (!api) {
				radios.forEach(r => { r.disabled = true; });
				delay.disabled = true;
				status.textContent = '导航栏尚未初始化，请稍后重新打开此设置。';
				return;
			}
			const settings = api.getSettings();
			radios.forEach(r => {
				r.disabled = false;
				r.checked = r.value === settings.mode;
			});
			delay.value = String(settings.delay);
			delay.disabled = settings.mode !== 'hover';
		}

		root.addEventListener('change', event => {
			const target = event.target;
			try {
				const api = Zotero.CollectionNav;
				if (!api) throw new Error('插件未初始化');
				if (radios.includes(target) && target.checked) {
					api.setSettings({ mode: target.value });
				}
				else if (target === delay) {
					api.setSettings({ delay: Number(delay.value) });
				}
				else return;
				status.textContent = '';
			}
			catch (e) {
				status.textContent = '设置未能保存，请重试。';
				Zotero.logError(e);
			}
			sync();
		});
		sync();
	}

	function tryInit() {
		const root = document.getElementById(ROOT);
		if (!root) return false;
		observer?.disconnect();
		init(root);
		return true;
	}
	if (!tryInit()) {
		observer = new MutationObserver(tryInit);
		observer.observe(document, { childList: true, subtree: true });
		window.addEventListener('unload', () => observer.disconnect(), { once: true });
	}
})();
