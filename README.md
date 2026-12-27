# Zotero 分类导航栏

[![Zotero Plugins grade](https://zoteroplugins.org/badge/zotero-collection-nav.svg)](https://zoteroplugins.org/p/zotero-collection-nav)

在 Zotero 左侧收藏夹栏顶部显示当前分类的**完整层级路径**，解决深层嵌套后「不知道自己在哪一层、父分类是谁」的问题。

<p align="center">
  <img src="assets/preview.png" alt="Zotero 分类导航栏效果预览" width="720" />
</p>

兼容 Zotero 7 – 11（Windows / macOS）。

## 功能

- **前进 / 后退历史**：在左侧收藏夹工具栏新增后退 / 前进按钮，记住跨分类切换与同分类内的条目定位（最多 100 条），返回原视图时自动滚回并高亮原选中条目；长按方向键快速浏览自动防抖合并，全选时自动跳过不影响流畅度
- **定位当前分类**：前进 / 后退按钮右侧新增准星定位按钮，点击即可将左侧分类树滚动到当前打开的分类并居中显示（父级被折叠时自动展开），不改动当前选中条目也不污染浏览历史
- **逐级跳转**：点击路径中任意父分类（或群组库）直接跳转，不用往回翻树
- **自适应单行路径**：固定导航条高度，从最外层分类开始依次完整显示，利用剩余空间显示下一层长名称的尾部，切换分类时分类树位置保持稳定
- **悬停展开（默认）**：鼠标悬停导航条时，完整路径在与侧栏等宽的浮层中向下展开；鼠标移出后收起，不推动分类树
- **单行折叠菜单**：点击左侧「···」查看并跳转所有未完整显示的层级；可在 Zotero 设置 → Collection Nav 切换显示方式及悬停展开延迟，即时生效
- **悬停查看**：鼠标悬停收藏夹树里任意分类，tooltip 显示完整路径
- **简洁前缀**：个人库自动省略「我的文库」前缀，群组库保留；悬停提示始终显示完整路径
- **零侵入**：不修改 Zotero 自身文件，不写入任何用户数据，停用或卸载即完全还原

## 安装

1. 从 [Releases](https://github.com/informalgit/zotero-collection-nav/releases/latest) 下载最新的 `.xpi`
2. 打开 Zotero → `工具` → `插件` → 拖入 `.xpi`（或点击右上角齿轮 → **Install Add-on From File...**）
3. 重启 Zotero

> **macOS**：菜单路径为 `Tools` → `Add-ons`；若 Safari 下载后自动补了 `.zip` 后缀，去掉 `.zip` 即可。

## License

[MIT](LICENSE)
