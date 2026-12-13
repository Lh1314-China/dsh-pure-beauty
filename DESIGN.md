# 纯美 · 设计账（v0.1 开工）

插件包名：`dsh-pure-beauty`
左侧栏 id：`pure-beauty`（唯一入口），主面板 key：`pure-beauty`
工作目录：`plugins/dsh-pure-beauty`

## 边界（不越线）

- 不改渲染树：不移动、不替换宿主的 React 节点；只写**内联样式/属性/CSS 规则**，宿主重渲染时元素被换掉，下一轮扫描重新补。
- 不读别的插件源码猜位置：所有锚点来自宿主自己的 `data-slot` 与 class 名后缀（`_frame` / `_sidebarCol` / `_centerCol` / `_panelList` / `_footerActions`），匹配不到就自动退回原样（no-op），不半套。
- 只占一个 `sidebar.panellist` 入口；多页面用面板内 tab。
- 主题只用 `--dsw-alias-*` token（`cordis_inspect_query Theme` 列出的 14 个），字体/间距抄宿主。
- 全部可回滚：设置只存浏览器 localStorage；清空 = 删掉自己的 style 标签与根属性。

## 已知宿主契约（2026-12-12 从安装版源码核对）

- 三列 grid 在 `[class*="_frame"]`；侧栏 `[class*="_sidebarCol"]`（背景 `--dsw-specific-sidebar-fill`）；中央 `[class*="_centerCol"]`（无背景）。
- 面板列表容器 `nav[class*="_panelList"]`，直接子元素是 `button[class*="_panelRow"]` 或 `div._panelEntry`；行本身没有 id，`props.id` 在 fiber 里。
- 侧栏底部 `[class*="_footArea"]`，其下 `[class*="_footerActions"]`（`data-slot="sidebar.footer.action"` 的父级）。
- Settings 座 `data-slot="sidebar.settings"`，`sidebar.settings` 的 `children` 表里有 `settings.section`（不碰它：会带下所有插件的设置页）。
- 品牌位：`sidebar.brand.mark` / `sidebar.brand.name` 是 single slot，可换。
- `main` 是 keyed slot，key 与 `sidebar.panellist` 的 id 对应。

## 功能分步

v0.1（已完成）：一个入口 + 面板；壁纸上传（canvas 缩放/编码）、模糊/暗化/侧栏透度/面板不透明度、恢复默认。
v0.2（已完成）：侧栏 tab（拖拽 + ↑↓ + 保存/重新读取/重置排序）、每个入口换图标（方形居中裁剪）、面板形象·立绘（上传/大小/不透明度/左右）。
v0.3（已完成）：主题页（强调色 6 预设 / 圆角 / 密度）；「各插件页渲染不一致」把半透明底改到共同祖辈 `_centerCol`；完整裁剪框（壁纸 16:9、图标 1:1，拖动取景 + 缩放 + 框外暗化）。
v0.5（进行中 · 学美学）：从参考皮肤（maid-atelier）提炼三点，不抄全图、保留看板娘——
- **左立绘（可选）**：`figure.leftSrc/leftAlpha/leftSize`，`_centerCol::before` 画左图；右边那张完全不动，不填就等于原设计。
- **深色侧栏**：`sidebarTone: light|dark`；dark 时 `_sidebarCol` 用 `color-mix(#141a33 82%)`、内层 `_root`/`_panelList` 清背景、行文字 `#f3e9d8`。
- **金色描边**：`frame: none|gold`，`_frame` 加 inset 暖金 1px + 淡内光。
- **主区可全透**：`panelAlpha` 下限放到 0，<0.5 时自动加浅字阴影保读。
实测：深色侧栏刷新后生效（`shots/pure-beauty-14-dark-rail.png`），测试 30/30、自检 12/12。
**坑**：`_sidebarCol` 的内层 `_root` 有自己背景，要 `background: transparent` 才透（和 `_centerCol` 同一个陷阱）。

v0.4（已完成）：插件页卡片图标——`pageIcons` 独立一套 key（按插件页标题存），面板「侧栏」tab 新增「插件页图标」卡片：读取当前页（扫 `_cardMain` 的 `_cardTitle`）→ 逐项换图（复用 CropDialog 方形裁剪）/ 还原。`applyPluginPageIcons` 优先 `pageIcons[title]`，其次 `icons`。DOM 契约见 powang #212。
实测（2026-12-12）：点「读取当前页」→ 8 秒内切到插件页 → 切回纯美 → 侧栏 tab，列表读到 6 条（子智能体/网页搜索与获取/Agent 循环/电脑操控/终端/语音输入），截图 `shots/pure-beauty-12-page-icons.png`。两个坑的修法：8 秒轮询捕手（切走 DOM 会拆）+ 模块级 `pageTitleCache`（切走组件会卸载）。
已知限制：默认位置（纯美固定在第 2 位，用户侧用「启用排序 + 保存」自调）。

## 踩过的坑（给以后的自己）

- **apply 里一个 effect 抛错会阻断后面的 slot 注册**：表现是「入口消失但壁纸还在」。修法：每个 `ctx.effect` 用 `guard(label, fn)` 包 try/catch，错误记进 `window.__pureBeautyErrors`。
- **「自检」按钮是定位神器**：遍历 centerCol/sidebarCol 子树报非 `rgba(0,0,0,0)` 背景的类名 + 面板列表行标签与 order 值。先看数据再改代码，别猜。
- **CSS order 必须 `setProperty('order', n, 'important')`**：普通 `style.order` 会被 React 重渲染清掉。
- **行身份用 fiber 的 `props.id`**（`'p:' + id`），显示文案会变；旧格式 `~label` 只在没有同 label 的 `p:` 记录时才保留。
- **`applyOrder` 必须复用 `liveRows` 的结果**：编辑器和应用各算一套必然差一位。
- **注册 `order: 9999` 让新插件落在侧栏末尾**：宿主按 order 升序排，但既有插件 order 值很大，给 12 会插到第 2。
- CSS 层只用 `html[data-dsh-pure-beauty]` 前缀，卸载时删 style + 属性即可完全回滚。


## 回滚

1. 面板里「恢复默认」→ 自写键清空、CSS 标签移除。
2. 禁用插件（`plugin_manager set_plugin` 或 profile 里去掉 bundle）→ 重启后一切还原。
3. profile 里的改动只有 `package.json` 的 link + bundles 两项，备份位于 `backups/`。
