# macOS 原版小组件与控制中心：设计研究与 Deskly 重构建议

> 研究目的：为 Deskly（macOS Sequoia 风格浏览器新标签页桌面）下一步重构「小组件」与「控制中心」提供依据。
> 方法：联网核对 Apple 官方 HIG / WidgetKit 文档、Apple 支持手册、以及实测用户体验文章，并与仓库内现有实现逐项对照。
> 重要原则（用户明确要求）：**控制中心不显示没有的功能**（如 Wi-Fi、蓝牙、隔空投送等桌面环境无法真正提供的开关）；同理，小组件不渲染无真实数据源的假内容。
> 本文是研究与建议文档，**不含实际代码改动**。

---

## 目录

1. [小组件：原版是怎么做的](#一原版小组件)
2. [控制中心：原版是怎么做的](#二原版控制中心)
3. [Deskly 现状对照](#三deskly-现状对照)
4. [重构建议](#四重构建议)
5. [参考来源](#五参考来源)

---

## 一、原版小组件

### 1.1 设计哲学：一眼可得 + 聚焦交互

Apple 在 [HIG Widgets](https://developer.apple.com/design/human-interface-guidelines/widgets) 中把小组件定义为：让用户**一眼（glanceable）看到最重要信息**、并可进行**聚焦的单一交互**的界面。它不是缩小的 App，也不应在 App 内原样复刻小组件的外观——两者目标不同：小组件负责"瞥一眼"，App 负责"深入操作"。

关键约束：

- 只展示**最核心的一两条信息**，不要塞满应用首页的内容。
- 交互要**在小组件内就地完成**（如提醒事项勾选、播放/暂停、智能家居开关），或点击后**深链跳转到 App 中对应内容**，而不是只打开 App 首页。
- 避免做成"迷你 App"式布局；必须保证点击目标足够大（HIG 的常规触控目标要求）。

### 1.2 出现的两个位置（Mac）

在 Mac 上，小组件只存在于两处（[HIG / WidgetKit](https://developer.apple.com/documentation/widgetkit/preparing-widgets-for-additional-contexts-and-appearances)）：

| 位置 | 说明 |
| --- | --- |
| **桌面（Desktop）** | 自 macOS Sonoma(14) 起可把小组件直接放在桌面，位于窗口之下、壁纸之上；**可交互**。 |
| **通知中心（Notification Center）** | 屏幕右缘滑出的面板上半部分排布一排小组件，历史悠久。 |

Mac 上**不支持**锁屏小组件（那是 iOS 的概念）；也**不支持** accented 渲染模式（见 1.5）。iPad / Vision Pro 才额外支持"超大（extra large）"尺寸。

打开方式（本地手册 [21-Mac 上的"通知中心"](iMac-2024-macOS15-知识库/pages/21-Mac_上的“通知中心”.md)）：点菜单栏右上角日期/时间，或触控板双指从右缘向左轻扫。面板底部有「编辑小组件」入口。桌面小组件另可在桌面空白处 Control-click →「编辑小组件」。

### 1.3 尺寸体系

系统提供三档标准尺寸（[HIG](https://developer.apple.com/design/human-interface-guidelines/widgets)）：

- **small（小）**：单一核心信息，如日期、天气温度。
- **medium（中）**：稍多内容，如日历日程列表。
- **large（大）**：更多条目 / 更复杂内容。

设计要点：

- **只在确实增加价值时才提供多尺寸**，不要把一个尺寸的内容生硬拉伸到另一个尺寸。
- 每种尺寸都要**重新平衡信息密度**与留白，而不是等比缩放。
- 组件库（gallery）里应把同一 App 的多种尺寸**归组展示**。

### 1.4 界面设计细节（值得照搬的小点）

- **边距**：标准内容边距 16pt；若多个图形成组，可收紧到 11pt；Mac 桌面与锁屏使用更小的边距。
- **圆角**：内容布局要与小组件自身的圆角协调（SwiftUI 用 `ContainerRelativeShape` 感知容器圆角）——即内容不要贴到圆角外侧。
- **字体**：正文不小于 **11pt**，优先系统字体与 SF Symbols，**不要栅格化文字**（截图式文字会模糊）。
- **颜色**：配色克制，主色 + 中性色为主；强调色只用于关键数据。
- **占位内容（placeholder）**：数据还在加载时，显示"静态框架 + 半透明色块"的骨架，而不是空白或跳变。
- **"最后更新"提示**：若用户会频繁查看某个数据，应在组件里体现刷新时间，避免误以为是实时数据。
- **动效**：数据变化可用**不超过 2 秒**的动画提示；不要循环动画分散注意力。

### 1.5 渲染模式与外观（这是 macOS 最容易被忽略的细节）

WidgetKit 定义三种渲染模式（[Preparing widgets…](https://developer.apple.com/documentation/widgetkit/preparing-widgets-for-additional-contexts-and-appearances)）：

| 模式 | 说明 | Mac 支持？ |
| --- | --- | --- |
| **fullColor（全彩）** | 完整配色，背景由系统决定 | ✅ 桌面 + 通知中心 |
| **vibrant（鲜艳）** | 背景被移除或半透明，内容融入墙纸 | ✅ 仅桌面 |
| **accented（强调）** | 内容被染成单色（tint） | ❌ Mac 不支持（仅 iOS 等） |

小组件必须通过 `containerBackground(for: .widget)` 把背景标记为"可移除"，否则在系统需要移除背景的外观下会被组件库排除（可用 `containerBackgroundRemovable(false)` 主动退出，但有代价）。

**桌面小组件的"智能着色 / 淡出"行为**（[Apple Support 108996](https://support.apple.com/en-us/108996)、[MacRumors](https://www.macrumors.com/how-to/change-desktop-widgets-color-macos/)）：

- 当用户在其他 App 工作时，桌面小组件**自动淡入背景、变成单色（monochrome）**，降低干扰；点回桌面时**恢复全彩**。
- 系统会根据其后方墙纸颜色智能染色以保证可读性。
- 用户可在 系统设置 → 桌面与程序坞 → 小组件 中强制样式：
  - Sonoma/Sequoia(14/15)：「小组件样式」= 自动 / 单色 / 全彩。
  - Tahoe(26) 起：「在桌面上调暗小组件」= 自动 / 始终 / 从不。
- 另在 外观 设置里有「图标与小组件样式」= 默认 / 深色 / 清透(Clear) / 着色(Tinted)：Clear 让组件透明，Tinted 在深色底上用单一色调。
- 在 tinted / clear 外观下，系统会把主要内容与强调内容**染白**、移除组件背景换成主题玻璃/色调——第三方组件若未适配就会显得"一片平白"（[WidgetKit 优化 accented 与 Liquid Glass](https://developer.apple.com/documentation/widgetkit/optimizing-your-widget-for-accented-rendering-mode-and-liquid-glass)）。

Tahoe(26) 的 Liquid Glass 让小组件、Dock、图标都成为多层折射材质（[Apple Newsroom](https://www.apple.com/newsroom/2025/06/apple-introduces-a-delightful-and-elegant-new-software-design/)）。

### 1.6 交互行为（重点）

- **可交互**：Sonoma 起桌面小组件可直接点击操作——勾选提醒、播放/暂停播客、控制家居，无需启动 App（[Digital Trends](https://www.digitaltrends.com/computing/how-to-use-macos-sonoma-desktop-widgets/)）。
- **点击跳转**：普通点击通常深链到 App 的相关内容页。
- **iPhone 小组件**：若 iPhone 与 Mac 登录同一 Apple ID 且在附近/同一 Wi-Fi，可出现在 Mac 桌面"来自 iPhone"分组下，但**不可交互**（是"镜像"）。

### 1.7 编辑体验（组件库 / widget gallery）

- 入口：通知中心底部「编辑小组件」，或桌面 Control-click →「编辑小组件」。
- 组件库在屏幕底部展开，左侧按 App 分类（可搜索），中间是该 App 的各尺寸预览，点击绿色 **＋**（悬停时出现）或直接拖到桌面。
- 每个组件右上角有**尺寸切换**（点击循环 small/medium/large），或右键 → 选尺寸。
- 移除：Control-click 组件 →「移除小组件」；编辑态下每个组件有**减号(－)**按钮；通知中心里按住 Option 点移除。
- 桌面布局**可随时拖动重排**，靠近其他组件时会**吸附对齐**；按住 **Command** 拖动可绕过吸附（[MacRumors 论坛](https://forums.macrumors.com/threads/widgets-on-desktop.2468197/)）。桌面不是 iOS 那种固定网格。
- 编辑态下组件有经典的**抖动(jiggle)动画**提示可拖动/删除。
- Tahoe(26) 变化：只有"永久显示在桌面"的组件才能自由拖动；若桌面只是通过 Cmd+F3 临时显示，则只能从组件库的绿色＋添加，不能随意拖动（[heise](https://www.heise.de/ratgeber/Tipp-Festgefrorene-Widgets-unter-macOS-bewegen-11403038.html)）。
- 组件库只列出**已安装 App** 的小组件（App 至少启动过一次才会出现）；来源包含 Mac App、iPhone App、App Store 第三方组件。

---

## 二、原版控制中心

### 2.1 设计哲学

控制中心把原本散落在菜单栏的各式开关集中到一处，让用户**单点快速访问最常用的控制**。它是一个"面板（panel）"：点击菜单栏图标从右上角弹出，带毛玻璃背景，内部由一个个**圆角矩形磁贴（tile）**组成。

### 2.2 布局结构（Sequoia 15 及以前）

根据本地手册 [22-Mac 上的"控制中心"](iMac-2024-macOS15-知识库/pages/22-Mac_上的“控制中心”.md) 与 Apple 支持文档：

- **顶部连通性区**：Wi-Fi / 蓝牙 / 隔空投送 / 飞行模式等 2×2 磁贴（蓝色表示激活）。
- **专注模式**：大卡（橙色激活）。
- **快捷小卡**：台前调度 / 屏幕镜像 / 锁定屏幕。
- **显示器 / 声音**：横向滑块卡。
- **正在播放**：仅当有真实媒体在播时出现。
- **隐私指示条**：当麦克风 / 摄像头 / 定位被占用时，顶部出现提示条——这是**安全与隐私**的重要信号，不是装饰。
- **分层面板**：点按一个按钮（如 Wi-Fi）会展开二级详情视图（网络列表、设置入口），再点顶部图标返回主视图。

### 2.3 「只显示真实存在的功能」—— macOS 自己的做法

这是本次重构最需要强调的一点，也是用户明确要求的：**不显示没有的功能**。

- 在 macOS 中，控制中心的模块与**系统真实具备的能力一一对应**：有 Wi-Fi 硬件才显示 Wi-Fi 开关；有蓝牙才显示蓝牙。
- 系统设置 → 控制中心里可以决定**每个模块是否显示、是否在菜单栏显示**，但**不会显示一个纯占位、点了没反应的开关**。
- 三级可用性语义：
  1. **真实可用**：正常显示、可点击、有状态反馈。
  2. **不可用但需告知**：显示为灰色并标注"不可用"（极少用，且通常是系统级能力缺失，如无显示输出设备时的屏幕镜像）——这是"明确告知不可用"，不是"假装能用"。
  3. **不存在的**：**根本不渲染**。
- 隐私指示器只在**真实有 App 占用**设备时出现（麦克风用 `getUserMedia` 活动音轨判定），不固定显示假状态。
- 正在播放卡片只在**页面里真有 `<audio>/<video>` 在播**时出现，不预置演示曲目。

> 对 Deskly 的直接含义：浏览器网页环境**没有** Wi-Fi / 蓝牙 / 隔空投送 / 飞行模式这些系统能力，控制中心里**不应出现这些磁贴**（即使做成灰色也不该出现）。同理，屏幕镜像这类"标注不可用"的卡片，若点击后没有任何真实行为，也应按"不存在"处理，直接移除，而不是留一个死按钮。

### 2.4 交互细节

- 磁贴点击有两种语义：**切换开关**（Wi-Fi 开/关）或**进入二级菜单**（点 Wi-Fi 展开网络列表）。
- 长按压 / 右键（Control-click）磁贴通常展开**更多选项或尺寸调整**（Tahoe）。
- 滑块：点击轨道跳转、拖动调整；左侧大图标是快捷操作（如静音 / 降低亮度），右侧小按钮进入更细的设置（如输出设备、AirPlay）。
- 菜单栏图标可**拖动重排**、拖出移除（Command + 拖出）。
- 面板背景毛玻璃，卡片半透明；深色模式、墙纸着色、降低透明度都要适配。

### 2.5 Tahoe(26) 的重大变化：可自定义控制中心

Tahoe 起控制中心**可以增删改排**（[Macworld](https://www.macworld.com/article/2859555/how-to-take-full-control-of-your-control-center-in-macos-tahoe.html)、[Komando](https://www.komando.com/tips/apple/macos-26/)）：

- 面板底部「编辑控件（Edit Controls）」打开一个组件库式窗口，左侧分类 / 搜索，绿色 **＋** 添加。
- 每个控件可**右键切换小 / 中 / 大磁贴尺寸**。
- 支持 Shortcuts（快捷指令）与第三方控件通过新 API 接入。
- 整体采用 Liquid Glass 材质。

---

## 三、Deskly 现状对照

### 3.1 小组件现状

相关文件：

- 内核：`src/javascripts/widgets/registry.js`、`host.js`、`center.js`
- 内置：`src/javascripts/widgets/builtins/{calendar,clock,weather}.js`
- 样式：`assets/stylesheets/ui/notification-center.css`（`wg-` / `wc-` 段）
- 挂载：`src/javascripts/ui/notification-center.js`

已实现：

- 三档尺寸 small/medium/large；类型注册表（id + render + size）；插件组件 API（`registerPluginWidget` 等，以 iframe 渲染 `mods/{who}/{entry}`）。
- 两个容器：`center`（通知中心）、`desktop`（桌面层，位于窗口之下、图标之上，`z-index:940`）。
- 布局持久化在 `widgets.layout`（JSON）；桌面可自由拖动，通知中心内拖动排序。
- 编辑态：抖动动画 + 右上角删除按钮；Esc 退出；reduce-motion 降级。
- 内置日历（复用 datetime-popover）、时钟（数字 + 模拟表盘）、天气（**占位，明确写"暂无天气数据"，遵守 G9 不造假数据**）。
- 组件中心 `center.js`：类型画廊 + 尺寸选择 + 加入通知中心/桌面 + 布局列表 + 移除。

与原版的主要差距（详见第四节）：缺少智能着色/淡出、缺少 gallery 式按 App 分组与预览、尺寸与圆角细节、占位骨架、更新提示、点击深链、命令拖动绕过吸附、组件内交互。

### 3.2 控制中心现状

相关文件：`src/javascripts/controlcenter.js`、`assets/stylesheets/ui/controlcenter.css`

已实现（值得注意的是**已经部分符合"不显示没有的功能"**）：

- 顶部注释仍写着"Wi-Fi / 蓝牙 / 隔空投送 / 飞行模式 2×2 磁贴"，但 **`renderPanel()` 实际已移除这些磁贴**；`CONTROL_CENTER_FIELDS` 只剩 `stage`（台前调度）和 `mirroring`（屏幕镜像）。
- 实际渲染：3 个快捷小卡（台前调度 / 屏幕镜像 / 锁定屏幕）+ 显示器 / 声音滑块 + 条件出现的正在播放卡 + 条件出现的隐私指示条。
- 状态经设置中枢读写并持久化；与系统设置双向同步；亮度映射到真实压暗层；音量/静音走真实设置；台前调度落到真实 `stage-manager.js`；锁屏走真实 `lock.js`。
- 正在播放只认真实在播的 `<audio>/<video>`；麦克风指示包装真实 `getUserMedia`。
- 菜单栏图标显隐由 `controlcenter.showInMenuBar` 控制。

问题点（对照用户要求）：

1. **顶部文件注释过时**：仍描述 Wi-Fi/蓝牙/隔空投送/飞行模式磁贴，与实际渲染不符，会误导后续重构。
2. **屏幕镜像卡片是"标注不可用的死按钮"**：`renderQuick("mirroring", …, false, true)` 把它画成灰色 `is-unavailable`，点击明确"不做假动作"。按用户"不显示没有的功能"的要求，这类**点了没有任何真实行为**的卡片应直接移除，退化为"不存在"。
3. 没有 Tahoe 式的"编辑控件 / 自定义磁贴尺寸"体验（属于可选增强）。

---

## 四、重构建议

> 以下建议按"先符合原版保真、再谈增强"的优先级排序。每条都标注了对应的原版依据与 Deskly 落地要点。

### 4.1 小组件

| # | 建议 | 原版依据 | Deskly 落地要点 |
| --- | --- | --- | --- |
| W1 | **明确尺寸语义，不拉伸内容** | HIG 1.3 | 每种尺寸单独布局；small 只放一个核心数据，medium/large 重新平衡密度。 |
| W2 | **统一视觉规范**：边距（16pt / 分组 11pt）、圆角协调、正文≥11pt、系统字体、避免栅格文字 | HIG 1.4 | 在 `notification-center.css` 抽出 `--widget-padding` 等变量；`widget-frame__content` 用 `ContainerRelativeShape` 思路（CSS 可用 `border-radius: inherit` + overflow 处理）。 |
| W3 | **占位骨架** | HIG 1.4 | 天气等无数据组件用静态框架 + 半透明块，而不是空白；G9 不造假数据。 |
| W4 | **"最后更新"提示 + 周期刷新** | HIG 1.4/1.8 | 给有数据源的组件加轻量刷新时间；避免实时动画；数据变化动画 ≤2s。 |
| W5 | **桌面智能着色 / 淡出**：App 聚焦时降饱和/淡出，点回桌面恢复全彩；墙纸取样着色 | 1.5 | 桌面层监听窗口焦点/active 状态，加 `is-dimmed` 类做滤镜过渡；与现有墙纸着色变量合并；设置项提供 自动/单色/全彩（对齐 G5：reduce-motion 时降级）。 |
| W6 | **组件库（gallery）重构**：按 App 分组 + 搜索 + 多尺寸预览 + 绿色＋ + 拖拽添加 | 1.7 | `center.js` 的画廊从"列表 + 尺寸胶囊"升级为预览卡片；插件组件按 `owner` 分组。 |
| W7 | **移除体验统一**：编辑态减号按钮 + Control-click 菜单 + 通知中心 Option+点移除 | 1.7 | 复用现有 `wg-editing` 抖动；补右键菜单入口。 |
| W8 | **拖拽吸附 + Command 绕过** | 1.7 | 桌面拖动时靠近其他组件吸附对齐；按住 Command 关闭吸附。 |
| W9 | **点击深链 / 就地交互** | 1.1/1.6 | 定义组件的可选 `onActivate`（深链 URL）与内联控件协议；插件 iframe 通过 postMessage 暴露。 |
| W10 | **IBP 外观适配**：tinted/clear 下内容染白、背景移除 | 1.5 | 用 CSS 变量在 `data-appearance` 下统一处理，确保文字仍可读。 |

### 4.2 控制中心

| # | 建议 | 原版依据 | Deskly 落地要点 |
| --- | --- | --- | --- |
| C1 | **清理过时注释与死按钮**：更新文件头注释；移除"屏幕镜像"这类不可用的占位卡（或仅在有真实能力时渲染） | 2.3 | 按用户要求："不显示没有的功能"——Wi-Fi/蓝牙/隔空投送/飞行模式/屏幕镜像一律不渲染。 |
| C2 | **建立能力驱动渲染（capability-driven）**：每个磁贴注册 `available()` 判定，只有能力真实存在才进面板 | 2.3 | 重构 `renderPanel` 为模块描述表驱动；能力判定返回 false 的模块**不进入 DOM**（区别于 `is-unavailable` 灰卡）。 |
| C3 | **二级详情视图**：点击连通性/滑块磁贴进入详情再返回 | 2.2/2.4 | 仅在有真实详情内容（如正在播放的播放列表）时实现，不为占位而做。 |
| C4 | **隐私指示条保持真实触发**：仅有真实占用时显示 | 2.2/2.3 | 保留现有 `getUserMedia` 包装；可补摄像头/定位的真实判定来源。 |
| C5 | **Tahoe 式自定义（可选增强）**：编辑控件 + 搜索 + 绿＋ + 右键切尺寸 | 2.5 | 需要磁贴尺寸体系（small/medium/large）与布局持久化；与 W6 的 gallery 共用组件框架。 |
| C6 | **视觉细节**：毛玻璃 + 半透明卡片、悬停/按下态、深色/墙纸着色/降低透明度全覆盖 | 2.4 | CSS 已有基础；核对 `data-transparency=off` 与 `data-wallpaper-tint` 的所有分支。 |
| C7 | **菜单栏图标可拖动重排**（若有多个图标） | 2.4 | 与现有 `controlcenter.showInMenuBar` 显隐逻辑合并。 |

### 4.3 两个模块共享的底层重构

- **统一的磁贴/组件描述模型**：`{ id, title, sizes, available(), render(), onActivate() }`，小组件与控制中心共用注册表与 gallery 框架，减少重复代码。
- **统一的"能力探测"层**：集中管理哪些功能在当前浏览器环境真实可用，作为 C2 与 W 系列判定的唯一来源。
- **统一的外观变量**：`data-theme` / `data-transparency` / `data-wallpaper-tint` / `data-appearance` 在 widget 与 control-center 之间共享同一套 CSS 变量与降级规则。
- **遵守项目规范**：G3（静态 i18n key，不运行时拼接）、G5（reduce-motion 降级）、G6（目录结构）、G9（不造假数据）——重构时逐条核对 [原版设计保真清单](原版设计保真清单_修复方法与提示词.md)。

---

## 五、参考来源

**Apple 官方**

- [HIG — Widgets](https://developer.apple.com/design/human-interface-guidelines/widgets)
- [WidgetKit — Preparing widgets for additional platforms, contexts, and appearances](https://developer.apple.com/documentation/widgetkit/preparing-widgets-for-additional-contexts-and-appearances)
- [WidgetKit — Displaying the right widget background](https://developer.apple.com/documentation/widgetkit/displaying-the-right-widget-background)
- [WidgetKit — Optimizing your widget for accented rendering mode and Liquid Glass](https://developer.apple.com/documentation/widgetkit/optimizing-your-widget-for-accented-rendering-mode-and-liquid-glass)
- [Apple Support — Use widgets on your Mac desktop (108996)](https://support.apple.com/en-us/108996)
- [Apple Newsroom — Apple introduces a delightful and elegant new software design (Liquid Glass)](https://www.apple.com/newsroom/2025/06/apple-introduces-a-delightful-and-elegant-new-software-design/)
- [Apple Support — Change Control Center settings on Mac](https://support.apple.com/guide/mac-help/change-control-center-settings-mchlad96d366/mac)
- 本地手册：[21-Mac 上的"通知中心"](iMac-2024-macOS15-知识库/pages/21-Mac_上的“通知中心”.md)、[22-Mac 上的"控制中心"](iMac-2024-macOS15-知识库/pages/22-Mac_上的“控制中心”.md)

**体验与实测文章**

- [MacRumors — How to Change the Color of Desktop Widgets](https://www.macrumors.com/how-to/change-desktop-widgets-color-macos/)
- [MacRumors 论坛 — Widgets on desktop（吸附 / Command 绕过）](https://forums.macrumors.com/threads/widgets-on-desktop.2468197/)
- [heise — Festgefrorene Widgets unter macOS bewegen（Tahoe 拖动限制）](https://www.heise.de/ratgeber/Tipp-Festgefrorene-Widgets-unter-macOS-bewegen-11403038.html)
- [macplus.pro — Desktop widgets gray/faded（样式设置项）](https://macplus.pro/desktop-widgets-gray-faded-mac.html)
- [Digital Trends — How to add and use desktop widgets in macOS Sonoma（交互性）](https://www.digitaltrends.com/computing/how-to-use-macos-sonoma-desktop-widgets/)
- [usemacapps — How to Add Widgets to Your Mac Desktop（gallery 细节）](https://usemacapps.com/widget-vault/how-to-add-widgets-to-mac-desktop)
- [Macworld — How to take full control of your Control Center in macOS Tahoe](https://www.macworld.com/article/2859555/how-to-take-full-control-of-your-control-center-in-macos-tahoe.html)
- [Komando — macOS 26 控制中心自定义](https://www.komando.com/tips/apple/macos-26/)
- [MacMost — Customizing and Using Control Center on Your Mac](https://macmost.com/customizing-and-using-control-center-on-your-mac.html)

---

*文档生成于研究阶段；具体重构实现时请结合 dev 检查脚本（`npm run check:static` / `check:deep` / `check:desktop`）验证。*
