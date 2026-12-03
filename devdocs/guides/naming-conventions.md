# 项目命名规范

本规范适用于本项目的**代码文件与文件夹**命名，用于统一风格、减少歧义。资源文件（图片/字体/音视频等）另有规则，见 `materials/README.md`。

## 统一标准：kebab-case

- 代码文件与目录一律使用 **kebab-case**：全小写字母、数字，单词之间用连字符 `-` 分隔。
  - 例：`datetime-popover.js`、`context-menu.js`、`app-store/`、`system-settings/`
- 文件扩展名保持原样（`.js` / `.mjs` / `.css` / `.scss` / `.html` / `.json` 等）。
- 当前统计：代码文件 536 个中，lowercase 300 + kebab-case 124 为主流；目录 108 个中，lowercase 98 + kebab-case 7 为主流。

## 例外白名单（不改名）

以下命名**故意保留**，不属于不规范：

| 类别 | 示例 | 原因 |
|---|---|---|
| 插件 id（snake_case） | `mods/vs_code/` | 插件 id 按 `dev/devdoc/plugin-format.md` 规定使用小写蛇形命名；目录名必须等于 manifest 的 `id`，被 `modFile(id, file)` 直接拼进资源路径，且与 i18n key、localStorage 中已存的 dock 顺序数据关联。改动需联动 id、事件判断、插件列表、语言包并做数据兼容，风险高。 |
| 构建产物（带 hash） | `mods/deskly-ai/app/static/js/async/1136.30cf11bc.js`、`main.8de4c629.css` | Webpack/Vite 等构建工具自动生成，文件名含内容 hash，改名会破坏其 manifest 引用。 |
| 语言标签 | `assets/locales/ja-JP.json`、`zh-CN.json` | 标准 BCP 47 语言区域标签，大小写是规范的一部分。 |
| 第三方压缩产物 | `assets/vendor/jszip.min.js` | `.min.js` 是通用压缩文件名约定。 |
| React 组件（PascalCase） | `ApiKeyField.tsx` | React/TSX 社区惯例，组件名用 PascalCase。 |
| camelCase 内核模块 | `contextMenu.js`、`trashIcon.js`、`finderbar.js` 等 | JS 项目常见风格，与 kebab-case 混用是历史事实；本次不强制迁移（改动会牵动大量 import，收益有限）。 |
| 中文目录 | `docs/iMac-2024-macOS15-知识库/` | 面向人工阅读的文档资料库，非代码路径。 |
| 隐藏目录 | `.github/` 等 | 工具约定，点开头为惯例。 |

## 变更记录

- 2026-11-27：`src/javascripts/datetime_popover.js` → `datetime-popover.js`（唯一一处 snake_case 代码文件），同步更新 14 个文件中的 23 处引用（含 6 个代码文件：`finderbar.js`、`calendar.js` 动态 import、`log.js` 模块白名单、`dock.js`/`notification-center.js` 注释、自身注释）。改后与配套样式 `assets/stylesheets/ui/datetime-popover.css` 命名一致。三个自检脚本（static-check / deep-check / app-rules-check）全部通过。
