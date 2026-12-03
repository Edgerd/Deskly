# 文本编辑（mods/notepad）前端重写说明 — App Store 风格

> 本文档记录 2026-11-28 的前端整体重写：除后端（持久化/序列化/编辑器内核）外，
> mods/notepad 的全部界面代码按 mods/app-store 的视觉语言重写，图标统一使用
> 项目内统一的 Phosphor 图标体系（src/javascripts/ui/phosphor-icons.js）。

## 1. 范围

| 层 | 文件 | 处理 |
|---|---|---|
| 后端（保留） | core/store.js、core/storage.js、core/serializer.js、core/editor-wysiwyg.js、core/editor-source.js、core/editor-split.js、core/dialog.js、core/shortcuts.js、core/dates.js | 未改动 |
| 前端（重写） | index.html、style.css、script.js、core/sidebar.js、core/tabs.js、core/search.js、features/toolbar-format.js、features/toolbar-view.js | 全部重写 |
| 前端（新增） | features/icons.js、features/folder-sidebar.js | 新增 |

## 2. 界面结构（对齐 App Store 应用）

```
.np-window                     ← 窗口外壳（.window + .np-window，min 760×480，radius 12px）
├─ nav.np-sidebar              ← 214px 玻璃侧栏（blur(var(--surface-blur-3)) saturate(...)）
│   ├─ .np-titlebar             ← 红绿灯槽位（38px）
│   ├─ .np-search               ← 药丸搜索框（28px / radius 7px），过滤笔记列表
│   ├─ .np-sidehead             ← 「文件夹」小标题
│   ├─ .np-folder-list          ← 4 个分组：全部备忘录 / 最近编辑 / 未命名 / 已保存（带计数）
│   └─ .np-sidebtn.btn-new-note ← 底部「新建备忘录」
├─ .np-edge                    ← 1px 分隔缝
├─ section.np-list             ← 240px 笔记列表（标题 + 计数 + 卡片行）
└─ section.np-content          ← 工具条 52px + 编辑区 + 状态条 26px
```

## 3. 设计令牌

- 全部令牌收在 `--np-*` 前缀下，浅色/深色各一套（`html[data-theme="dark"]` 覆盖）。
- 与 App Store 应用对齐的档位：`--np-content-bg`、`--np-sidebar-glass`、`--np-list-bg`、
  `--np-card-bg`、`--np-row-divider`、`--np-hover`、`--np-control-bg`、`--np-field-bg` 等。
- 只消费内核写在 `<html>` 上的 `--accent` / `--accent-rgb` / `--surface-*`。
- 亚克力禁忌：带 `backdrop-filter` 的元素不加 `transform` / `will-change: transform`。

## 4. 图标体系

- 统一入口 `src/javascripts/ui/phosphor-icons.js` 的 `iconEl(name,{size})`，
  资产在 `assets/ui/phosphor/*.svg`（Phosphor regular，`currentColor` 填充）。
- 尺寸遵循项目规则：侧栏/列表 16px、工具条 20px、空状态 24px。
- 本次新增图标资产 75 个（notebook、note-pencil、magnifying-glass、text-h-one/two/three、
  text-b、text-italic、text-strikethrough、quotes、list-bullets、list-numbers、table、
  sidebar-simple、columns、code、floppy-disk、caret-up/down、plus、x 等）。
- 图标由 `features/icons.js` 的 `injectIcons(root)` 在运行时注入，按钮本身不写死 SVG。

## 5. 功能保留（无删减）

OSFS 持久化与草稿、自动保存、撤销/重做栈、查找替换、三视图（所见即所得 / 源码 / 分栏）、
Markdown 与纯文本、标签页、全套快捷键、四语 i18n、多窗口、右键菜单删除、格式浮层、
分组筛选与侧栏搜索，全部保留。

## 6. 验证

- `node --check` 全部改动文件通过；
- `node dev/static-check.mjs` 退出码 0；
- `node --experimental-vm-modules dev/deep-check.mjs` 退出码 0（0 硬错误，1 条既有无关提示）；
- `npm run check` 68/68 通过；
- 无头 Chrome 端到端断言（`tmp/np-preview.html`，57 条）全部通过：骨架、图标注入、
  状态栏接线、列表排序、分组计数、侧栏折叠、分组筛选、侧栏搜索、格式浮层、菜单浮层、
  查找条开合、三视图切换、新建笔记、尺寸（侧栏 214px / 列表 240px / 工具条 52px / 编辑区 14px）、
  零 console 错误。
- 截图：`docs/文本编辑_AppStore风格_验证截图.png`。

## 7. 已知取舍

- 浮层（格式面板、菜单）通过 `openPopover` 搬到 body，scope 必须包含 `np-window`，
  否则 `--np-*` 令牌取不到；已在 script.js 两处 scope 中显式包含。
- 窄窗适配使用容器查询 `@container np`，需要 `.np-window` 上有
  `container-type: inline-size; container-name: np`（已加）。