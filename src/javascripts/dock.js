/**
 * dock.js — 程序坞（Dock）：渲染、交互与布局设置的应用方
 *
 * 职责：按存储的布局项（大小 / 位置 / 放大 / 指示灯 / 最近使用）渲染收藏区、
 * 运行区、最近使用区与废纸篓区，处理打开 / 退出 / 强制退出 / 拖拽排序 / 文件夹栈 /
 * 悬浮提示 / 键盘导航，并把「正在运行的窗口」对账成运行区图标与指示灯。
 *
 * 与设置中枢的分工（见 settings.js）：
 * - 7 个视觉布局项的**写入方是设置中枢**：它按定义表校验后落盘，再按 `event` 名补发
 *   `dock-*-change`。本模块的监听器仍对 `detail` 再校验一遍（钳制 / 枚举回退），
 *   因为事件是外部可伪造的入口 —— 历史上 `detail:"500"` 就真能得到 500px 的程序坞。
 * - 本模块自己发起的两处写入（自动隐藏、显示最近使用）经 `settings.set()` 走，
 *   不再 `localStorage.setItem` + 手工补发事件。
 * - 收藏顺序与「最近使用」是数组形态的业务数据，落盘在本模块（配额安全写入），
 *   设置中枢只登记 `dock.order` / `dock.recents` 供「恢复默认顺序」与存储诊断使用。
 */

import { updateMenu } from "./finderbar.js";
import { i18n } from "./i18n.js";
import { create, bringToFront, closeWindow, isMinimized, isWindowElement, setMinimized } from "./window.js";
import { settings } from "./settings.js";
import { openAppWindowsStrip, closeStrip, isStripOpen } from "./wm/app-windows.js";
import { DOCK_WINDOWS_PRESS_MS } from "./wm/frame.js";
import { stateOf } from "./wm/stack.js";
import { getTrashKey, getTrashIconForFullness } from "./trashIcon.js";
import { createContextMenu } from "./ui/contextMenu.js";
import { isNativeContextMenuEnabled } from "./contextMenuSettings.js";
import { reorderKeepingHidden } from "./core/visibleOrder.js";
import {
    appToPlugin,
    iconMap,
    getIcon,
    staticIconFor,
    isIconPending,
    rememberIcon,
    forgetIcon,
    pruneIconHints,
    invalidateIconCache,
} from "./dock/icons.js";
import { createDockDrag } from "./dock/drag.js";
import { buildAppMenuItems, buildDockMenuItems } from "./dock/menu.js";
import {
    openApp as openPluginApp,
    prefetchApp,
    resolveAppRecord,
    isPluginEnabled,
    getIconRenderForName,
    GENERIC_APP_ICON,
} from "./plugin-manager.js";
import { artworkScale } from "./icon-artwork.js";
import { displayNameFor } from "./app-registry.js";
import { DOWNLOAD_ICON, legacyAppHtml } from "./paths.js";
import {
    MAX_PINS,
    NOTIF_MIME,
    add as addPinnedNotification,
    list as listPinnedNotifications,
    remove as removePinnedNotification,
    subscribe as subscribePinnedNotifications,
} from "./notifications/pins.js";
const tip = document.querySelector("body > div.tip");
if (tip) {
    // 拖出被拒等即时提示只出现 1.4s，读屏软件默认会漏掉，需要 live region。
    tip.setAttribute("role", "status");
    tip.setAttribute("aria-live", "polite");
}

/** 统一派发 dock 设置变更事件（detail 为 "on" / "off"） */
const emitDock = (name, on) => window.dispatchEvent(new CustomEvent(name, { detail: on ? "on" : "off" }));

/**
 * dock 侧的告警出口：优先写运行记录（可按 kernel/dock 检索），日志模块未就绪时退回
 * console —— 站内 console.* 已被 log.js 接管，两条路最终都进同一份运行记录。
 * @param {string} message 说明文本
 * @param {*} [data] 附加上下文（通常是抛出的异常）
 * @returns {void}
 */
function logDock(message, data) {
    if (window.__log) window.__log.warn("kernel/dock", message, data);
    else console.warn(`[dock] ${message}`, data);
}

/**
 * 安全写入 localStorage（同 cursor.js / appearance.js 的写法）：
 * 配额超限（站内已知情形：上传的大图 base64 把 5MB 占满）时记一条 warn 并返回 false。
 * 程序坞这些键存的只是顺序与开关，写不进只影响「下次开机回到旧排序」，
 * 但异常若冒泡回拖拽 / 点击处理器会让本次 DOM 停在半途，所以必须兜住。
 * @param {string} key 存储键
 * @param {string} value 存储值
 * @returns {boolean} 是否写入成功
 */
function safeSetItem(key, value) {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch (err) {
        logDock(`写入 ${key} 失败（配额或权限）：`, err);
        return false;
    }
}

/**
 * 写一个程序坞布尔开关：优先交给设置中枢（校验 -> 落盘 -> 按 event 名补发变更事件），
 * 中枢不可用时退回「自己落盘 + 自己补发」，功能不缺。
 * 无论走哪条路，最后都用 apply 把新值就地应用到本模块状态：存储值与内存值
 * 偶发不同步（隐私模式、事件未派发）时界面也一定跟着用户的点击动。
 * @param {string} key 设置键（如 "dock.autohide"）
 * @param {string} slot 存储槽名（如 "dock-autohide"）
 * @param {boolean} next 新值
 * @param {string} event 旧事件名（如 "dock-autohide-change"）
 * @param {Function} apply 把新值应用到模块状态并刷界面
 * @returns {boolean} 新值
 */
function writeDockFlag(key, slot, next, event, apply) {
    const api = window.__settings;
    // 中枢注册过该键才交给它（布尔会按站内既有的 on/off 形态落盘）；
    // 未注册时它会把布尔写成 "true"/"false"，与 owner 的 === "on" 读法不兼容，
    // 所以那种情况下走本地兜底：自己按 on/off 落盘并补发旧事件。
    if (api && typeof api.set === "function" && typeof api.has === "function" && api.has(key)) {
        api.set(key, next, { source: "dock" });
    } else {
        safeSetItem(slot, next ? "on" : "off");
        emitDock(event, next);
    }
    apply(next);
    return next;
}

// 程序坞固定收藏项（默认值，不含废纸篓与分隔线；下载为文件夹栈）
const FAVORITE_DEFAULTS = ["访达", "启动台", "Safari浏览器", "系统设置", "App Store", "下载"];
const TRASH = "废纸篓";
// 程序坞受保护应用：禁止用户从程序坞移除（右键菜单不显示「从程序坞中移除」，拖出程序坞区域也不移除）
const DOCK_PROTECTED = ["访达", "启动台"];
// 程序坞布局缓存键：保存用户拖拽排序后的收藏图标顺序（仅收藏区持久化）
const DOCK_ORDER_KEY = "webstartos_dock_order";
// 最近使用的 App 缓存键
const RECENTS_KEY = "webstartos_dock_recents";

// 图标解析统一在 dock/icons.js：静态内置表先行（首屏不出现通用占位图），
// 清单就绪后再按 manifest.icon 校准；这里不再维护第二份映射或回退链。

// ===== 程序坞状态（以 localStorage 为唯一事实来源） =====
// 视觉布局项（大小 / 位置 / 放大倍数 …）的写入方是设置中枢：它按定义表校验后
// 落盘，再按 event 名补发下面这些 dock-*-change 事件。事件 detail 是外部可伪造的
// 入口（历史上往 dock-size-change 塞 detail=500 就真能得到 500px 程序坞），
// 所以每个监听器都再校验一遍，取值不合法就地钳制或回退默认。
const SIZE_MIN = 32, SIZE_MAX = 128, SIZE_DEFAULT = 50;
const ZOOM_MIN = 1.1, ZOOM_MAX = 3, ZOOM_DEFAULT = 1.8;
const POSITIONS = ["left", "bottom", "right"];
const POSITION_DEFAULT = "bottom";
const MINIMIZE_EFFECTS = ["genie", "scale"];
const MINIMIZE_EFFECT_DEFAULT = "genie";

/** 数字读数：非法回退默认，再钳进 [min,max]。 */
function readNumber(detail, min, max, fallback) {
    const n = typeof detail === "number" ? detail : parseFloat(detail);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

/** 枚举读数：不在候选值内回退默认。 */
function readEnum(detail, allowed, fallback) {
    return allowed.includes(detail) ? detail : fallback;
}

/** 布尔读数：只认 on/true/1 为真，其余按关（缺值即默认）。 */
function readFlag(detail, defaultValue = false) {
    if (detail === undefined || detail === null || detail === "") return defaultValue;
    return detail === "on" || detail === true || detail === "true" || detail === 1 || detail === "1";
}

let noAnimation = ["启动台", "访达"];
let noMenuChanging = ["启动台"];
let doClose = ["启动台"];
let appStatus = { "访达": false };
window.appStatus = appStatus;
let trashImg = null;
export const dock = document.getElementById("dock");

// 收藏区 / 运行区 / 最近使用区 / 废纸篓区 四个分段容器
const mkBox = (id, cls) => {
    const el = document.createElement("div");
    el.className = cls;
    el.id = id;
    return el;
};
const favoritesEl = mkBox("dock-favorites", "dock-section");
// 固定动态区：从通知中心拖入的通知入口（数据层见 notifications/pins.js）
const notifEl = mkBox("dock-notifs", "dock-section");
const runningEl = mkBox("dock-running", "dock-section");
const recentEl = mkBox("dock-recent", "dock-section");
// F-16：最小化窗口独立磁贴区（分隔条右侧、废纸篓左侧；dock.minimizeStyle="tile" 时启用）
const minimizedEl = mkBox("dock-minimized", "dock-section");
const trashEl = mkBox("dock-trash", "dock-section");
const sepNotif = mkBox("dock-sep-notif", "dock-sep");
const sepRunning = mkBox("dock-sep-running", "dock-sep");
const sepRecent = mkBox("dock-sep-recent", "dock-sep");
const sepMinimized = mkBox("dock-sep-minimized", "dock-sep");
const sepTrash = mkBox("dock-sep-trash", "dock-sep");

/**
 * F-16：最小化落点。「app」= 吸入应用图标（出厂默认）；「tile」= 程序坞右侧独立磁贴。
 * 磁贴画的是与应用图标同款的图标，和收藏区并排时会被看成「同一个应用的两枚图标」，
 * 最小化动画也就飞到了那个重复图标上 —— 所以出厂落点是吸入带指示灯的应用图标。
 * 定义登记在 settings-definitions.js（slot: dock-minimize-style，与 dock.position 等同款），
 * 设置面板经 dock-minimize-style-change 事件驱动本模块。
 */
const MINIMIZE_STYLES = ["app", "tile"];
// 当前生效的最小化落点：slot 与设置中枢同步（定义见 settings-definitions.js）
let minimizeStyle = readEnum(localStorage.getItem("dock-minimize-style"), MINIMIZE_STYLES, "app");

let autoHide = localStorage.getItem("dock-autohide") === "on";
// 放大默认开启（符合用户预期：鼠标悬浮程序坞即放大）；仅当存储显式为 "off" 时关闭
let dockZoom = localStorage.getItem("dock-zoom") !== "off";
// 程序坞图标大小（像素）：越界读数按同一套边界钳制，与监听器共用常量
let dockSize = readNumber(localStorage.getItem("dock-size"), SIZE_MIN, SIZE_MAX, SIZE_DEFAULT);
// 程序坞位置：bottom / left / right
let dockPosition = readEnum(localStorage.getItem("dock-position"), POSITIONS, POSITION_DEFAULT);
// 最小化样式：genie = 神奇效果；scale = 纯淡出（不碰真实窗口 transform）
let minimizeEffect = readEnum(localStorage.getItem("dock-minimize-effect"), MINIMIZE_EFFECTS, MINIMIZE_EFFECT_DEFAULT);
let dockZoomAmount = readNumber(localStorage.getItem("dock-zoom-amount"), ZOOM_MIN, ZOOM_MAX, ZOOM_DEFAULT);
let showIndicators = localStorage.getItem("dock-show-indicators") !== "off";
let showRecentApps = localStorage.getItem("dock-show-recent") !== "off";

let hideTimer = null;
// 必须与 .dock 类规则（dock.css）的 transition 完全同构，含 visibility 那一段：
// 这里写内联值会整条覆盖类规则，少了 visibility 段就等于 .hidden 的
// `visibility:hidden` 第一帧立即生效 —— 程序坞瞬间消失，0.4s 淡出从未成立。
const DOCK_TRANSITION = "opacity 0.4s cubic-bezier(0.25, 1, 0.5, 1), visibility 0.4s ease";
// 与 .window.minimized 的 opacity 过渡一致；隐藏定时器再留一点收尾余量。
const MINIMIZE_FADE_MS = 240;
let currentImg = null;
// 拖拽进行中标志：抑制打开、悬浮提示、自动隐藏与放大动画
let isDragging = false;
// 当前程序坞所有图标（用于放大动画与悬停提示）
let imgs = [];
// 图标容器缓存：应用身份 → .container。各区渲染只搬动同一批节点，
// 不重建 <img>，已解码的图标不会因为一次对账重新加载、闪回占位图。
const iconNodes = new Map();
// 固定动态容器缓存：通知 id → .container.notif-entry。与 iconNodes 分开，
// 避免通知 id 与应用身份名在同一个 Map 里撞键，也不让运行区对账误碰它们。
const notifNodes = new Map();
// 运行区顺序（未固定的运行应用，按首次出现顺序追加）
let runningOrder = [];
// 程序坞拖拽控制器句柄
let dockDrag = null;
// 放大动画的唤醒函数（DockAnimation 内注册，拖拽状态变化时用来立即校准一帧）
let requestDockFrame = null;
// 渲染合帧：一次对账 / 设置变化只重排一次 DOM
let renderScheduled = false;
// 拖拽期间延后渲染，松手后统一补一次，避免节点在影子拖拽途中被搬走
let renderPendingWhileDragging = false;
// 废纸篓是否非空（决定满/空图标）
let trashFull = false;

// ===== 点击 / 启动弹跳 =====
// 启动期的循环弹跳必须在数据层独立记账：只靠 .opening 类名开会挡住重复点击，
// 但重复点击又需要重播动画；只靠 appStatus 则会把 N 次点击排成 N 次 launchApp。
const LAUNCH_BOUNCE_MAX_MS = 30000;
const launchPending = new Map(); // 应用名 → 兜底定时器
const bounceTimers = new WeakMap();
const pressTimers = new WeakMap();

/** 「减少动态效果」：站内开关与系统偏好任一开启都算。 */
function prefersReducedMotion() {
    if (document.documentElement.getAttribute("data-reduce-motion") === "on") return true;
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/** 减少动态效果时的静态反馈：容器高亮 + 图标压暗，不产生位移。 */
function playStaticPress(container) {
    if (!container) return;
    container.classList.add("dock-press");
    clearTimeout(pressTimers.get(container));
    pressTimers.set(container, setTimeout(() => {
        container.classList.remove("dock-press");
        pressTimers.delete(container);
    }, 240));
}

/**
 * 播放（或重新播放）弹跳。
 * 先摘类再强制重排，动画才会从 0% 重新开始；只判断类名在不在不会重触发。
 * @param {HTMLElement} container 图标容器
 * @param {HTMLImageElement} img 图标
 * @param {boolean} loop true = 启动期循环，窗口可见后由 syncRunningApps 停止
 */
function playDockBounce(container, img, loop) {
    if (!img) return;
    if (prefersReducedMotion()) {
        stopDockBounce(img);
        playStaticPress(container);
        return;
    }
    img.classList.remove("opening", "opening-loop");
    void img.offsetWidth; // 强制重排，保证同一类名摘下后立刻挂回也能重播
    img.classList.add("opening");
    clearTimeout(bounceTimers.get(img));
    bounceTimers.delete(img);
    if (!loop) return;
    img.classList.add("opening-loop");
    // 兜底上限：插件永久挂起时也不能让图标无限跳动。
    bounceTimers.set(img, setTimeout(() => {
        img.classList.remove("opening-loop");
        bounceTimers.delete(img);
    }, LAUNCH_BOUNCE_MAX_MS));
}

/** 停止弹跳并清掉兜底定时器。 */
function stopDockBounce(img) {
    if (!img) return;
    img.classList.remove("opening", "opening-loop");
    clearTimeout(bounceTimers.get(img));
    bounceTimers.delete(img);
}

/** 标记应用进入启动期；超时自动解除，避免一次失败的启动永久挡住重试。 */
function markLaunchPending(app) {
    const prev = launchPending.get(app);
    if (prev) clearTimeout(prev);
    launchPending.set(app, setTimeout(() => launchPending.delete(app), LAUNCH_BOUNCE_MAX_MS));
}

/** 结束启动期。 */
function clearLaunchPending(app) {
    const timer = launchPending.get(app);
    if (timer) clearTimeout(timer);
    launchPending.delete(app);
}
// 刷新程序坞图标列表；原实现无限递归自身，每次调用直接栈溢出，
// 导致 init() 中断、放大动画与悬浮提示均未注册。现改为收集存活图标。
function refreshIconList() {
    imgs = Array.from(dock.querySelectorAll(".container img")).filter((img) => img.isConnected);
    // 图标数量是回缩上限的输入，数量一变就必须立刻重算尺寸。
    // 这一步不能省到调用方去做：init 阶段 1 的顺序是 applyDockSize() 在前、
    // refreshIconList() 在后，那时 imgs 还是空数组，首屏就完全不会回缩。
    applyDockSize();
}

/**
 * 当前真正能用的图标边长（px）。
 *
 * 为什么不直接给 .dock 加 overflow-x:auto 让它滚动：那样会把放大时向上溢出的图标
 * 一起裁掉 —— overflow-x 非 visible 时 overflow-y 会被计算成 auto，而「图标溢出底栏
 * 盒子」正是这套放大的前提（玻璃面板早已下沉到 .dock::before 就是为了不裁剪它）。
 * 也不能靠 .dockcontainer 的滚动：body/html 是 overflow:hidden（main.css:37），
 * 超出的部分今天是被直接裁掉的，连滚动条都不出现，而被切掉的恰好是
 * DOCK_PROTECTED 里移不掉的访达与启动台 —— 用户就此打不开访达。
 * 所以让它**回缩**而不是溢出：可用带宽除以图标数，再扣掉间隙与 hover 余量。
 * @returns {number}
 */
function effectiveDockSize() {
    const count = Math.max(imgs.length || 1, 1);
    // 侧边程序坞是垂直排布，可用带宽换成视口高度
    const span = dockPosition === "left" || dockPosition === "right"
        ? window.innerHeight : window.innerWidth;
    // 10px：容器内边距 + 图标间距的下限；再留 5% 给放大动画的横向余量
    const fitting = Math.floor((span * 0.95 - 20) / count) - 10;
    return Math.max(SIZE_MIN, Math.min(dockSize, fitting));
}
// 空闲调度工具：将非关键初始化拆到主线程空闲期执行，避免页面加载时被长任务阻塞。
// requestIdleCallback 优先（带 timeout 兜底保证最终执行）；不支持时退化为双 rAF（下一帧后）。
function scheduleIdle(fn, timeout = 800) {
    if (typeof requestIdleCallback === "function") {
        requestIdleCallback(fn, { timeout });
    } else {
        requestAnimationFrame(() => requestAnimationFrame(fn));
    }
}

// 图标校准合帧定时器：单个 ZIP 插件安装 / 卸载会连续广播事件，合并成一次。
let iconRefreshTimer = 0;

// 注册表就绪后校准所有图标 src：只重设真实路径有变化的图标，ZIP 插件从骨架切到清单图标。
function refreshIconsFromRegistry() {
    // 直接校准优先于排队中的批量校准：清掉定时器，避免同一次注册跑两遍。
    if (iconRefreshTimer) {
        clearTimeout(iconRefreshTimer);
        iconRefreshTimer = 0;
    }
    invalidateIconCache();
    // 先剪掉已卸载 / 改名的条目，再校准图标：被剪掉的图标不再去解析成
    // 通用占位图，避免「卸载一个插件」时先闪一下占位图再消失。
    pruneStaleRecents();
    pruneStaleFavorites();
    const keepApps = collectDockApps();
    iconNodes.forEach((container, app) => {
        if (app === TRASH || !keepApps.has(app)) return; // 废纸篓由 fullness / 变体事件单独维护
        const img = container.querySelector("img");
        if (!img) return;
        // 兜底去重：同一个启动过程里 plugins-ready / 品牌包切换 / 插件装删会多次广播，
        // 校准也只对 src 真的变了的图标动手 —— 否则重复触发时会把已解码的图标重设为
        // 同一路径（二次请求 + 二次布局），正是首屏要避免的抖动。
        const next = getIcon(app);
        if (!next || img.src === absoluteIconSrc(next)) return;
        updateIconSrc(app, img);
    });
    pruneIconHints(keepApps);
    scheduleRender();
}

function scheduleIconRefresh() {
    if (iconRefreshTimer) return;
    iconRefreshTimer = setTimeout(() => {
        iconRefreshTimer = 0;
        refreshIconsFromRegistry();
    }, 80);
}

// ===== 剪枝：剔除「最近使用」/ 收藏里已无法解析的条目（卸载 / 改名残留，旧逻辑按拼路径必 404） =====
/**
 * 名称能否解析到任何已知应用。刻意**不含**「它自己在收藏列表里」这条自证 ——
 * 拿带自证的版本去过滤收藏列表，每个收藏项都会因为「它就在那份列表里」而通过，
 * 剪枝就成了空操作。
 * 已知应用 = 已注册插件或其中的子应用（getIconForName 覆盖多应用套件名，
 * 如 文稿/表格/演示）、appToPlugin / iconMap / 下载 / 废纸篓。
 */
function isResolvableApp(name) {
    if (!name || name === TRASH || name === "下载") return true;
    if (appToPlugin[name] || iconMap[name]) return true;
    if (resolveAppRecord(name)) return true;
    return typeof window.__getPluginByName === "function" && !!window.__getPluginByName(name);
}
function isKnownApp(name) {
    return isResolvableApp(name) || favorites.includes(name);
}
function pruneStaleRecents() {
    const kept = recentApps.filter(isKnownApp);
    if (kept.length !== recentApps.length) {
        recentApps = kept;
        saveRecents();
        scheduleRender();
    }
}
// 收藏项剪枝：卸载 / 改名 ZIP 插件后旧显示名会永久留在 webstartos_dock_order 里，
// 点它走 window.js 旧式装载必 404 弹错误框（assets/apps/ 已清空）。
// **只能在注册表就绪后跑**：boot 瞬间插件还没注册，此刻剪枝会把全部插件收藏项一次清光。
function pruneStaleFavorites() {
    const kept = favorites.filter(isResolvableApp);
    if (kept.length !== favorites.length) {
        favorites = kept;
        saveFavorites();
        scheduleRender();
    }
    // 受保护项（访达 / 启动台）不参与剪枝：万一某次注册表异常让它们查不到，
    // 也要按默认位置补回来，否则用户面对的是一条移不掉的图标凭空消失。
    ensureProtectedFavorites();
}
// 最近使用的 App（最多 3 个，alt 名）
let recentApps = [];
// 收藏项顺序（alt 名）
let favorites = [];
// 栈弹层当前实例
let activeStack = null;
// 上一次对账时的运行应用 id 集合（用于检测「新打开」以记录最近使用）
let lastSyncIds = new Set();

// ===== 打开 / 聚焦 / 关闭应用：鼠标点击与右键菜单共用 =====

/**
 * 该显示名对应的插件是否被用户禁用。
 * 只认「注册表里查得到的应用」——废纸篓、下载栈、启动台这些非插件条目一律返回 false，
 * 不能因为查不到记录就当成禁用（那会把系统自带图标全钉死）。
 * @param {string} name 图标显示名 / 逻辑名
 * @returns {boolean} 是否已禁用
 */
function isDisabledApp(name) {
    if (!name) return false;
    const rec = typeof window.__getAppByName === "function" ? window.__getAppByName(name) : null;
    return !!(rec && rec.id && !isPluginEnabled(rec.id));
}

/**
 * 让访达导航到指定路径（废纸篓点击 / 「在访达中显示」下载共用）。
 * 冷加载时访达脚本晚于窗口出现（fetch + 注入），固定等几帧会把导航命令丢在
 * 监听器挂上之前；这里轮询活动标签的 data-path，到达即停，最多重试 5 秒。
 * @param {string} path VFS 路径
 */
function navigateFinderTo(path) {
    const actions = window.__menuActions || {};
    if (typeof actions.openAppByName === "function") actions.openAppByName("访达");
    let tries = 0;
    const send = () => {
        const win = document.getElementById("访达");
        const tab = win && win.querySelector(".tab.active");
        if (tab && tab.dataset.path === path) return;
        if (win) {
            win.dispatchEvent(new CustomEvent("finder-command", {
                detail: { command: "navigate", args: { path } },
                bubbles: true,
            }));
        }
        if (++tries < 25) setTimeout(send, 200);
    };
    setTimeout(send, 0);
}

function openApp(img, light, app, bounce = true, file = null) {
    // 文件夹栈（下载）：右键「打开」与左键点击走同一条展开逻辑，
    // 不能把它当普通应用交给 launchApp，否则会去加载不存在的旧模板。
    if (img && img.dataset && img.dataset.folder) {
        openStack(app, img);
        return;
    }
    // 禁用拦截：历史上收藏是持久化的，禁用后图标可能还在缓存里。
    // 放行会让 launchApp 先点亮指示灯、再发现窗口没注入，把应用钉成「有小圆点没界面」。
    if (isDisabledApp(img.alt || app)) {
        const dialog = window.__dialog;
        if (dialog) dialog.alert("应用已禁用", `「${img.alt || app}」已从程序坞与启动台移除，请在系统设置的「App」或 App Store 中重新启用。`);
        return;
    }
    // 启动台使用独立的开关状态机（window.__launchpad），彻底解耦，
    // 避免依赖 appStatus 的偶然同步导致"二次打开被拦截"或"仅有小圆点无界面"。
    if (img.alt === "启动台" && window.__launchpad) {
        if (window.__launchpad.isOpen()) window.__launchpad.close();
        else window.__launchpad.open(light);
        return;
    }
    // F-10：调度中心不是可启动应用，点它 = 开关窗口总览（与启动台同款特判，
    // window.__wmOverview 由 window-manager.js 挂载）。
    if (img.alt === "调度中心" && window.__wmOverview) {
        window.__wmOverview.toggle();
        return;
    }
    // 启动台现在把程序坞抬到自己的上面（原版是「隐藏菜单栏、保留程序坞」）。
    // 从程序坞点其它应用时，先让启动台退出，否则窗口会开在它背后、看起来点了没反应。
    if (img.alt !== "启动台" && window.__launchpad && window.__launchpad.isOpen()) {
        window.__launchpad.close();
    }
    // 废纸篓：不是可启动应用（P0-4）——点它打开访达的 /废纸篓 目录，
    // 不再走进 launchApp 的「未找到该应用」分支。
    if (img.alt === TRASH || app === TRASH) {
        navigateFinderTo("/废纸篓");
        return;
    }
    if (appStatus[img.alt] == true) {
        if (!doClose.includes(img.alt)) {
            // F-15：多实例应用（访达#2、notepad#3…）按 z 序挑最顶层的前置，
            // 不再只认基名首个窗口 —— 与 macOS「点 Dock 图标前置最近窗口」同口径。
            const win = topWindowOfApp(img.alt);
            if (win && !win.classList.contains("closing")) {
                // 窗口已在：启动期结束，顺手清掉可能残留的启动弹跳；
                // 再给一次单次弹跳作点击确认（不再循环）。
                clearLaunchPending(img.alt);
                stopDockBounce(img);
                if (bounce && !noAnimation.includes(img.alt)) playDockBounce(img.parentElement, img, false);
                if (isMinimized(win) && window.__dock && window.__dock.restoreFromDock) {
                    window.__dock.restoreFromDock(win, img.alt);
                } else {
                    bringToFront(win, img.alt);
                }
                // 拖文件到已运行的应用：把文件交给它的窗口（macOS 会新开/复用文档窗口），
                // 而不是只把既有窗口前置。announceFile 由 openPluginApp 内部广播。
                if (file) openPluginApp(app, { light, file }).catch((err) => {
                    console.warn("[dock] 向已运行应用递交文件失败：", app, err);
                });
            } else if (launchPending.has(img.alt)) {
                // 已在启动、窗口还没出现：重复点击只重播循环弹跳，不再排一次 launchApp。
                if (bounce && !noAnimation.includes(img.alt)) playDockBounce(img.parentElement, img, true);
            } else {
                // 标记为运行但窗口已不存在 / 正在关闭（加载失败，或关闭动画里又点一次）：
                // 复位状态并按「重新打开」处理，避免对 null 或垂死窗口调用 bringToFront 把应用钉死。
                if (light) light.classList.remove("on");
                appStatus[img.alt] = false;
                startLaunch(img, light, app, bounce, file);
            }
        } else {
            try {
                if (typeof window.specialCloses[img.alt] === "function") {
                    window.specialCloses[img.alt]();
                } else {
                    const stray = document.querySelector(".launchpad");
                    if (stray) stray.remove();
                }
            } catch (e) {
                console.warn("[dock] 关闭应用异常：", app, e);
            }
            if (light) light.classList.remove("on");
            appStatus[img.alt] = false;
            // 摘掉 .launchpad 不会走 window-manager.close()，对账不会被窗口移除触发，
            // 这里主动收一次，避免运行区与指示灯停在半途。
            syncRunningApps();
        }
    } else {
        startLaunch(img, light, app, bounce, file);
        // 点击即清空白 Badge
        if (window.__dock) window.__dock.setBadge(img.alt, 0);
    }
}

/**
 * 一次启动的统一入口：先给反馈，再真正加载。
 * 反馈只在允许动画的应用上出现（访达 / 启动台保持 noAnimation 现状）。
 * @param {HTMLImageElement} img 图标
 * @param {HTMLElement|null} light 运行指示灯
 * @param {string} app 应用名
 * @param {boolean} bounce false = 由拖放等非点击操作触发，不弹
 */
function startLaunch(img, light, app, bounce = true, file = null) {
    if (bounce && !noAnimation.includes(img.alt)) playDockBounce(img.parentElement, img, true);
    launchApp(img, light, app, file);
}

// ===== F-08 / F-15 / F-16 的窗口归属判定与磁贴渲染 =====

/** 窗口 id 去掉多实例后缀（NW-7：基名 = Dock 图标的身份键）。 */
function baseWindowIdOf(el) {
    return String(el.id || "").replace(/#\d+$/, "");
}

/**
 * F-15：该应用当前最顶层（z 序最高）的窗口。多实例按顶窗前置，
 * 归属判定与 syncRunningApps 同口径：基名相等或 data-app-id 相等。
 * @param {string} baseName 应用身份名（Dock 图标的 alt）
 * @returns {HTMLElement|null}
 */
function topWindowOfApp(baseName) {
    let best = null;
    let bestZ = -Infinity;
    document.querySelectorAll("body > .window").forEach((w) => {
        if (!isWindowElement(w) || w.classList.contains("closing")) return;
        const same = baseWindowIdOf(w) === baseName || (w.dataset && w.dataset.appId === baseName);
        if (!same) return;
        const z = parseInt(w.style.zIndex || "0", 10) || 0;
        if (z >= bestZ) { bestZ = z; best = w; }
    });
    return best;
}

/** F-16：当前所有最小化中的顶层普通窗口（_minimized 是 lifecycle 的唯一事实源）。 */
function minimizedWindows() {
    return Array.from(document.querySelectorAll("body > .window")).filter((w) => {
        if (!isWindowElement(w) || !w.isConnected) return false;
        if (w._minimized !== true) return false;
        if (w.classList.contains("closing")) return false;
        const st = stateOf(w);
        return !st.role || st.role === "normal"; // 子窗/模态不单独立磁贴
    });
}

/** F-16：按窗口 id 找磁贴元素（genie 落点用）。 */
function tileForWindow(winEl) {
    if (!winEl || !winEl.id) return null;
    return minimizedEl.querySelector(`.dock-min-tile[data-win-id="${cssEscape(winEl.id)}"]`);
}

/**
 * F-16：重画最小化磁贴区。任何 window:minimize / window:restore / window:close /
 * window:open 都会触发一次（幂等重建，量级=最小化窗口数，开销可忽略）。
 * dock.minimizeStyle="app" 时整区隐藏（旧行为：吸进应用图标）。
 */
function renderMinimizedTiles() {
    const wins = minimizedWindows();
    minimizedEl.replaceChildren();
    if (minimizeStyle !== "tile" || !wins.length) {
        minimizedEl.style.display = "none";
        refreshSeparators();
        return;
    }
    minimizedEl.style.display = "";
    wins.forEach((w) => {
        const appName = baseWindowIdOf(w);
        const st = stateOf(w);
        const icon = getDockIconImg(appName);
        const tile = document.createElement("div");
        tile.className = "container dock-min-tile";
        tile.dataset.winId = w.id;
        tile.dataset.app = appName;
        tile.setAttribute("tabindex", "0");
        tile.setAttribute("role", "button");
        const label = st.name || appName;
        tile.setAttribute("aria-label", `${label}（最小化，点按还原）`);
        const img = document.createElement("img");
        img.src = (icon && icon.src) || GENERIC_APP_ICON;
        img.alt = appName;
        img.draggable = false;
        const cap = document.createElement("span");
        cap.className = "dock-min-cap";
        cap.textContent = label;
        tile.append(img, cap);
        tile.addEventListener("click", () => {
            restoreFromDock(w, appName, tile);
        });
        tile.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                restoreFromDock(w, appName, tile);
            }
        });
        tile.addEventListener("contextmenu", (e) => {
            if (isNativeContextMenuEnabled()) return;
            e.preventDefault();
            e.stopPropagation();
            createContextMenu(e.clientX, e.clientY, [
                { label: "还原", action: () => restoreFromDock(w, appName, tile) },
                { label: "关闭", action: () => closeWindow(w) },
            ]);
        });
        minimizedEl.appendChild(tile);
    });
    refreshSeparators();
    if (typeof requestDockFrame === "function") requestDockFrame();
}

// 真正创建并启动应用：写状态、点亮指示灯、刷新菜单与运行区（动画分支与即时分支共用）
// file: 拖放打开时写入 OSFS 的 VFS 路径（可选），通过 openApp({file}) 交给插件。
function launchApp(img, light, app, file = null) {
    const altName = img.alt;
    // 站点型应用（manifest.link）：打开即跳宿主浏览器，没有窗口。
    // 不能点亮指示灯或写入运行区，否则会出现「有小圆点没有界面」；顶栏菜单也不该切过去。
    const linkRec = resolveAppRecord(app);
    if (linkRec && linkRec.manifest && typeof linkRec.manifest.link === "string" && linkRec.manifest.link) {
        openPluginApp(app, { light: null, centered: false }).catch((err) => {
            console.warn("[dock] 打开站点型应用失败：", app, err);
        });
        return;
    }
    // 同一应用的启动只能有一份在途：重复点击已经由上面的分支重播弹跳，不再排新的加载。
    if (launchPending.has(altName)) return;
    markLaunchPending(altName);
    appStatus[altName] = true;
    if (light) light.classList.add("on");
    if (!noMenuChanging.includes(altName)) updateMenu(app);
    // 先在内存里补入运行区顺序；真实窗口出现后 syncRunningApps 会以 DOM 为准收敛。
    if (altName !== TRASH && !favorites.includes(altName) && !runningOrder.includes(altName)) {
        runningOrder.push(altName);
    }
    scheduleRender();

    const resetOpening = () => {
        clearLaunchPending(altName);
        stopDockBounce(img);
        if (light) light.classList.remove("on");
        appStatus[altName] = false;
        syncRunningApps();
    };

    // 已注册插件直接走插件加载器：省掉 window.js 的一次动态 import 与旧模板路径判断。
    // 只有未注册 / 注册表还没就绪的条目才回退到旧式 create()。
    if (resolveAppRecord(app)) {
        openPluginApp(app, { light, centered: app === "计算器", file })
            .then((win) => { if (!win) resetOpening(); })
            .catch((err) => {
                console.warn("[dock] 启动应用失败：", app, err);
                resetOpening();
            });
        return;
    }
    create(legacyAppHtml(app), altName, light, app === "计算器");
}

// 应用关闭后的联动：运行区移除
function onAppClosed(altName) {
    clearLaunchPending(altName);
    const container = iconNodes.get(altName);
    stopDockBounce(container?.querySelector("img"));
    runningOrder = runningOrder.filter((name) => name !== altName);
    scheduleRender();
}

// 强制退出：忽略常规关闭流程，直接移除窗口并复位状态
function forceQuit(img, light, altName) {
    const win = document.getElementById(altName);
    try {
        if (win) {
            closeWindow(win);
        } else if (window.specialCloses[altName]) {
            window.specialCloses[altName]();
        }
    } catch (e) {
        console.warn("[dock] 强制退出异常：", altName, e);
        if (win) win.remove();
    }
    if (light) light.classList.remove("on");
    appStatus[altName] = false;
    onAppClosed(altName);
    // 兜底对账：上面按 getElementById 只关得掉同 id 的第一扇窗口，
    // 显示名冲突时（window.js:238-240 承认会发生）其余同插件窗口要靠对账收敛。
    syncRunningApps();
}

// 退出应用：关闭对应窗口（特殊应用走专用关闭逻辑）
function quitApp(img, light, altName) {
    if (window.specialCloses[altName]) {
        window.specialCloses[altName]();
        if (light) light.classList.remove("on");
        appStatus[altName] = false;
        onAppClosed(altName);
    } else {
        const win = document.getElementById(altName);
        if (win) {
            closeWindow(win);
            onAppClosed(altName);
        } else {
            // 标记为运行却已经没有窗口了（加载失败残留 / 关闭动画里又退出）：
            // 旧写法在这里什么都不做，于是 appStatus 永远停在 true、小圆点永远亮着，
            // 而这正是「有小圆点没界面」的那个老症状。就地复位并交给对账收敛。
            if (light) light.classList.remove("on");
            appStatus[altName] = false;
            onAppClosed(altName);
            syncRunningApps();
        }
    }
}

/**
 * 从程序坞取消固定（右键「从程序坞中移除」/ 拖出隐藏共用）。
 * 不再关闭已打开的窗口：macOS 的语义是「从程序坞移除」只撤图标，应用继续运行；
 * 运行中的应用会自然落到运行区，下次点它仍在。
 * @param {HTMLElement|null} img 图标（保留参数以兼容既有调用）
 * @param {string} altName 应用身份名
 */
function removeFromDock(img, altName) {
    if (DOCK_PROTECTED.includes(altName) || altName === TRASH) return;
    const idx = favorites.indexOf(altName);
    if (idx >= 0) favorites.splice(idx, 1);
    const rIdx = recentApps.indexOf(altName);
    if (rIdx >= 0) recentApps.splice(rIdx, 1);
    if (idx >= 0) saveFavorites();
    if (rIdx >= 0) saveRecents();
    // 让运行区重新按真实窗口收敛：取消固定的运行中应用会出现在运行区末尾。
    syncRunningApps();
}

// 在程序坞中保留：将当前运行（非收藏）应用加入收藏项并持久化
function keepInDock(altName) {
    if (favorites.includes(altName) || altName === TRASH) return;
    favorites.push(altName);
    runningOrder = runningOrder.filter((name) => name !== altName);
    saveFavorites();
    syncRunningApps();
}

// 打开系统设置（优先复用程序坞里的图标状态；不在程序坞时直接启动插件）
function openSettings() {
    const img = getDockIconImg("系统设置");
    if (img) {
        openApp(img, img.parentElement.querySelector(".light"), "系统设置");
        return;
    }
    if (resolveAppRecord("系统设置")) {
        if (!noMenuChanging.includes("系统设置")) updateMenu("系统设置");
        openPluginApp("系统设置", { light: null, centered: false });
        return;
    }
    if (!noMenuChanging.includes("系统设置")) updateMenu("系统设置");
    create(legacyAppHtml("系统设置"), "系统设置", null, false);
}

// 切换程序坞自动隐藏（写入走设置中枢，dock.js 不再自己 setItem）
function toggleAutoHide() {
    writeDockFlag("dock.autohide", "dock-autohide", !autoHide, "dock-autohide-change", (value) => {
        autoHide = value;
        clearTimeout(hideTimer);
        hideTimer = null;
        updateDockVisibility();
    });
}

/** 显示 / 隐藏「最近使用的应用程序」（右键菜单选项） */
function toggleRecentApps() {
    writeDockFlag("dock.show.recent", "dock-show-recent", !showRecentApps, "dock-show-recent-change", (value) => {
        showRecentApps = value;
        scheduleRender();
    });
}

/** 切换程序坞位置：设置中枢可用时走它，否则按旧事件形态落盘并补发。 */
function setDockPosition(pos) {
    if (!POSITIONS.includes(pos)) return;
    const api = window.__settings;
    if (api && typeof api.set === "function" && typeof api.has === "function" && api.has("dock.position")) {
        api.set("dock.position", pos, { source: "dock" });
    } else {
        safeSetItem("dock-position", pos);
        window.dispatchEvent(new CustomEvent("dock-position-change", { detail: pos }));
    }
    // 事件监听器也会应用一次；这里直接应用保证隐私模式 / 事件异常时界面仍然跟随。
    dockPosition = pos;
    applyDockPosition();
    applyDockSize();
}

/** 切换程序坞放大 */
function toggleDockZoom() {
    writeDockFlag("dock.zoom", "dock-zoom", !dockZoom, "dock-zoom-change", (value) => {
        dockZoom = value;
    });
}

/** 切换运行指示灯 */
function toggleDockIndicators() {
    writeDockFlag("dock.show.indicators", "dock-show-indicators", !showIndicators, "dock-show-indicators-change", (value) => {
        showIndicators = value;
        applyIndicators();
    });
}

// ===== 构建单个容器（应用图标 / 文件夹栈 / 废纸篓） =====
/** 语言切换后刷新已渲染容器的人读名字；只改 aria-label，身份 data-app / img.alt 保持中文原名不动。 */
function refreshDockLabels() {
    document.querySelectorAll(".dock .container[data-app]").forEach((c) => {
        c.setAttribute("aria-label", displayNameFor(c.dataset.app));
    });
}
/** 图标加载完成：清掉骨架态并记住路径，供下次冷启动在清单就绪前直接使用。 */
function markIconLoaded(app, img) {
    img.classList.remove("is-pending", "is-loading");
    img.classList.add("is-loaded");
    const src = img.getAttribute("src");
    if (src) rememberIcon(app, src);
}

/**
 * 图标路径 → 绝对 URL。
 * img.src 读回的是浏览器解析后的绝对地址，拿 `./mods/...` 这类相对路径与它比较
 * 永远不相等，会把「本来就是同一张图」误判成需要重设，于是同一位置二次请求、
 * 已解码的图标被打回加载态。统一走这里解析，两处比较才有同一个基准。
 * @param {string} src 图标路径
 * @returns {string} 绝对 URL（无法解析时原样返回，交给 img 自己处理）
 */
function absoluteIconSrc(src) {
    if (!src) return "";
    try {
        return new URL(src, document.baseURI).href;
    } catch (err) {
        return src;
    }
}

/**
 * 图标画面归一化系数：img -> number。
 *
 * 程序坞里的图标来自不同来源：有的四周留一圈透明边（实心内容只占画布 80%~87%），
 * 有的铺满整张画布。直接按同一个方框摆放，肉眼看到的图形就会一大一小。
 * 这里量出每张图「实心内容」的占比，再统一缩放（见 icon-artwork.js）。
 * 声明为 native 的图标自带留白或故意溢出画布，按原样摆放（系数 1）。
 */
const iconArtScales = new WeakMap();

/**
 * 量出某张图标的归一化系数并记到 img 上。
 * @param {string} app 应用身份名
 * @param {HTMLImageElement} img 图标
 * @param {string} src 图标路径
 */
function applyArtworkScale(app, img, src) {
    if (!src) return;
    if (getIconRenderForName(app) === "native") {
        iconArtScales.set(img, 1);
        requestDockFrame?.();
        return;
    }
    artworkScale(src).then((scale) => {
        // 量图期间图标可能已经换过源，此时的系数属于旧图，丢弃
        if (img.getAttribute("src") !== src) return;
        iconArtScales.set(img, scale);
        requestDockFrame?.();
    });
}

/**
 * 设置图标 src，并维护「骨架 → 已加载」的视觉状态。
 * - 清单未就绪且没有静态 / 缓存路径时保持无 src 的骨架，不显示通用占位图；
 * - 绝对 URL 相同则不重设，避免一次对账就把已解码的图标打回加载态。
 * @param {string} app 应用身份名
 * @param {HTMLImageElement} img 图标
 * @param {string} src 目标路径
 * @param {{force?: boolean}} [opts] force=true 时忽略 URL 相同判断（错误降级用）
 */
function setIconSrc(app, img, src, opts = {}) {
    if (!src) return;
    const absolute = absoluteIconSrc(src);
    if (!opts.force && img.src === absolute) {
        // 缓存命中 / 预加载完成时不会再派发 load，直接补上已加载态。
        if (img.complete && img.naturalWidth > 0) markIconLoaded(app, img);
        applyArtworkScale(app, img, src);
        return;
    }
    const pending = isIconPending(app, src);
    img.dataset.iconFallback = "";
    img.classList.toggle("is-pending", pending);
    img.classList.toggle("is-loading", !pending);
    img.classList.remove("is-loaded");
    if (pending) {
        // 不设置 src：空 src 会被解析成文档地址并触发一次无意义的请求。
        img.removeAttribute("src");
        return;
    }
    img.src = src;
    applyArtworkScale(app, img, src);
    if (img.complete && img.naturalWidth > 0) markIconLoaded(app, img);
}

/** 按当前注册表 / 静态表重新解析并设置某图标的 src。 */
function updateIconSrc(app, img, opts = {}) {
    setIconSrc(app, img, getIcon(app), opts);
}

/**
 * 取（必要时创建）某个应用的图标容器。
 * 同一应用在所有区（收藏 / 运行 / 最近 / 废纸篓）共用同一个节点，
 * 跨区移动只搬 DOM，不重新创建 <img>，因此不会重新下载或解码图标。
 * @param {string} app 应用身份名
 * @returns {HTMLElement}
 */
function ensureIcon(app) {
    let container = iconNodes.get(app);
    if (container) return container;
    container = makeContainer(app);
    iconNodes.set(app, container);
    return container;
}

function makeContainer(app) {
    const container = document.createElement("div");
    container.classList.add("container");
    container.dataset.app = app;
    // 可及性：程序坞项本质是一个按钮，此前只是一个挂了 mouseup 的 <img> ——
    // 读屏只念得出 alt 文本、没有「按钮」语义，Tab 也走不到它。
    // 现在容器自己成为可聚焦的按钮，<img> 退回纯装饰（alt 清空，避免重复朗读图标名）。
    container.setAttribute("role", "button");
    container.setAttribute("tabindex", "0");
    // aria-label 是给人/读屏看的显示名，跟随语言；container.dataset.app 仍是跨语言不变的身份主键
    container.setAttribute("aria-label", displayNameFor(app));

    const img = document.createElement("img");
    img.alt = app;
    img.draggable = false;
    // 程序坞首屏必在视口内，懒加载只会把请求推后、拖慢首帧，所以明确 eager；
    // 解码放到异步线程，避免图标解码占住主线程的首屏预算。
    img.loading = "eager";
    img.decoding = "async";
    if (app === "下载") img.dataset.folder = "1";
    if (app === TRASH) trashImg = img;
    img.addEventListener("load", () => markIconLoaded(app, img));
    img.addEventListener("error", () => {
        // 错误降级：先尝试静态内置 / macOS 资源库路径，最后才落到通用占位图。
        // 缓存里指向已卸载插件的旧路径也会走到这里，随后 plugins-ready 的校准
        // 会把它换回真实图标或由剪枝移除整个条目。
        const failed = img.getAttribute("src") || "";
        if (img.dataset.iconFallback === "2") {
            img.classList.remove("is-loading");
            return;
        }
        const staticSrc = staticIconFor(app);
        if (staticSrc && staticSrc !== failed) {
            img.dataset.iconFallback = "1";
            setIconSrc(app, img, staticSrc, { force: true });
            return;
        }
        if (failed !== GENERIC_APP_ICON) {
            img.dataset.iconFallback = "2";
            forgetIcon(app);
            setIconSrc(app, img, GENERIC_APP_ICON, { force: true });
            return;
        }
        img.classList.remove("is-loading");
    });
    // 首轮图标：注册表就绪 → 清单真实路径（内置应用命中静态表），否则退上次缓存，
    // 都没有则由 isIconPending 停在无 src 骨架（不先请求占位图）；plugins-ready 再校准。
    updateIconSrc(app, img);
    // 名称已经由容器的 aria-label 读出，图片本身对读屏不再是独立信息；
    // 但 alt 仍是本模块的**主键**（对账 / 菜单 / getIcon 全靠 img.alt 反查应用名）。
    img.setAttribute("aria-hidden", "true");
    container.appendChild(img);

    const light = document.createElement("div");
    light.classList.add("light");
    light.setAttribute("aria-hidden", "true");
    if (appStatus[app] === true) light.classList.add("on");
    container.appendChild(light);
    // 运行状态得让读屏听得见：aria-hidden 的指示灯只是视觉表达。
    if (appStatus[app] === true) container.setAttribute("aria-pressed", "true");

    // 红色标记（Badge）容器
    const badge = document.createElement("div");
    badge.className = "badge";
    badge.style.display = "none";
    badge.setAttribute("aria-hidden", "true");
    container.appendChild(badge);

    if (!showIndicators) container.classList.add("no-indicator");

    bindClickEvent(img, light, app, container);
    bindDropOpen(container, app);
    return container;
}

/** 该应用此刻是否算「运行中」（窗口存在或已标记运行；启动台是 fullscreen 特例）。 */
function isAppRunning(app) {
    if (!app || app === TRASH) return false;
    if (app === "启动台") return appStatus[app] === true;
    return appStatus[app] === true || !!document.getElementById(app);
}

/**
 * 右键菜单上下文：把当前状态与动作打包给 dock/menu.js。
 * 每次打开菜单时现场读取，避免菜单项缓存旧状态。
 */
function makeMenuContext(app, img, light) {
    return {
        state: {
            running: isAppRunning(app),
            favorite: favorites.includes(app),
            protected: DOCK_PROTECTED.includes(app),
            isApp: app !== TRASH && app !== "下载",
            // 登录时打开：目前无系统级开机启动机制，用 localStorage 记录每个应用的开关。
            loginAtStart: (() => {
                try { return localStorage.getItem("webstartos_dock_login_" + app) === "1"; }
                catch { return false; }
            })(),
            showRecentApps,
            autoHide,
            dockZoom,
            showIndicators,
            dockPosition,
        },
        actions: {
            open: () => openApp(img, light, app),
            quit: () => quitApp(img, light, app),
            forceQuit: () => forceQuit(img, light, app),
            remove: () => removeFromDock(img, app),
            keep: () => keepInDock(app),
            emptyTrash: () => window.__menuActions?.emptyTrash?.(),
            openDownloads: () => navigateFinderTo("/下载"),
            openSettings: () => openSettings(),
            toggleRecents: () => toggleRecentApps(),
            setPosition: (pos) => setDockPosition(pos),
            toggleZoom: () => toggleDockZoom(),
            toggleIndicators: () => toggleDockIndicators(),
            toggleAutoHide: () => toggleAutoHide(),
            resetLayout: () => resetDockLayout(),
            // 隐藏该应用的全部窗口（macOS「隐藏」= 收起当前应用的所有窗口，非退出）。
            hide: () => {
                document.querySelectorAll("body > .window").forEach((w) => {
                    if (!isWindowElement(w)) return;
                    const same = baseWindowIdOf(w) === app || (w.dataset && w.dataset.appId === app);
                    if (same && !isMinimized(w)) setMinimized(w, true);
                });
            },
            // 在访达中显示应用（/应用程序）。
            showInFinder: () => navigateFinderTo("/应用程序"),
            // 显示简介：合成 /应用程序/<appId> 条目交给全局简介面板。
            showInfo: () => {
                import("./core/getInfo.js").then(({ GetInfo }) => {
                    GetInfo.open([{ path: "/应用程序/" + app, name: displayNameFor(app), type: "app" }]);
                });
            },
            // 登录时打开：读写本地开关（本环境无真实开机启动钩子，记录用户意图）。
            toggleLoginAtStart: () => {
                const key = "webstartos_dock_login_" + app;
                const next = localStorage.getItem(key) !== "1";
                try {
                    if (next) localStorage.setItem(key, "1");
                    else localStorage.removeItem(key);
                } catch { /* 隐私模式下写入失败：保持本次会话的内存态即可 */ }
            },
        },
    };
}

// 绑定应用图标的键盘激活与右键菜单；鼠标左键激活由 dock/drag.js 统一处理。
function bindClickEvent(img, light, app, container) {
    // F-08：长按 / ⌥点按弹出应用窗口缩略条时，抑制紧随其后的一次「松开即打开」，
    // 否则缩略条会和应用启动同时发生（dock/drag.js 在抬起时调 _dockOpen）。
    let suppressOpen = false;
    const open = () => {
        if (isDragging) return;
        if (suppressOpen) { suppressOpen = false; return; }
        // 缩略条开着时点任意 Dock 图标先收条：app-windows 的点外关闭放过 #dock，
        // Dock 内的收条由这里统一负责。
        if (isStripOpen()) closeStrip();
        // F-08：⌥点按在按下时由 bindAppWindowsEntry 登记，这里消费 —— 打开缩略条
        // 而不是启动应用。drag.js 的 pointerup 挂在 window 捕获阶段，比条入口的
        // 冒泡 handler 先到，只能拦在 open() 这个唯一咽喉位。
        if (iconAltPress && iconAltPress.container === container) {
            iconAltPress = null;
            if (openAppWindowsStrip(app, container, img.src)) return;
        }
        if (img.dataset.folder) {
            openStack(app, img);
            return;
        }
        openApp(img, light, app);
    };
    // 供 dock/drag.js 在「按下 → 松开且未拖动」时调用，避免它自己再理解打开逻辑。
    container._dockOpen = open;
    bindAppWindowsEntry(container, img, app, () => { suppressOpen = true; });
    // 键盘通路：挂了 tabindex 不等于能激活。Chrome 不会给非 <button> 元素
    // 自动合成 click，所以 Enter / Space 要自己接（Space 还要拦住页面滚动）。
    container.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            open();
        }
    });
    container.addEventListener("contextmenu", (e) => {
        if (isNativeContextMenuEnabled() || isDragging) return;
        e.preventDefault();
        e.stopPropagation();
        hideTip();
        // macOS：右键运行中的应用先弹出它的窗口列表（缩略条），和菜单合并展示。
        // 有窗口时打开缩略条；无窗口（如废纸篓 / 文件夹栈 / 未启动应用）时回退到普通菜单。
        if (openAppWindowsStrip(app, container, img.src)) return;
        createContextMenu(e.clientX, e.clientY, buildAppMenuItems(app, makeMenuContext(app, img, light)));
    });
}

// ===== F-08：Dock 图标「应用窗口缩略条」入口 =====

/**
 * ⌥按下的登记位：{ container, app, img }。bindAppWindowsEntry 的 pointerup 挂在
 * 冒泡阶段，而 dock/drag.js 的激活判定在 window 捕获阶段先到 —— 所以「⌥点按开条」
 * 由 bindClickEvent 的 open()（捕获先经的唯一咽喉）消费，这里只负责登记与清理。
 */
let iconAltPress = null;

/**
 * ⌥点按 / 长按图标 → 弹出该应用全部窗口的缩略条（wm/app-windows.js）。
 * - 长按 DOCK_WINDOWS_PRESS_MS（常量在 wm/frame.js，与绿键悬停时长同一常量区）；
 *   期间移动超过 8px 视为拖动排序，取消计时，不给排序抢戏；
 * - ⌥点按：按下登记 iconAltPress，drag.js 捕获阶段的 onActivate → open() 里消费；
 * - 真正打开了缩略条才抑制本次的「松开即打开」（onSuppress 由 bindClickEvent 注入）；
 * - 该应用没有窗口时什么都不弹（macOS 对非运行应用同样无反应），正常点按路径不受影响。
 * @param {HTMLElement} container Dock 图标容器
 * @param {HTMLImageElement} img 图标（src 给无快照窗口当占位）
 * @param {string} app 应用身份名
 * @param {() => void} onSuppress 抑制随后一次 _dockOpen 的回调
 */
function bindAppWindowsEntry(container, img, app, onSuppress) {
    let pressTimer = null;
    let pressed = null;
    const clear = () => {
        if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    };
    const reset = () => {
        clear();
        pressed = null;
        if (iconAltPress && iconAltPress.container === container) iconAltPress = null;
    };
    container.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        if (isDragging) return;
        if (img.dataset && img.dataset.folder) return; // 堆叠文件夹走自己的打开逻辑
        if (app === TRASH) return;                     // 废纸篓不是应用
        pressed = { x: e.clientX, y: e.clientY, alt: e.altKey };
        if (e.altKey) iconAltPress = { container, app, img };
        if (DOCK_WINDOWS_PRESS_MS > 0) {
            pressTimer = setTimeout(() => {
                pressTimer = null;
                // 拖拽已开始时不能再弹窗口条：慢速拖动可能在 pressTimer 触发前
                // 越过阈值进入拖拽，此时长按条是多余的。
                if (isDragging) return;
                // 长按先开条：随后的 onActivate → open() 被 suppressOpen 拦下一次「打开」
                if (openAppWindowsStrip(app, container, img.src)) onSuppress();
            }, DOCK_WINDOWS_PRESS_MS);
        }
    });
    container.addEventListener("pointermove", (e) => {
        if (!pressed) return;
        if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 8) reset();
    });
    // ⌥点按的条已在 open()（捕获阶段）开过；长按的条由计时器开过并置 suppressOpen。
    // 抬起只剩清理职责（清计时器与 Alt 登记）。
    container.addEventListener("pointerup", reset);
    container.addEventListener("pointercancel", reset);
    container.addEventListener("pointerleave", reset);
}

// 拖文件到图标上打开：仅接受来自操作系统/桌面的真实文件（Files 类型）拖放。
// 程序坞内部排序已改为 Pointer Events，不会再产生 HTML5 drag 事件。
function bindDropOpen(container, app) {
    container.addEventListener("dragover", (e) => {
        if (hasFiles(e)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            container.classList.add("drop-target");
        }
    });
    container.addEventListener("dragleave", () => container.classList.remove("drop-target"));
    container.addEventListener("drop", async (e) => {
        container.classList.remove("drop-target");
        if (!hasFiles(e)) return;
        e.preventDefault();
        // P0-4 废纸篓专属分支：拖 OS 文件进废纸篓 = 把内容写进 /废纸篓（真落库，
        // 图标随内容变满，访达可见、可清倒），而不是「用废纸篓打开」。
        if (app === TRASH) {
            const files = Array.from(e.dataTransfer.files || []);
            if (!files.length) return;
            const { dropFileToTrash } = await import("./trash.js");
            let okCount = 0;
            for (const f of files) {
                try { const r = await dropFileToTrash(f); if (r.ok) okCount++; } catch (err) { /* 权限未批：静默跳过，图标态刷新会如实反映 */ }
            }
            if (tip) {
                tip.textContent = i18n.t("dock.trashMoved", "已移入废纸篓（{n} 项）").replace("{n}", String(okCount));
                tip.style.display = "block";
                tip.style.opacity = "1";
                setTimeout(hideTip, 1400);
            }
            return;
        }
        const files = Array.from(e.dataTransfer.files || []);
        if (!files.length) return;
        const label = files[0]?.name || e.dataTransfer.getData("text/plain") || "";
        const img = container.querySelector("img");
        const light = img ? img.parentElement.querySelector(".light") : null;

        // 文件夹栈（下载）：拖文件到 Dock 文件夹图标 = 把文件存进该文件夹（macOS 同款），
        // 而不是「用文件夹打开」。
        if (app === "下载" || (img && img.dataset && img.dataset.folder)) {
            const saved = await writeDroppedFilesToFolder(files, "/下载");
            if (tip && saved.length) {
                tip.textContent = i18n.t("dock.droppedIntoFolder", "已添加到“{name}”（{n} 项）")
                    .replace("{name}", app).replace("{n}", String(saved.length));
                tip.style.display = "block";
                tip.style.opacity = "1";
                setTimeout(hideTip, 1400);
            }
            return;
        }

        // 普通应用：先把系统文件真正写进 VFS，再把路径通过 openApp({file}) 交给应用。
        // openApp 会同时覆盖「应用未启动」与「已在运行」两种情况（后者由 announceFile 递交）。
        let paths = [];
        try {
            paths = await writeDroppedFilesToFolder(files, "/下载");
        } catch (err) {
            console.warn("[dock] 保存拖入文件失败：", app, err);
        }
        // 拖放打开不是点击：只启动，不弹跳；file 为写入后的 VFS 路径。
        if (img) openApp(img, light, app, false, paths[0] || null);
        if (tip) {
            tip.textContent = i18n.t("dock.openWith", "用 {app} 打开 {name}")
                .replace("{app}", app).replace("{name}", label);
            tip.style.display = "block";
            tip.style.opacity = "1";
            // 定时后统一走 hideTip：停止跟随循环并清理透明度残留
            setTimeout(hideTip, 1400);
        }
    });
}

/**
 * 把系统拖入的文件写进 OSFS 的一个目录，返回写入后的 VFS 路径数组。
 * 文件名冲突时用 a (1).txt 顺延（与废纸篓一致），避免覆盖已有文件。
 * @param {FileList|File[]} files
 * @param {string} dir OSFS 目录绝对路径（如 "/下载"）
 * @returns {Promise<string[]>}
 */
async function writeDroppedFilesToFolder(files, dir) {
    const { OSFS } = await import("./osfs.js");
    await OSFS.mkdir(dir);
    let entries = [];
    try { entries = await OSFS.list(dir); } catch { entries = []; }
    const taken = new Set((entries || []).map((e) => e.name));
    const unique = (base) => {
        const name = base || "未命名文件";
        if (!taken.has(name)) { taken.add(name); return name; }
        const dot = name.lastIndexOf(".");
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : "";
        let i = 1;
        while (taken.has(stem + " (" + i + ")" + ext)) i++;
        const result = stem + " (" + i + ")" + ext;
        taken.add(result);
        return result;
    };
    const paths = [];
    for (const file of files) {
        try {
            paths.push(await OSFS.write(dir + "/" + unique(file.name), file));
        } catch (err) {
            console.warn("[dock] 写入拖入文件失败：", file.name, err);
        }
    }
    return paths;
}

function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    return Array.from(dt.types || []).includes("Files");
}

// 右键菜单已拆到 dock/menu.js；容器与空白区的绑定在 makeContainer / init 中完成。

let tipListenerBound = false;
let tipRafId = null; // 悬浮提示位置跟随循环句柄（全局唯一，避免 rAF 堆积）
let transientTipTimer = 0;
let transientTipUntil = 0;
// 悬浮提示的悬停延迟：macOS 指针停在图标上约半秒后才浮出标签。
// 延迟期间持续命中同一图标才显示；移开或切换图标则重新计时。
const DOCK_TIP_HOVER_DELAY_MS = 500;
let tipHoverTimer = 0;
let tipHoverTarget = null;

/**
 * 在拖放落点附近短暂显示一条说明（如「运行中的应用不能从程序坞移除」）。
 * 复用 Dock 的 .tip 气泡，不改动全局鼠标跟随状态。
 * @param {string} text 文案
 * @param {number} x 视口横坐标
 * @param {number} y 视口纵坐标
 */
function showTransientTip(text, x, y) {
    if (!tip) return;
    hideTip();
    clearTimeout(transientTipTimer);
    tip.textContent = text;
    tip.style.display = "block";
    tip.style.visibility = "visible";
    tip.style.opacity = "1";
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    tip.style.left = `${Math.max(8, Math.min(x - width / 2, window.innerWidth - width - 8))}px`;
    tip.style.top = `${Math.max(8, y - height - 12)}px`;
    transientTipUntil = Date.now() + 1400;
    transientTipTimer = setTimeout(hideTip, 1400);
}

function hideTip() {
    currentImg = null;
    clearTimeout(transientTipTimer);
    transientTipTimer = 0;
    transientTipUntil = 0;
    clearTimeout(tipHoverTimer);
    tipHoverTimer = 0;
    tipHoverTarget = null;
    if (tipRafId) { cancelAnimationFrame(tipRafId); tipRafId = null; }
    if (tipCheckRafId) { cancelAnimationFrame(tipCheckRafId); tipCheckRafId = null; }
    if (tip) {
        tip.style.display = "none";
        tip.style.visibility = "visible";
        tip.style.opacity = ""; // 清理拖放/菜单操作残留的透明度，避免下一次显示异常
    }
}

// 跟随当前图标实时位置（放大动画期间矩形不断变化），全局只存在一条 rAF 循环，杜绝堆积。
// 成本要点（防强制同步布局）：① 提示条尺寸仅在文本变化时重测；② 几何全部读完才写样式；
// ③ 位置没变就不写；④ 标签页不可见时不排帧（隐藏页 rAF 会被暂停，续帧等于空转）。
let tipMeasuredW = -1, tipMeasuredH = -1, tipMeasuredFor = null;
let tipLastX = null, tipLastY = null;
function updateTipPosition() {
    if (tipRafId) { cancelAnimationFrame(tipRafId); tipRafId = null; }
    if (!currentImg || !tip || dock.classList.contains("hidden")) return;
    const rect = currentImg.getBoundingClientRect();
    // 文本一变，提示条宽度就变（"访达" 与 "Safari浏览器" 差好几倍），此时必须重量
    const label = tip.textContent;
    if (tipMeasuredFor !== label) {
        tipMeasuredW = tip.offsetWidth;
        tipMeasuredH = tip.offsetHeight;
        tipMeasuredFor = label;
    }
    let nextLeft;
    let nextTop;
    if (dockPosition === "left" || dockPosition === "right") {
        // 侧边程序坞：提示紧贴图标旁（间距 8px），垂直居中于图标
        nextLeft = dockPosition === "left" ? rect.right + 8 : rect.left - tipMeasuredW - 8;
        nextTop = rect.top + rect.height / 2 - tipMeasuredH / 2;
    } else {
        // 底部程序坞：提示紧贴图标上方（间距 8px），利用实测高度避免箭头压住图标
        nextLeft = rect.left + rect.width / 2 - tipMeasuredW / 2;
        nextTop = rect.top - tipMeasuredH - 8;
    }
    if (nextLeft !== tipLastX || nextTop !== tipLastY) {
        tip.style.left = nextLeft + "px";
        tip.style.top = nextTop + "px";
        tipLastX = nextLeft;
        tipLastY = nextTop;
    }
    if (document.hidden) return;   // 隐藏页里 rAF 不派发，续帧只是把句柄空挂一帧
    tipRafId = requestAnimationFrame(updateTipPosition);
}

// 鼠标位置缓存：mousemove 只记录坐标，几何命中判断在 rAF 内执行（读写批处理防 FSL）
let tipMouseX = 0, tipMouseY = 0;
let tipCheckRafId = null;

// 悬浮提示几何命中（每帧至多一次，由 bindGlobalTip 的 rAF 调度驱动）
function checkTipHit() {
    tipCheckRafId = null;
    // 拖出被拒绝时显示的说明气泡有固定停留时间，不被下一次鼠标移动立刻顶掉。
    if (transientTipUntil && Date.now() < transientTipUntil) return;
    if (isDragging || lpOverDock || !tip || dock.classList.contains("hidden")) { hideTip(); return; }
    // 右键菜单打开期间不显示 Dock 悬浮提示：菜单可能盖住程序坞，几何命中会
    // 把「指针在菜单上」误判成「悬停在图标上」，提示条（9999）会压在菜单（9620）上。
    if (document.querySelector("div.menu.contextmenu")) { hideTip(); return; }
    const r = dock.getBoundingClientRect();
    const overDock = tipMouseX >= r.left && tipMouseX <= r.right &&
        tipMouseY >= r.top && tipMouseY <= r.bottom;
    if (!overDock) { hideTip(); return; }
    // 几何命中：遍历程序坞图标，判断鼠标是否落在某图标矩形内。
    // 不依赖 e.target —— 当窗口（z-index 高于程序坞）覆盖程序坞区域时，
    // e.target 为窗口元素，closest 失效导致提示丢失；改用几何判断始终命中图标。
    // 复用 refreshIconList 维护的 imgs 缓存，避免每次鼠标移动都全量 querySelectorAll。
    let hit = null;
    for (const img of imgs) {
        const rect = img.getBoundingClientRect();
        if (tipMouseX >= rect.left && tipMouseX <= rect.right &&
            tipMouseY >= rect.top && tipMouseY <= rect.bottom) {
            hit = img;
            break;
        }
    }
    if (hit) {
        // 悬停延迟：macOS 不是「一碰就浮出」，而是指针停留约半秒后才显示标签。
        // 切换到新图标重新计时；只有延迟结束仍在命中同一图标时才显示。
        if (tipHoverTarget !== hit) {
            clearTimeout(tipHoverTimer);
            tipHoverTarget = hit;
            tipHoverTimer = setTimeout(() => {
                tipHoverTimer = 0;
                // tipHoverTarget 记录「正在悬停」的图标，延迟结束时仍在命中同一图标才显示。
                if (tipHoverTarget === hit && tip && !isDragging && !lpOverDock &&
                    !dock.classList.contains("hidden") &&
                    !document.querySelector("div.menu.contextmenu")) {
                    // currentImg 决定提示条跟随哪个图标（updateTipPosition 用它取矩形）。
                    currentImg = hit;
                    // 固定动态没有应用身份：提示文本取 data-dock-tip（动态标题），
                    // 也不再对通知标题做应用预取，否则会去解析一个不存在的应用。
                    tip.textContent = hit.dataset.dockTip || displayNameFor(hit.alt); // alt 是身份，提示显示当前语言名
                    tip.style.display = "block";
                    tip.style.visibility = "visible";
                    tip.style.opacity = "";
                    // 显示时预取该应用的 HTML / CSS / 入口脚本，点击时启动更快。
                    if (!hit.dataset.dockTip) prefetchApp(hit.alt);
                    updateTipPosition();
                }
            }, DOCK_TIP_HOVER_DELAY_MS);
        }
        // 已在延迟后显示的图标只跟随位置，不重复重置文本。
        if (currentImg === hit) updateTipPosition();
    } else {
        hideTip();
    }
}

// 程序坞范围内**唯一**的 document 级 mousemove 监听：窗口（z-index 更高）覆盖程序坞时
// 会截走 dock 内 img 的 mouseover/mouseout，document 级不受遮挡影响。
// 自动隐藏、悬浮提示、放大动画共用此监听，各自只「记坐标 + 唤醒一帧」，计算留在 rAF 里。
const pointerMoveHooks = [];
function bindGlobalTip() {
    if (tipListenerBound) return;
    tipListenerBound = true;
    document.addEventListener("mousemove", (e) => {
        const x = e.clientX;
        const y = e.clientY;
        tipMouseX = x;
        tipMouseY = y;
        if (tipCheckRafId == null) tipCheckRafId = requestAnimationFrame(checkTipHit);
        if (autoHide) handleAutoHide(x, y);
        for (let i = 0; i < pointerMoveHooks.length; i += 1) pointerMoveHooks[i](x, y);
    });
}

// 供启动台调用：确保应用出现在程序坞（运行区）；已存在则忽略
export function addToDock(app) {
    const altName = app.endsWith("_Folder") ? app.split("_")[0] : app;
    if (document.querySelector(`#dock img[alt="${cssEscape(altName)}"]`)) return;
    if (favorites.includes(altName)) return;
    addToRunning(altName);
}

function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\]/g, "\\$&");
}

// ===== 启动台应用拖入程序坞 =====
// 启动台是 Pointer 拖拽（没有 HTML5 drag），所以这里不挂 drop 事件，而是暴露几何命中 +
// 预览槽 + 落位接口：启动台每帧告知指针位置，Dock 负责开缝、高亮和最终写入收藏区。
let lpOverDock = false;
let lpDropName = "";
let lpGapEl = null;
let lpArrivingApp = "";

/** 指针是否在程序坞面板内；自动隐藏时不接受投放。 */
export function isPointInDock(x, y) {
    if (dock.classList.contains("hidden")) return false;
    const r = dock.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
    // 废纸篓是删除目标，不是固定目标：拖到它上面不当作投放收藏区。
    const t = trashEl.getBoundingClientRect();
    if (x >= t.left && x <= t.right && y >= t.top && y <= t.bottom) return false;
    return true;
}

function favoriteCells() {
    return Array.from(favoritesEl.children).filter(
        (el) => el.classList.contains("container") && el.dataset.app
    );
}

/** 按指针横坐标换算收藏区插入位（favorites 下标，含被隐藏的条目）。 */
function favoriteIndexAt(x) {
    for (const el of favoriteCells()) {
        const r = el.getBoundingClientRect();
        if (x < r.left + r.width / 2) {
            const idx = favorites.indexOf(el.dataset.app);
            return idx < 0 ? favorites.length : idx;
        }
    }
    return favorites.length;
}

/** 收藏区最靠后的受保护项之后才是可插入区：访达 / 启动台不能被挤到后面。 */
function clampFavoriteIndex(index) {
    let min = 0;
    DOCK_PROTECTED.forEach((app) => {
        const i = favorites.indexOf(app);
        if (i >= 0) min = Math.max(min, i + 1);
    });
    return Math.max(min, Math.min(index, favorites.length));
}

function favoriteCellForIndex(index) {
    const at = clampFavoriteIndex(index);
    for (const el of favoriteCells()) {
        const idx = favorites.indexOf(el.dataset.app);
        if (idx >= at) return el;
    }
    return null;
}

/** 在收藏区插一个 0 宽占位槽，下一帧撑到图标宽度，形成「让位开缝」。 */
function placeLpGap(index) {
    if (!favoritesEl.isConnected) return;
    if (!lpGapEl) {
        // 上一次预览的回缩动画可能还没走完：先清掉遗留槽，避免同时出现两个缝。
        favoritesEl.querySelectorAll(".dock-gap").forEach((el) => el.remove());
        lpGapEl = document.createElement("div");
        lpGapEl.className = "dock-gap";
        lpGapEl.setAttribute("aria-hidden", "true");
    }
    const gap = lpGapEl;
    const target = favoriteCellForIndex(index);
    if (gap.parentElement !== favoritesEl || gap.nextElementSibling !== target) {
        favoritesEl.insertBefore(gap, target);
    }
    if (!gap.classList.contains("open")) {
        requestAnimationFrame(() => {
            if (gap.isConnected) gap.classList.add("open");
        });
    }
}

/** 收起占位槽；immediate = 落位时立刻腾出真实位置，不做回缩动画。 */
function removeLpGap(immediate) {
    const gap = lpGapEl;
    lpGapEl = null;
    if (!gap) return;
    gap.classList.remove("open");
    if (immediate) { gap.remove(); return; }
    setTimeout(() => gap.remove(), 200);
}

/**
 * 拖拽经过程序坞：高亮底栏并为可投放的应用开缝。
 * @param {string} name 应用身份名
 * @param {string} kind 启动台条目类型（app / folder）
 * @param {number} x 指针横坐标
 * @param {number} y 指针纵坐标
 * @returns {{ok: boolean, reason?: string, index?: number}}
 */
export function previewDockDrop(name, kind, x, y) {
    if (!isPointInDock(x, y)) {
        cancelDockPreview();
        return { ok: false, reason: "outside" };
    }
    lpOverDock = true;
    dock.classList.add("dock-drop-target");
    hideTip();
    if (kind !== "app") {
        removeLpGap();
        lpDropName = "";
        return { ok: false, reason: "unsupported" };
    }
    if (favorites.includes(name)) {
        removeLpGap();
        lpDropName = "";
        return { ok: false, reason: "duplicate" };
    }
    lpDropName = name;
    const index = favoriteIndexAt(x);
    placeLpGap(index);
    return { ok: true, index };
}

/** 指针继续移动时重算插入位（缝跟着走）。 */
export function updateDockPreview(x, y) {
    if (!lpOverDock) return;
    if (!isPointInDock(x, y)) {
        cancelDockPreview();
        return;
    }
    if (lpDropName) placeLpGap(favoriteIndexAt(x));
}

/** 取消预览：收高亮和占位槽，不写入任何数据。 */
export function cancelDockPreview() {
    lpOverDock = false;
    lpDropName = "";
    dock.classList.remove("dock-drop-target");
    removeLpGap(false);
}

/**
 * 松手落位：写入收藏区并持久化，返回目标图标的屏幕矩形，供启动台把幽灵飞进去。
 * 失败只在程序坞气泡里说明原因，不抛错、不影响启动台原有排序逻辑。
 * @param {string} name 应用身份名
 * @param {string} kind 条目类型
 * @param {number} x 指针横坐标
 * @param {number} y 指针纵坐标
 * @returns {{ok: boolean, reason?: string, target?: DOMRect}}
 */
export function commitDockDrop(name, kind, x, y) {
    if (!lpOverDock && !isPointInDock(x, y)) {
        cancelDockPreview();
        return { ok: false, reason: "outside" };
    }
    const index = favoriteIndexAt(x);
    cancelDockPreview();

    if (kind !== "app") {
        showTransientTip(i18n.t("dock.appUnsupported", "此项目不能固定到程序坞"), x, y);
        return { ok: false, reason: "unsupported" };
    }
    if (favorites.includes(name)) {
        showTransientTip(
            i18n.t("dock.appDuplicate", "“{name}”已在程序坞中").replace("{name}", displayNameFor(name)),
            x, y
        );
        return { ok: false, reason: "duplicate" };
    }

    const at = clampFavoriteIndex(index);
    // 与 keepInDock 一致：固定进收藏区后，运行区不再重复显示同一应用。
    const previousRunning = runningOrder;
    runningOrder = runningOrder.filter((n) => n !== name);
    favorites.splice(at, 0, name);
    if (!saveFavorites()) {
        favorites.splice(at, 1);
        runningOrder = previousRunning;
        showTransientTip(i18n.t("dock.appStorage", "保存失败，应用未能固定"), x, y);
        logDock("启动台拖入程序坞写入存储失败", { app: name });
        return { ok: false, reason: "storage" };
    }

    // 真实图标先渲染但隐形，等幽灵飞到目标位置后再显形并弹跳。
    lpArrivingApp = name;
    renderAll();
    const container = iconNodes.get(name);
    if (container && container.isConnected) container.classList.add("dock-arriving");
    let target = container ? container.getBoundingClientRect() : null;
    if (!target || !target.width) {
        const img = container ? container.querySelector("img") : null;
        target = img ? img.getBoundingClientRect() : null;
    }
    logDock("启动台应用已固定到程序坞", { app: name, index: at });
    return { ok: true, target };
}

/** 幽灵落定：撤掉隐形标记并播放一次程序坞弹跳。 */
export function completeDockDrop(name) {
    const app = name || lpArrivingApp;
    lpArrivingApp = "";
    if (!app) return;
    const container = iconNodes.get(app);
    if (!container || !container.isConnected) return;
    container.classList.remove("dock-arriving");
    const img = container.querySelector("img");
    if (img) playDockBounce(container, img, false);
}

// ===== 收藏项顺序读写 =====
function loadFavorites() {
    try {
        const saved = JSON.parse(localStorage.getItem(DOCK_ORDER_KEY));
        if (Array.isArray(saved) && saved.length) {
            favorites = saved
                .map(k => (k === "下载_Folder" ? "下载" : k))
                .filter(k => k !== "hr" && k !== TRASH);
            ensureProtectedFavorites();
            return;
        }
    } catch (e) { /* 忽略损坏缓存 */ }
    favorites = [...FAVORITE_DEFAULTS];
    ensureProtectedFavorites();
}

// 确保受保护应用（访达 / 启动台）始终驻留收藏区：曾被旧版本移除的，
// 加载时按默认相对位置补回并持久化，避免每次加载重复发现缺失。
function ensureProtectedFavorites() {
    let changed = false;
    DOCK_PROTECTED.forEach((app) => {
        if (favorites.includes(app)) return;
        const defIdx = FAVORITE_DEFAULTS.indexOf(app);
        if (defIdx < 0) return; // 受保护项不在默认集合则跳过（理论上不会发生）
        // 按 FAVORITE_DEFAULTS 的相对顺序插入：找到当前收藏里第一个默认位置更靠后的项，插到它前面
        let insertAt = favorites.length;
        for (let i = 0; i < favorites.length; i++) {
            const curDefIdx = FAVORITE_DEFAULTS.indexOf(favorites[i]);
            if (curDefIdx >= 0 && curDefIdx > defIdx) {
                insertAt = i;
                break;
            }
        }
        favorites.splice(insertAt, 0, app);
        changed = true;
    });
    if (changed) saveFavorites();
}

/**
 * 持久化收藏顺序（配额安全写入，理由见 safeSetItem）。
 * @returns {boolean} 是否写入成功
 */
function saveFavorites() {
    return safeSetItem(DOCK_ORDER_KEY, JSON.stringify(favorites));
}

// ===== 渲染：收藏 / 运行 / 最近使用 / 废纸篓共用同一批图标节点 =====
/**
 * 当前程序坞需要保留图标缓存的应用集合（用于 localStorage 提示剪枝）。
 * @returns {Set<string>}
 */
function collectDockApps() {
    return new Set([...favorites, ...recentApps, ...runningOrder, TRASH]);
}

/** 收集尚未被任何区引用、且已脱离文档的图标缓存，避免 Map 随运行历史无限增长。 */
function pruneIconNodes() {
    const keep = collectDockApps();
    iconNodes.forEach((container, app) => {
        if (keep.has(app)) return;
        if (container.isConnected) return;
        iconNodes.delete(app);
    });
}

/** 按 appStatus / 真实窗口刷新所有图标的运行指示灯与 aria-pressed。 */
function updateLights() {
    iconNodes.forEach((container, app) => {
        if (!container.isConnected) return;
        const light = container.querySelector(".light");
        if (light) light.classList.toggle("on", isAppRunning(app));
        if (isAppRunning(app)) container.setAttribute("aria-pressed", "true");
        else container.removeAttribute("aria-pressed");
        container.classList.toggle("no-indicator", !showIndicators);
    });
}

/**
 * 只有子节点序列真的变了才 replaceChildren。
 * 全量替换即使节点复用也会先摘再插，触发一次布局并打断 CSS 过渡。
 */
function syncSection(parent, nodes) {
    const kids = parent.children;
    if (kids.length === nodes.length) {
        let same = true;
        for (let i = 0; i < nodes.length; i += 1) {
            if (kids[i] !== nodes[i]) { same = false; break; }
        }
        if (same) return;
    }
    parent.replaceChildren(...nodes);
}

/**
 * 全量重排：只搬动已缓存的容器节点，不重建 <img>。
 * 各区归属完全由 favorites / runningOrder / recentApps / appStatus 决定，
 * 不再依赖「上一次哪个区有节点」这种手工搬运状态。
 */
function renderAll() {
    if (isDragging) {
        renderPendingWhileDragging = true;
        return;
    }
    renderScheduled = false;
    renderPendingWhileDragging = false;

    const running = runningOrder.filter((name) =>
        name !== TRASH && !favorites.includes(name) && isAppRunning(name) && !isDisabledApp(name)
    );
    runningOrder = running;

    // 被禁用的应用不出现在程序坞：收藏仍保留在原顺序里（不删数据），重新启用后回到原位。
    syncSection(favoritesEl, favorites.filter((name) => !isDisabledApp(name)).map(ensureIcon));
    // 启动台投放的图标在幽灵飞入前保持隐形，落定由 completeDockDrop 收尾。
    if (lpArrivingApp) {
        const arriving = iconNodes.get(lpArrivingApp);
        if (arriving && arriving.isConnected) arriving.classList.add("dock-arriving");
    }

    // 固定动态：顺序即固定顺序，容器按 id 缓存复用。
    syncSection(notifEl, listPinnedNotifications().map(ensureNotifIcon));

    const runningSet = new Set(running);
    syncSection(runningEl, running.map(ensureIcon));

    const recents = showRecentApps
        ? recentApps
            .filter((name) => name !== TRASH && !favorites.includes(name) && !runningSet.has(name) && !isDisabledApp(name))
            .slice(0, 3)
        : [];
    syncSection(recentEl, recents.map(ensureIcon));

    syncSection(trashEl, [ensureIcon(TRASH)]);

    updateLights();
    refreshSeparators();
    refreshIconList();
    pruneIconNodes();
    pruneNotifNodes();
}

/** 合帧渲染：一次事件循环内的多次数据变化只重排一次 DOM。 */
function scheduleRender() {
    if (isDragging) {
        renderPendingWhileDragging = true;
        return;
    }
    if (renderScheduled) return;
    renderScheduled = true;
    queueMicrotask(() => {
        if (!renderScheduled) return;
        if (isDragging) {
            renderScheduled = false;
            renderPendingWhileDragging = true;
            return;
        }
        renderAll();
    });
}

/**
 * 把应用补进运行区顺序并重绘。
 * 真实运行态仍由 syncRunningApps 以窗口为准收敛，这里只负责即时反馈。
 * @param {string} altName 应用身份名
 */
function addToRunning(altName) {
    if (favorites.includes(altName) || altName === TRASH) return;
    if (!runningOrder.includes(altName)) runningOrder.push(altName);
    scheduleRender();
}

// ===== 运行区 / 指示灯的唯一事实来源：按真实打开的窗口对账 =====
// 任何打开 / 关闭窗口的路径（程序坞收藏、启动台、应用商店卡片、菜单 openAppByName 等）
// 最终都落到这里，确保「程序坞检测当前运行的程序并显示」这一行为始终一致。
export function syncRunningApps() {
    // 仅统计真实存在且非关闭动画中的窗口。判据与窗口层同一份：isWindowElement 排除
    // .finderbar / .menu / .dockcontainer 等处的伪 .window（顶栏菜单里出现过 <p class="window">），
    // 否则伪窗口会被凭空点亮小圆点、写进 appStatus，点它又毫无反应。
    const openWins = Array.from(document.querySelectorAll("body > .window"))
        .filter(w => w.id && isWindowElement(w) && !w.classList.contains("closing"))
        // NW-1：子窗 / sheet / 模态窗不进 Dock 运行区（role 标记由 wm/relations.js 落地）
        .filter(w => (w.dataset.wmRole || "normal") === "normal");
    // NW-7：一应用多窗时窗口 id 带 #N 实例后缀，运行区按键聚合成应用基名（一应用一颗灯）
    const baseId = (w) => w.id.replace(/#\d+$/, "");
    const openIds = new Set(openWins.map(baseId));

    // 窗口真正显示（摘掉 wm-preparing）后才停止加载弹跳：窗口还在隐藏着量尺寸时
    // 继续跳是用户能看到的唯一「正在打开」反馈。显示时 window-manager 会再调一次
    // syncRunningApps，因此这里不会漏掉；30s 上限只用于插件永久挂起时兜底。
    const shownIds = new Set(openWins
        .filter(w => !w.classList.contains("wm-preparing"))
        .map(baseId));
    shownIds.forEach((name) => {
        clearLaunchPending(name);
        const container = iconNodes.get(name);
        if (container) stopDockBounce(container.querySelector("img"));
    });

    // 1) 收藏项运行状态：窗口存在即运行
    favorites.forEach(fav => {
        appStatus[fav] = openIds.has(fav);
    });

    // 2) 运行区顺序：保留既有相对顺序，新打开的应用追加到末尾；
    //    同时剔除已关闭 / 已转为收藏 / 废纸篓的条目。
    const nextRunning = [];
    runningOrder.forEach(id => {
        if (openIds.has(id) && !favorites.includes(id) && id !== TRASH) nextRunning.push(id);
    });
    openIds.forEach(id => {
        if (!favorites.includes(id) && id !== TRASH && !nextRunning.includes(id)) nextRunning.push(id);
    });
    runningOrder = nextRunning;

    // 3) 所有打开中的应用标记为运行态
    openIds.forEach(id => {
        if (id) appStatus[id] = true;
    });

    // 4) 首次出现的非收藏应用写进「最近使用」；重画交给收尾统一做。
    openIds.forEach(id => {
        if (!lastSyncIds.has(id) && !favorites.includes(id) && id !== TRASH) updateRecents(id, false);
    });

    // 5) 复位已关闭的非收藏应用的 appStatus
    lastSyncIds.forEach(id => {
        if (!openIds.has(id)) appStatus[id] = false;
    });
    lastSyncIds = new Set(openIds);

    // 6) 启动台专属对账：启动台根元素是 .launchpad（非 .window），上面的 .window 对账
    // 永远识别不到它，会把它误判为"未打开"并强制熄灭小圆点、复位 appStatus，造成
    // 「有小圆点无界面 / 有界面无圆点」的状态错位。这里以其 DOM 是否真实存在为准，
    // 单独同步其运行指示灯与 appStatus，保证界面与小圆点始终一致。
    const lpEl = document.querySelector(".launchpad");
    appStatus["启动台"] = !!(lpEl && lpEl.isConnected);

    // 7) 统一重排：关闭的应用会从运行区回到最近区，反之亦然。
    scheduleRender();
}

// ===== 最近使用的 App =====
function loadRecents() {
    try {
        const saved = JSON.parse(localStorage.getItem(RECENTS_KEY));
        if (Array.isArray(saved)) {
            recentApps = saved.filter(a => a !== TRASH && !favorites.includes(a));
            return;
        }
    } catch (e) { /* 忽略 */ }
    recentApps = [];
}

/**
 * 持久化「最近使用」列表（配额安全写入，理由见 safeSetItem）。
 * @returns {boolean} 是否写入成功
 */
function saveRecents() {
    return safeSetItem(RECENTS_KEY, JSON.stringify(recentApps));
}

function updateRecents(altName, rerender = true) {
    if (favorites.includes(altName) || altName === TRASH) return;
    recentApps = recentApps.filter(a => a !== altName);
    recentApps.unshift(altName);
    if (recentApps.length > 3) recentApps = recentApps.slice(0, 3);
    saveRecents();
    // 对账路径会为每个新开的应用连调一次这里，合并到一次微任务重排即可，
    // 不再每次 innerHTML="" 重建整个最近区。
    if (rerender) scheduleRender();
}

function renderRecents() {
    scheduleRender();
}

// 根据各区是否有内容刷新分隔线显隐（右键菜单的分隔符清理在 ui/contextMenu.js，
// 这里只负责程序坞分段之间的视觉分隔线）。
function refreshSeparators() {
    sepNotif.style.display = notifEl.children.length ? "" : "none";
    sepRunning.style.display = runningEl.children.length ? "" : "none";
    sepRecent.style.display = (showRecentApps && recentEl.children.length) ? "" : "none";
    // F-16：最小化磁贴区的分隔线跟着磁贴区走（磁贴区自己控制自己的显隐）
    sepMinimized.style.display = minimizedEl.children.length && minimizedEl.style.display !== "none" ? "" : "none";
    // 废纸篓始终存在；分隔线也始终显示（macOS 同样用一条分隔线把废纸篓隔开）。
    sepTrash.style.display = trashEl.children.length ? "" : "none";
}

// ===== 固定动态（从通知中心拖到程序坞的条目） =====

/** 该拖拽是否携带「动态」载荷（文件拖放用的是 Files，两者互不干扰）。 */
function isNotificationDrag(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    return Array.from(dt.types || []).includes(NOTIF_MIME);
}

/** 解析拖拽载荷；任何异常都返回 null，由调用方给出友好提示。 */
function readNotificationPayload(dt) {
    let raw;
    try {
        raw = dt.getData(NOTIF_MIME);
    } catch (err) {
        return null;
    }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : null;
    } catch (err) {
        logDock("动态拖拽载荷不是合法 JSON，已忽略：", err);
        return null;
    }
}

/**
 * 取（必要时创建）固定动态的 Dock 容器。缓存键是通知 id，重复拖入时复用同一节点。
 * @param {object} item pins.js 的固定条目
 * @returns {HTMLElement}
 */
function ensureNotifIcon(item) {
    let container = notifNodes.get(item.id);
    if (!container) {
        container = makeNotifContainer(item);
        notifNodes.set(item.id, container);
        return container;
    }
    // 同一条动态的标题 / 图标可能被再次固定时更新过：就地校准，不重建节点。
    if (container.dataset.notifTitle !== item.title) {
        container.dataset.notifTitle = item.title;
        container.setAttribute("aria-label", item.title);
        container.title = item.title;
        const img = container.querySelector("img");
        if (img) {
            img.alt = item.title;
            img.dataset.dockTip = item.title;
        }
    }
    if (container.dataset.notifIcon !== (item.icon || "")) {
        container.dataset.notifIcon = item.icon || "";
        const img = container.querySelector("img");
        if (img) setNotifIconSrc(img, item.icon);
    }
    return container;
}

/** 设置固定动态图标：空路径 / 加载失败都退回通用应用图标。 */
function setNotifIconSrc(img, icon) {
    img.dataset.notifFallback = "";
    img.src = icon || GENERIC_APP_ICON;
}

function makeNotifContainer(item) {
    const container = document.createElement("div");
    container.className = "container notif-entry";
    // 不写 data-app：dock/drag.js 只接管 [data-app]，固定动态不参与应用排序。
    container.dataset.notifId = item.id;
    container.dataset.notifTitle = item.title;
    container.dataset.notifIcon = item.icon || "";
    container.setAttribute("role", "button");
    container.setAttribute("tabindex", "0");
    container.setAttribute("aria-label", item.title);
    container.title = item.title;

    const img = document.createElement("img");
    img.alt = item.title;
    img.draggable = false;
    img.loading = "eager";
    img.decoding = "async";
    // 悬浮提示走动态标题（checkTipHit 读 data-dock-tip），不再当成应用名去预取。
    img.dataset.dockTip = item.title;
    img.addEventListener("error", () => {
        if (img.dataset.notifFallback === "1") return;
        img.dataset.notifFallback = "1";
        img.src = GENERIC_APP_ICON;
    });
    setNotifIconSrc(img, item.icon);
    container.appendChild(img);

    const activate = () => openPinnedNotification(item.id, container);
    container.addEventListener("click", activate);
    container.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            activate();
        }
    });
    container.addEventListener("contextmenu", (e) => {
        if (isNativeContextMenuEnabled()) return;
        e.preventDefault();
        e.stopPropagation();
        hideTip();
        createContextMenu(e.clientX, e.clientY, [
            {
                label: i18n.t("dock.notifOpenCenter", "在通知中心中显示"),
                action: () => openPinnedNotification(item.id, container),
            },
            { type: "separator" },
            {
                label: i18n.t("dock.notifRemove", "从程序坞移除"),
                action: () => { removePinnedNotification(item.id); },
            },
        ]);
    });
    return container;
}

/** 剪掉已取消固定、且已脱离文档的容器，避免缓存随固定历史增长。 */
function pruneNotifNodes() {
    const keep = new Set(listPinnedNotifications().map((item) => item.id));
    notifNodes.forEach((container, id) => {
        if (keep.has(id)) return;
        if (container.isConnected) return;
        notifNodes.delete(id);
    });
}

/**
 * 点击固定动态：打开通知中心并定位到该条通知。
 * 通知可能已被清理（50 条 / 7 天剪枝），此时给出友好提示，不抛错。
 * @param {string} id 通知 id
 * @param {HTMLElement} [container] 触发入口（用于提示定位）
 */
async function openPinnedNotification(id, container) {
    let found = false;
    try {
        const mod = await import("./ui/notification-center.js");
        found = mod.revealNotification(id);
    } catch (err) {
        logDock("打开固定动态失败：", err);
    }
    if (found) return;
    const rect = container && container.isConnected ? container.getBoundingClientRect() : null;
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect ? rect.top : window.innerHeight - 90;
    showTransientTip(i18n.t("dock.notifMissing", "这条动态已不存在"), x, y);
}

/** 一次拖拽会话的进出计数：dragleave 会因经过子元素触发，靠计数避免高亮闪烁。 */
let notifDropDepth = 0;

function setNotifDropHighlight(on) {
    dock.classList.toggle("notif-drop-target", on);
}

function resetNotifDrop() {
    notifDropDepth = 0;
    setNotifDropHighlight(false);
}

/**
 * Dock 作为动态的放置目标：只认 NOTIF_MIME 载荷，拖入高亮、离开取消。
 * 文件拖放仍走 bindDropOpen，两条路径互不影响。
 */
function bindNotificationDrop() {
    dock.addEventListener("dragenter", (e) => {
        if (!isNotificationDrag(e)) return;
        notifDropDepth += 1;
        setNotifDropHighlight(true);
    });
    dock.addEventListener("dragover", (e) => {
        if (!isNotificationDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setNotifDropHighlight(true);
    });
    dock.addEventListener("dragleave", (e) => {
        if (!isNotificationDrag(e)) return;
        notifDropDepth = Math.max(0, notifDropDepth - 1);
        if (!notifDropDepth) setNotifDropHighlight(false);
    });
    dock.addEventListener("drop", (e) => {
        if (!isNotificationDrag(e)) return;
        e.preventDefault();
        resetNotifDrop();
        handleNotificationDrop(e);
    });
    // 在窗口外松手不会触发 dock 的 drop，document 级 dragend 负责收掉高亮。
    document.addEventListener("dragend", resetNotifDrop);
}

/** 处理落点：去重 / 满额 / 类型不支持 / 载荷异常都给出对应提示。 */
function handleNotificationDrop(e) {
    const payload = readNotificationPayload(e.dataTransfer);
    if (!payload) {
        showTransientTip(i18n.t("dock.notifInvalid", "无法读取这条动态，请重试"), e.clientX, e.clientY);
        return;
    }
    const result = addPinnedNotification(payload);
    if (result.ok) {
        const title = result.item ? result.item.title : payload.title;
        showTransientTip(
            i18n.t("dock.notifAdded", "已添加“{title}”到程序坞").replace("{title}", title),
            e.clientX, e.clientY
        );
        // 数据层已派发变化事件，订阅方会合帧重排；这里不再手动改 DOM。
        return;
    }
    const title = typeof payload.title === "string" ? payload.title : "";
    let text;
    switch (result.reason) {
        case "duplicate":
            text = i18n.t("dock.notifDuplicate", "“{title}”已在程序坞中").replace("{title}", title);
            break;
        case "full":
            text = i18n.t("dock.notifFull", "程序坞已满，最多固定 {n} 条动态").replace("{n}", String(MAX_PINS));
            logDock("固定动态被拒绝：程序坞已满", { limit: MAX_PINS });
            break;
        case "unsupported":
            text = i18n.t("dock.notifUnsupported", "此类动态不支持固定到程序坞");
            break;
        case "storage":
            text = i18n.t("dock.notifStorage", "保存失败，动态未能固定");
            logDock("固定动态写入存储失败", { id: payload.id });
            break;
        default:
            text = i18n.t("dock.notifInvalid", "无法读取这条动态，请重试");
    }
    showTransientTip(text, e.clientX, e.clientY);
}

// ===== 初始化渲染 =====
function buildSections() {
    dock.appendChild(favoritesEl);
    dock.appendChild(sepNotif);
    dock.appendChild(notifEl);
    dock.appendChild(sepRunning);
    dock.appendChild(runningEl);
    dock.appendChild(sepRecent);
    dock.appendChild(recentEl);
    dock.appendChild(sepMinimized);
    dock.appendChild(minimizedEl);
    dock.appendChild(sepTrash);
    dock.appendChild(trashEl);
    minimizedEl.style.display = "none";
    sepMinimized.style.display = "none";
}

function renderFavorites() {
    scheduleRender();
}

// 废纸篓容器由 renderAll 统一创建/挂载，不再单独渲染与绑定右键。

// 应用大小 / 位置 / 指示灯 等视觉设置
function applyDockSize() {
    // 写的是「回缩后的实际边长」，不是用户设定的 dockSize：
    // visibleFrame() 读的就是这条带的高度，两处必须同一个数。
    dock.style.setProperty("--dock-size", effectiveDockSize() + "px");
}

function applyDockPosition() {
    const pos = "pos-" + dockPosition;
    dock.classList.remove("pos-bottom", "pos-left", "pos-right");
    dock.classList.add(pos);
    const container = dock.parentElement; // .dockcontainer
    if (container) {
        container.classList.remove("pos-bottom", "pos-left", "pos-right");
        container.classList.add(pos);
    }
}

function applyIndicators() {
    dock.querySelectorAll(".container").forEach(c => c.classList.toggle("no-indicator", !showIndicators));
}

function init() {
    // 防止模块因 URL 缓存戳不一致（index.html 带 ?v= 而内部 import 不带）
    // 被浏览器当作两个模块重复执行，导致 Dock 被渲染两份。
    if (dock.dataset.initialized === "1") {
        console.warn("[dock] 已初始化过，跳过重复初始化");
        return;
    }
    dock.dataset.initialized = "1";

    // —— 阶段 1（同步）：骨架、核心收藏区 / 废纸篓、视觉设置 ——
    // 立即可见的 UI 必须同步渲染，避免首屏空窗；图标路径来自静态表，
    // 首帧就是真实 PNG，不会先显示通用占位图。
    buildSections();
    loadFavorites();
    loadRecents();
    renderAll();
    applyDockPosition();
    applyIndicators();

    // 固定动态：Dock 作为放置目标；数据层（新增 / 移除 / 去重）变化后合帧重排。
    bindNotificationDrop();
    subscribePinnedNotifications(() => scheduleRender());

    // —— 阶段 2（空闲调度）：非关键渲染与首次窗口对账 ——
    // renderRecents 与 syncRunningApps 涉及多次 querySelectorAll + DOM 构建，
    // 是 init 长任务的主要来源，改到主线程空闲期执行；
    // renderRecents 内部自带刷新分割线 / 图标列表，不依赖阶段 1 的 refresh* 结果。
    scheduleIdle(() => {
        renderRecents();
        syncRunningApps();
        // F-16：启动期如有已最小化窗口（极少见），磁贴区对账一次
        renderMinimizedTiles();
    });

    // —— 阶段 3（同步注册）：事件监听与交互系统 ——
    // addEventListener 本身开销极小，同步注册保证交互立即可用。

    dock.addEventListener("animationend", () => {
        dock.style.animation = "none";
        dock.style.transition = DOCK_TRANSITION;
    }, { once: true });

    window.addEventListener("dock-autohide-change", (e) => {
        autoHide = readFlag(e.detail, false);
        clearTimeout(hideTimer);
        hideTimer = null;
        updateDockVisibility();
    });
    window.addEventListener("dock-zoom-change", (e) => {
        dockZoom = readFlag(e.detail, true);
    });
    window.addEventListener("dock-size-change", (e) => {
        // 事件 detail 是外部入口：500 这样的值先钳到 128 再上屏
        dockSize = readNumber(e.detail, SIZE_MIN, SIZE_MAX, SIZE_DEFAULT);
        applyDockSize();
        // 同步放大动画基准：清除放大动画残留的 inline 尺寸，图标立即采用新 --dock-size
        const base = effectiveDockSize();
        dock.querySelectorAll(".container img").forEach(img => {
            setIconSize(img, base);
            img.style.width = img.style.height = "";
        });
    });
    window.addEventListener("dock-position-change", (e) => {
        dockPosition = readEnum(e.detail, POSITIONS, POSITION_DEFAULT);
        applyDockPosition();
        // 换边即换可用带的轴向（横向视口宽 → 纵向视口高），回缩上限要跟着重算
        applyDockSize();
    });
    window.addEventListener("dock-minimize-effect-change", (e) => {
        minimizeEffect = readEnum(e.detail, MINIMIZE_EFFECTS, MINIMIZE_EFFECT_DEFAULT);
    });
    // F-16：最小化落点切换（app ↔ tile）。切走时立刻清空磁贴区，切回时如实重建。
    window.addEventListener("dock-minimize-style-change", (e) => {
        minimizeStyle = readEnum(e.detail, MINIMIZE_STYLES, "app");
        renderMinimizedTiles();
    });
    // F-16：窗口生命周期事件 → 磁贴区对账（幂等重建）。window:open 兜新窗直接关闭的场景
    // （关闭窗 emits window:close，但万一漏发，open/restore 也各自对账一次）。
    // 事件在 document 上派发（wm/events.js 的口径，与 stage-manager 订阅一致）。
    document.addEventListener("window:minimize", () => renderMinimizedTiles());
    document.addEventListener("window:restore", () => renderMinimizedTiles());
    document.addEventListener("window:close", () => renderMinimizedTiles());
    document.addEventListener("window:open", () => renderMinimizedTiles());
    window.addEventListener("dock-zoom-amount-change", (e) => {
        dockZoomAmount = readNumber(e.detail, ZOOM_MIN, ZOOM_MAX, ZOOM_DEFAULT);
    });
    window.addEventListener("dock-show-indicators-change", (e) => {
        showIndicators = readFlag(e.detail, true);
        applyIndicators();
    });
    window.addEventListener("dock-show-recent-change", (e) => {
        showRecentApps = readFlag(e.detail, true);
        renderRecents();
    });
    // 收藏顺序 / 最近使用列表：设置中枢先落盘再按事件名广播（系统设置的
    // 「恢复程序坞默认顺序」就走这条路），这里以存储为事实来源重新加载并重绘。
    window.addEventListener("dock-order-change", () => {
        loadFavorites();
        renderFavorites();
        syncRunningApps();
    });
    window.addEventListener("dock-recents-change", () => {
        loadRecents();
        renderRecents();
        syncRunningApps();
    });
    // P0-4：满/空态由 /废纸篓 内容驱动（内核 trash.js 广播 trash-changed）
    const refreshTrashFullness = async () => {
        let full = false;
        try {
            const { isTrashNotEmpty } = await import("./trash.js");
            full = await isTrashNotEmpty();
        } catch (err) { /* 权限未批时保持现图，不谎报 */ }
        trashFull = full;
        if (trashImg) {
            setIconSrc(TRASH, trashImg, getTrashIconForFullness(getTrashKey(), trashFull));
        }
    };
    window.addEventListener("trash-changed", refreshTrashFullness);
    window.addEventListener("trash-icon-change", () => {
        if (trashImg) {
            setIconSrc(TRASH, trashImg, getTrashIconForFullness(getTrashKey(), trashFull));
        }
    });
    // 首帧先按内容刷一次（图标创建后 trashImg 才有值，放渲染回调之后）
    refreshTrashFullness();
    // 不再额外 setTimeout 写 transition：init 末尾 emitDock("dock-autohide-change") 已让 updateDockVisibility() 同步写上。

    // 指针拖拽：收藏区重排 + 拖出隐藏（仅未运行且非受保护应用）。
    // 不再依赖 HTML5 Drag & Drop —— 原生拖拽无法稳定显示普通箭头光标。
    if (dockDrag) dockDrag.destroy();
    dockDrag = createDockDrag({
        dock,
        favoritesEl,
        getPosition: () => dockPosition,
        canDrag: (app) => app !== TRASH,
        // macOS 只保护访达 / 启动台，运行中的应用照样可以从程序坞移除。
        canHide: (app) => app !== TRASH && !DOCK_PROTECTED.includes(app),
        onReorder: (keys) => {
            // DOM 里只有可见图标；被禁用应用的收藏位必须保留，
            // 否则一次拖拽就会把隐藏项挤出收藏顺序，重新启用后无法回到原位。
            const next = reorderKeepingHidden(favorites, keys, isDisabledApp);
            if (next.length === favorites.length && next.every((key, i) => key === favorites[i])) return;
            favorites = next;
            saveFavorites();
        },
        // 运行区 / 最近使用的图标拖回收藏区 = 固定到程序坞（macOS 的常见手势）。
        onPin: (app) => keepInDock(app),
        onHide: (app) => removeFromDock(null, app),
        onHideRejected: (app, x, y) => {
            showTransientTip(i18n.t("dock.runningCannotRemove", "正在运行的应用不能从程序坞移除"), x, y);
        },
        onActivate: (container) => {
            if (typeof container._dockOpen === "function") container._dockOpen();
        },
        onDragStateChange: (active) => {
            isDragging = active;
            if (active) {
                hideTip();
                closeStack();
                // 自动隐藏开启时，拖出程序坞不能让它同时淡出。
                if (autoHide) {
                    dock.classList.remove("hidden");
                    dock.classList.add("show");
                }
            } else if (renderPendingWhileDragging) {
                renderAll();
            }
            // 拖拽期间放大动画按基准尺寸收敛；结束 / 开始时立即校准一帧。
            requestDockFrame?.();
        },
    });

    // 程序坞空白处 / 分隔线右键菜单（容器自身的 contextmenu 会 stopPropagation）
    dock.addEventListener("contextmenu", (e) => {
        if (isNativeContextMenuEnabled() || isDragging) return;
        if (e.target.closest?.(".container")) return;
        e.preventDefault();
        e.stopPropagation();
        hideTip();
        createContextMenu(e.clientX, e.clientY, buildDockMenuItems(makeMenuContext("", null, null)));
    });

    // 废纸篓分段的空白区域（图标之外的 padding）也按废纸篓菜单处理
    trashEl.addEventListener("contextmenu", (e) => {
        if (isNativeContextMenuEnabled() || isDragging) return;
        if (e.target.closest?.(".container")) return;
        e.preventDefault();
        e.stopPropagation();
        hideTip();
        const container = ensureIcon(TRASH);
        const img = container.querySelector("img");
        const light = container.querySelector(".light");
        createContextMenu(e.clientX, e.clientY, buildAppMenuItems(TRASH, makeMenuContext(TRASH, img, light)));
    });

    // 键盘聚焦同样触发预取，保证只用键盘启动应用也能享受预热。
    dock.addEventListener("focusin", (e) => {
        const container = e.target.closest?.(".container[data-app]");
        if (container) prefetchApp(container.dataset.app);
    });

    // 键盘重排：聚焦收藏图标后 Alt + 方向键在收藏区内前后移动，顺序与鼠标拖拽同源持久化。
    dock.addEventListener("keydown", (e) => {
        if (isDragging || !e.altKey) return;
        const container = e.target.closest?.(".container[data-app]");
        if (!container || container.parentElement !== favoritesEl) return;
        const vertical = dockPosition === "left" || dockPosition === "right";
        const back = vertical ? "ArrowUp" : "ArrowLeft";
        const forward = vertical ? "ArrowDown" : "ArrowRight";
        if (e.key !== back && e.key !== forward) return;
        const app = container.dataset.app;
        const index = favorites.indexOf(app);
        if (index < 0) return;
        const target = index + (e.key === forward ? 1 : -1);
        if (target < 0 || target >= favorites.length) return;
        e.preventDefault();
        e.stopPropagation();
        favorites.splice(index, 1);
        favorites.splice(target, 0, app);
        saveFavorites();
        renderAll();
        // renderAll 会摘挂节点，焦点会掉回 body：下一帧还回同一容器。
        queueMicrotask(() => {
            if (container.isConnected) {
                try { container.focus({ preventScroll: true }); } catch (err) { /* 不可聚焦 */ }
            }
        });
    });

    // 预热形变模块，避免首次最小化时才动态 import 三个文件（点击→首帧多出一次模块加载）。
    const warmGenie = () => { import("./wm/genie-effect.js").catch(() => {}); };
    if (typeof requestIdleCallback === "function") requestIdleCallback(warmGenie, { timeout: 2500 });
    else setTimeout(warmGenie, 1200);

    bindKeyboardNav();
    bindGlobalTip();
    bindAppleMenuRecent();

    // 视口变窄时重算回缩上限（图标数量没变、可用带宽变了，同样会溢出）。
    // rAF 合帧：拖浏览器边缘时 Chrome 连续派发 resize，逐次全量写内联尺寸是白干的活。
    let dockResizeQueued = false;
    window.addEventListener("resize", () => {
        if (dockResizeQueued) return;
        dockResizeQueued = true;
        requestAnimationFrame(() => {
            dockResizeQueued = false;
            applyDockSize();
        });
    });

    // 观察 body 顶层子节点增删（窗口注入 / 移除都在 body 顶层），驱动运行区与指示灯对账。
    // 必须按 record 过滤：拖动预览框 #deskly-tile-preview、交互遮罩 #deskly-interaction-shield、
    // 右键菜单 / 弹层 portal / 文件夹栈都会反复挂摘 body；不过滤的话，拖窗口划过几个吸附区
    // 就触发同等次数的全量对账，跟放大动画抢帧。
    let dockSyncScheduled = false;
    const touchesWindow = (node) => node.nodeType === 1
        && (node.classList.contains("window") || !!node.querySelector(".window"));
    const dockSyncObserver = new MutationObserver((records) => {
        const relevant = records.some((r) => {
            for (let i = 0; i < r.addedNodes.length; i += 1) {
                if (touchesWindow(r.addedNodes[i])) return true;
            }
            for (let i = 0; i < r.removedNodes.length; i += 1) {
                if (touchesWindow(r.removedNodes[i])) return true;
            }
            return false;
        });
        if (!relevant || dockSyncScheduled) return;
        dockSyncScheduled = true;
        Promise.resolve().then(() => {
            dockSyncScheduled = false;
            syncRunningApps();
        });
    });
    dockSyncObserver.observe(document.body, { childList: true });

    DockAnimation();
    // 启动时按真实存储状态同步放大效果，避免硬编码强制开启导致与设置页开关状态不一致
    emitDock("dock-autohide-change", autoHide);
    emitDock("dock-zoom-change", dockZoom);

    // 内置应用首帧已经由 dock/icons.js 的静态表命中真实 PNG；这里在注册表就绪后
    // 统一校准一次（ZIP 插件从骨架切到清单图标、品牌包切换、清单路径变化）。
    window.addEventListener("plugins-ready", refreshIconsFromRegistry);
    // ZIP 插件在运行期安装 / 卸载同样要校准图标（合并成一次，避免连续广播重复刷）。
    document.addEventListener("plugin-registered", scheduleIconRefresh);
    document.addEventListener("plugin-unregistered", scheduleIconRefresh);
    // 应用被禁用 / 重新启用：收藏与运行区要立刻重排，不能等下次开关窗口才消失。
    document.addEventListener("plugin-enabled-change", syncRunningApps);
    // 办公套件切换品牌包（iWork/Office）时重取图标
    window.addEventListener("deskly-brand-pack-changed", refreshIconsFromRegistry);
    // 插件经 window.Deskly.icons.set 替换图标后，重解析并校准 Dock 图标。
    document.addEventListener("deskly-icon-changed", scheduleIconRefresh);
    document.addEventListener("languagechange", refreshDockLabels);
}

// ===== 自动隐藏 =====
// 亚克力禁忌：.dock 带 backdrop-filter，显隐禁用 transform（会提升 3D 合成层致毛玻璃退化为白色矩形），
// 只通过 .hidden / .show class 切换 opacity + visibility，Dock 位置不变、原地淡入淡出。
// mousemove 已由 bindGlobalTip 统一驱动（减少一个高频全局监听），此处仅实现判定逻辑。
function handleAutoHide(x, y) {
    // 拖拽中不能让程序坞自动收起：用户正把图标拖出 / 拖回，收起会让落点失效。
    if (isDragging) return;
    const isAtEdge = isNearDockEdge(x, y);
    if (isAtEdge) {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        if (dock.classList.contains("hidden")) {
            dock.classList.remove("hidden");
            dock.classList.add("show");
        } else if (!dock.classList.contains("show")) {
            dock.classList.add("show");
        }
    } else {
        if (dock.classList.contains("show") && !dock.classList.contains("hidden") && !hideTimer) {
            hideTimer = setTimeout(() => {
                dock.classList.remove("show");
                dock.classList.add("hidden");
                hideTip(); // 程序坞隐藏时同步收起悬浮提示，避免鼠标静止时残留
                hideTimer = null;
            }, 600);
        }
    }
}

function isNearDockEdge(x, y) {
    if (dockPosition === "left") return x < 30;
    if (dockPosition === "right") return window.innerWidth - x < 30;
    return window.innerHeight - y < 30;
}

function updateDockVisibility() {
    dock.style.transition = DOCK_TRANSITION;
    dock.style.animation = "none";
    if (autoHide) {
        dock.classList.add("hidden");
        dock.classList.remove("show");
        hideTip(); // 程序坞隐藏时同步收起悬浮提示
    } else {
        dock.classList.remove("hidden", "show");
    }
}

// ===== 放大动画（跟随设置的大小与放大程度） =====
// 尺寸状态存放在 WeakMap 而非元素属性上：HTMLImageElement.currentWidth 是只读属性，
// 在严格模式（ES Module）下写入会抛 TypeError，一次写入即中断整条动画链。
const iconSizes = new WeakMap();

function setIconSize(img, width) {
    iconSizes.set(img, { width, target: width });
}

function DockAnimation() {
    const mouseRange = 200;
    const lerpSpeed = 0.3;
    const isSide = () => dockPosition === "left" || dockPosition === "right";
    // 图标缓存：Dock 图标数量不变时复用数组，避免动画帧内反复 querySelectorAll + 数组分配
    let iconsCache = [];
    const collectIcons = () => {
        const cur = dock.querySelectorAll(".container img");
        // 数量相等也可能是整体替换（关掉一个应用的同时打开另一个），
        // 只比长度会让缓存继续指向已脱离文档的节点，那些图标从此不再跟随指针。
        if (cur.length !== iconsCache.length || iconsCache.some((img) => !img.isConnected)) {
            iconsCache = Array.from(cur);
        }
        return iconsCache;
    };
    const getSize = (img, base) => {
        let size = iconSizes.get(img);
        if (!size) {
            size = { width: base, target: base };
            iconSizes.set(img, size);
        }
        return size;
    };
    // 鼠标坐标：mousemove 只记录，布局读取与尺寸写入统一在动画帧内完成（读写批处理防 FSL）
    let mouseX = -1, mouseY = -1;
    let frameId = null;
    const resetPointer = () => {
        mouseX = -1;
        mouseY = -1;
        requestFrame();
    };
    const requestFrame = () => {
        if (frameId == null) frameId = requestAnimationFrame(animation);
    };
    requestDockFrame = requestFrame;
    // 放大效果的鼠标坐标：不再自己另加一个 document mousemove，而是挂进
    // bindGlobalTip 那一个全局监听（见 pointerMoveHooks）。窗口覆盖程序坞时
    // document 级监听同样不受遮挡影响，行为不变，少一条高频监听。
    pointerMoveHooks.push((x, y) => {
        mouseX = x;
        mouseY = y;
        requestFrame(); // 仅唤醒动画循环，计算留到帧内执行
    });
    // 指针离开文档或窗口失焦时不再有 mousemove，需主动归位，否则图标停留在放大态
    document.addEventListener("mouseleave", resetPointer);
    window.addEventListener("blur", resetPointer);
    // 设置变化（开关 / 尺寸 / 放大程度）时唤醒一帧校准
    window.addEventListener("dock-zoom-change", requestFrame);
    window.addEventListener("dock-size-change", requestFrame);
    window.addEventListener("dock-zoom-amount-change", requestFrame);

    function animation() {
        frameId = null;
        // 每次取最新设置，避免闭包捕获旧尺寸 / 旧放大程度。
        // 基准边长必须走 effectiveDockSize()：这里是**内联**写 img 的 width/height，
        // 内联优先级高于 --dock-size，若按未回缩的 dockSize 写就把回缩整个作废、
        // 图标再次溢出到 body 的 overflow:hidden 外面。
        const baseWidth = effectiveDockSize();
        const maxScale = dockZoomAmount;
        const icons = collectIcons();
        const mouseActive = dockZoom && mouseX >= 0 && !isDragging;
        // 1) 目标尺寸计算（读 rect；所有读取完成后才进入写阶段，避免读写交织触发强制同步布局）
        // 命中区沿溢出方向外扩一个最大放大余量：图标超出底栏盒子后仍算"悬在程序坞上"，
        // 否则鼠标移到悬出部分会立刻判定离开→图标缩回→命中区消失，边缘反复抖动。
        const slack = baseWidth * (maxScale - 1);
        const overDock = mouseActive && (() => {
            const r = dock.getBoundingClientRect();
            let left = r.left, right = r.right, top = r.top;
            if (!isSide()) top -= slack;              // 底部程序坞：图标向上溢出
            else if (dockPosition === "left") right += slack; // 左侧：图标向右溢出
            else left -= slack;                       // 右侧：图标向左溢出
            return mouseX >= left && mouseX <= right && mouseY >= top && mouseY <= r.bottom;
        })();
        const mouse = isSide() ? mouseY : mouseX;
        icons.forEach((img) => {
            // 画面归一化系数：把不同来源图标的可见内容统一到同一占比。
            // 悬停放大按同一系数缩放，放大前后视觉大小一致。
            const art = iconArtScales.get(img) || 1;
            const base = baseWidth * art;
            const size = getSize(img, base);
            if (!overDock) { size.target = base; return; }
            // 底部程序坞按水平距离、侧边程序坞按垂直距离计算放大
            const rect = img.getBoundingClientRect();
            const center = isSide() ? rect.top + rect.height / 2 : rect.left + rect.width / 2;
            const distance = Math.abs(mouse - center);
            if (distance < mouseRange) {
                const distanceRatio = distance / mouseRange;
                const scale = 1 + (maxScale - 1) * Math.sin((1 - distanceRatio) * Math.PI / 2);
                size.target = base * scale;
            } else {
                size.target = base;
            }
        });
        // 2) 插值写入（写 style）：全部图标到位后停止循环，杜绝 rAF 空转与每帧数组分配
        let animating = false;
        icons.forEach((img) => {
            const art = iconArtScales.get(img) || 1;
            const size = getSize(img, baseWidth * art);
            const diff = size.target - size.width;
            if (Math.abs(diff) > 0.1) {
                size.width += diff * lerpSpeed;
                img.style.width = `${size.width}px`;
                img.style.height = `${size.width}px`;
                animating = true;
            }
        });
        if (animating) requestFrame();
    }
    requestFrame(); // 初始校准一帧（让刚注入的图标尺寸与当前设置一致）
}

// ===== 文件夹栈（Stacks）：点击下载图标展开文件网格 =====
let activeStackApp = null; // 当前栈对应的图标名，用于锚点二次点击收起
function openStack(app, img) {
    // 锚点再点一次 = 收起。原实现无条件"先关后开"，且全局关闭监听挂在捕获阶段
    // 先于图标自身处理，点图标永远是"关了又开"，栈无法用自己的图标关闭
    // （与 datetime-popover 的 _attachGlobalClose 同一问题模式、同一修法）。
    if (activeStack && activeStackApp === app) {
        closeStack();
        return;
    }
    closeStack();
    const stack = document.createElement("div");
    stack.className = "dock-stack";
    const header = document.createElement("div");
    header.className = "dock-stack-header";
    header.textContent = i18n.t("dock.downloads", "下载");
    stack.appendChild(header);
    const grid = document.createElement("div");
    grid.className = "dock-stack-grid";
    stack.appendChild(grid);

    // 尝试读取真实下载文件夹内容；失败则降级为占位
    loadStackItems(grid);

    document.body.appendChild(stack);
    const rect = img.getBoundingClientRect();
    const stackW = 280;
    const left = Math.max(10, Math.min(rect.left + rect.width / 2 - stackW / 2, window.innerWidth - stackW - 10));
    stack.style.left = (dockPosition === "left" ? rect.right + 12
        : dockPosition === "right" ? rect.left - stackW - 12 : left) + "px";
    // 侧边 Dock 时堆栈向上生长会顶出视口（BUG-05）：改用 top 定位并夹进视口；
    // 底部 Dock 维持「图标上方 12px」的 bottom 定位。
    if (dockPosition === "bottom") {
        stack.style.bottom = (window.innerHeight - rect.top + 12) + "px";
    } else {
        const stackH = Math.min(stack.offsetHeight || 320, window.innerHeight - 20);
        const top = Math.max(10, Math.min(rect.top, window.innerHeight - stackH - 10));
        stack.style.top = top + "px";
        stack.style.maxHeight = (window.innerHeight - 20) + "px";
        stack.style.overflowY = "auto";
    }
    activeStack = stack;
    activeStackApp = app;

    setTimeout(() => {
        document.addEventListener("click", closeStackOnOutside, true);
    }, 0);
}

function closeStackOnOutside(e) {
    // 捕获阶段先于图标自身的 mouseup/click：必须放过锚点图标上的点击，
    // 否则点图标会"先关（本回调）再开（mouseup 里 openStack）"，永远收不起。
    if (e.target.closest && e.target.closest("[data-folder]")) return;
    if (activeStack && !activeStack.contains(e.target)) {
        closeStack();
    }
}

function closeStack() {
    if (activeStack) {
        activeStack.remove();
        activeStack = null;
        activeStackApp = null;
    }
    // removeEventListener 幂等：即使栈已丢也解绑一次，杜绝监听残留
    document.removeEventListener("click", closeStackOnOutside, true);
}

function loadStackItems(grid) {
    // 下载堆栈读根目录下的下载夹：路径取自 VFS.TOP_FOLDERS，不在这里写字面量。
    // VFS 导出的是 list(path)，此前写的 listFiles("download") 不存在，三元守卫使堆栈永远只显示占位项。
    import("./vfs.js")
        .then(({ VFS }) => VFS.init().then(() => VFS.list(VFS.TOP_FOLDERS.downloads.path)))
        .then((files) => {
            const list = Array.isArray(files) ? files : [];
            if (!list.length) {
                grid.appendChild(makeStackItem(i18n.t("dock.stackEmpty", "下载文件夹为空或尚未授权"), null, true));
                return;
            }
            list.slice(0, 9).forEach((f) => grid.appendChild(makeStackItem(f.name || f, f)));
        })
        .catch((err) => {
            console.warn("[dock] 下载堆栈读取失败:", err);
            grid.appendChild(makeStackItem(i18n.t("dock.stackUnavailable", "下载文件夹不可用"), null, true));
        });
}

function makeStackItem(name, file, disabled) {
    const item = document.createElement("div");
    item.className = `dock-stack-item${disabled ? " disabled" : ""}`;
    const icon = document.createElement("img");
    icon.src = DOWNLOAD_ICON;
    // 栈项只在弹出时创建且立即可见，同样不需要懒加载；解码保持异步。
    icon.loading = "eager";
    icon.decoding = "async";
    icon.style.width = "36px";
    icon.style.height = "36px";
    const label = document.createElement("span");
    label.textContent = String(name);
    item.appendChild(icon);
    item.appendChild(label);
    if (!disabled) {
        item.addEventListener("click", () => {
            // 最佳努力：用访达打开该文件所在路径
            if (window.__menuActions && window.__menuActions.openAppByName) {
                window.__menuActions.openAppByName("访达");
            }
            closeStack();
        });
    }
    return item;
}

// ===== 键盘导航（Fn+Control+F3 进入程序坞） =====
let dockNavActive = false;
let dockNavItems = [];
let dockNavIndex = 0;

function bindKeyboardNav() {
    document.addEventListener("keydown", (e) => {
        // ⌃⌘F3 进入程序坞键盘导航：⌃F3 与 ⌘F3 都可能被系统/浏览器占用，改成双修饰键，
        // 与 keyboard.js 的键位表保持一致（F-22 的键位归属调整）。
        if (e.key === "F3" && e.ctrlKey && e.metaKey && !e.altKey) {
            e.preventDefault();
            enterDockNav();
            return;
        }
        if (!dockNavActive) return;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault();
            moveDockNav(1);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
            e.preventDefault();
            moveDockNav(-1);
        } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activateDockNav();
        } else if (e.key === "Escape") {
            e.preventDefault();
            exitDockNav();
        }
    });
    // 任意鼠标点击退出导航
    document.addEventListener("mousedown", () => { if (dockNavActive) exitDockNav(); }, true);
}

function collectNavItems() {
    return Array.from(dock.querySelectorAll(".container img"));
}

function enterDockNav() {
    dockNavActive = true;
    dockNavItems = collectNavItems();
    if (!dockNavItems.length) return;
    dockNavIndex = 0;
    highlightDockNav();
}

function moveDockNav(dir) {
    if (!dockNavItems.length) return;
    dockNavIndex = (dockNavIndex + dir + dockNavItems.length) % dockNavItems.length;
    highlightDockNav();
}

function highlightDockNav() {
    dockNavItems.forEach(i => i.parentElement.classList.remove("dock-focused"));
    const img = dockNavItems[dockNavIndex];
    if (img) {
        img.parentElement.classList.add("dock-focused");
        img.scrollIntoView({ block: "nearest", inline: "nearest" });
        // 自造高亮类不能替代真实焦点：不 focus 的话读屏仍停在页面顶部，
        // 且浏览器自己的 Tab 顺序与这套高亮是两套状态，退出导航后焦点会跳回原点。
        if (typeof img.parentElement.focus === "function") img.parentElement.focus();
    }
}

function activateDockNav() {
    const img = dockNavItems[dockNavIndex];
    if (img) {
        const light = img.parentElement.querySelector(".light");
        if (img.dataset.folder) openStack(img.alt === "下载" ? "下载" : img.alt, img);
        else openApp(img, light, img.alt);
    }
    exitDockNav();
}

function exitDockNav() {
    dockNavActive = false;
    dockNavItems.forEach(i => i.parentElement.classList.remove("dock-focused"));
    dockNavItems = [];
}

// ===== Apple 菜单「最近使用的项目」子菜单 =====
function bindAppleMenuRecent() {
    // 用稳定的 data-action 定位，而不是匹配可见文本：
    // 文本一旦随语言变化（i18n.t），这个绑定就静默失效。
    const item = document.querySelector('.menu[menu="logo"] p[data-action="recent-items"]');
    if (!item) return;
    item.style.cursor = "pointer";
    item.addEventListener("click", (e) => {
        e.stopPropagation();
        const items = [];
        if (recentApps.length === 0) {
            items.push({ label: i18n.t("dock.noRecentItems", "（无最近使用的项目）"), disabled: true });
        } else {
            recentApps.forEach(app => {
                items.push({
                    label: app,
                    action: () => {
                        if (window.__menuActions && window.__menuActions.openAppByName) {
                            window.__menuActions.openAppByName(app);
                        }
                    },
                });
            });
        }
        createContextMenu(e.clientX, e.clientY, items);
    });
}

// ===== 对外暴露的程序坞桥接接口（供 window.js 最小化动画等调用） =====
function getDockIconImg(app) {
    // 排除最小化磁贴：磁贴也是 .container、img.alt 与应用图标同名，
    // 选中它会让动画飞到「另一枚相同图标」上。落点只认真正的应用图标。
    return dock.querySelector(`.container:not(.dock-min-tile) img[alt="${cssEscape(app)}"]`);
}

// 最小化窗口吸入程序坞。
// 优先走「神奇效果」（wm/genie-effect.js：快照 + 覆盖层条带形变，绝不碰窗口
// 自身的 transform）；快照超时 / 几何不成立 / 减少动态效果开启时 resolve(false)，
// 统一落回缩放淡出兜底 —— 兜底路径必须始终可达，绝不让窗口瞬间消失。
function minimizeToDock(winEl, appName) {
    winEl._minimized = true;
    // F-16：独立磁贴样式先把磁贴画出来，genie 才有「吸入程序坞右侧」的落点
    //（此刻 window:minimize 事件还没派发，幂等重画在 minimizeToDock 返回后才跑）
    if (minimizeStyle === "tile") renderMinimizedTiles();
    let anchorEl = minimizeStyle === "tile" ? (tileForWindow(winEl) || getDockIconImg(appName)) : getDockIconImg(appName);
    // 磁贴会被 window:minimize 事件的幂等重画立刻替换掉，而 genie 是异步读几何的：
    // 改用同位幽灵锚（fixed、不可点、透明），重画拆不倒它，genie 什么时候读都稳定。
    let ghost = null;
    if (anchorEl && anchorEl.classList && anchorEl.classList.contains("dock-min-tile")) {
        const r = anchorEl.getBoundingClientRect();
        ghost = document.createElement("div");
        ghost.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width || 64}px;height:${r.height || 64}px;pointer-events:none;opacity:0;`;
        document.body.appendChild(ghost);
        anchorEl = ghost;
    }
    if (winEl._wmRevealAnim) {
        winEl._wmRevealAnim.cancel();
        winEl._wmRevealAnim = null;
    }
    // 运行指示灯保持点亮（磁贴没有指示灯，仅应用图标锚点时处理）
    const light = anchorEl && anchorEl.classList && anchorEl.classList.contains("container")
        ? anchorEl.querySelector(".light") : null;
    if (light) light.classList.add("on");
    if (minimizeEffect === "scale") {
        if (ghost) ghost.remove();
        fallBackFadeOut(winEl);
        return;
    }
    import("./wm/genie-effect.js")
        .then((m) => m.minimizeGenie(winEl, anchorEl))
        .catch(() => false)
        .then((played) => {
            if (ghost) ghost.remove();
            // 快照是异步的：期间用户可能已把窗口还原，此时不能再补淡出，
            // 否则会把刚揭开的窗口重新按进坞里（旧版 _hideTimer 同款竞态）。
            if (!played && winEl._minimized) fallBackFadeOut(winEl);
        });
}

/** 缩放样式的还原淡入：160ms、前段快速拉起，只动 opacity，不碰亚克力窗口的 transform。 */
function playQuickReveal(winEl) {
    if (document.documentElement.getAttribute("data-reduce-motion") === "on") return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof winEl.animate !== "function") return;
    if (winEl._wmRevealAnim) winEl._wmRevealAnim.cancel();
    const anim = winEl.animate(
        [
            { opacity: 0 },
            { opacity: 0.94, offset: 0.55 },
            { opacity: 1 },
        ],
        { duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    winEl._wmRevealAnim = anim;
    anim.addEventListener("finish", () => {
        if (winEl._wmRevealAnim === anim) winEl._wmRevealAnim = null;
    }, { once: true });
}

// 从程序坞还原窗口。
// 有缓存快照时反向播放神奇效果（播放期间保持隐藏，播完揭开置顶）；
// 没有快照 / 动画失败则立即显示 —— 兜底永远是「直接显示 + 置顶」。
function restoreFromDock(winEl, appName, anchorEl) {
    winEl._minimized = false;
    // 取消尚未执行的隐藏定时器（见 fallBackFadeOut）
    clearTimeout(winEl._hideTimer);
    winEl._hideTimer = null;
    // 先按住：genie 模块若是本次会话首次动态 import，取模块有网络延迟，
    // 不预隐藏会在覆盖层接管前闪出一帧真窗；播不成就由 reveal() 立即揭开。
    winEl.style.display = "none";
    // F-16：磁贴还原时以磁贴为 genie 源。磁贴会在 window:restore 事件的幂等重画里
    // 被拆掉，而 genie 是异步读几何的 —— 同样用同位幽灵锚兜住几何，何时读都稳定。
    let iconEl = getDockIconImg(appName);
    let ghost = null;
    if (anchorEl && anchorEl.isConnected && anchorEl.classList.contains("dock-min-tile")) {
        const r = anchorEl.getBoundingClientRect();
        ghost = document.createElement("div");
        ghost.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width || 64}px;height:${r.height || 64}px;pointer-events:none;opacity:0;`;
        document.body.appendChild(ghost);
        iconEl = ghost;
    }
    const cleanupGhost = () => { if (ghost) { ghost.remove(); ghost = null; } };
    const reveal = () => {
        cleanupGhost();
        // 播放期间可能又被最小化：状态翻回去了就不抢显隐权
        if (winEl._minimized) return;
        // 先关掉 CSS 自动重播的入场动画：神奇效果已经把它送到落点，不再补第二个
        // 淡入；缩放样式则由下面显式播放一次 160ms 的快速淡入。
        winEl.classList.add("wm-shown");
        winEl.style.display = "";
        winEl.classList.remove("minimized");
        if (minimizeEffect !== "genie") playQuickReveal(winEl);
        bringToFront(winEl, appName);
    };
    if (minimizeEffect !== "genie") {
        reveal();
        return;
    }
    import("./wm/genie-effect.js")
        .then((m) => m.restoreGenie(winEl, iconEl))
        .catch(() => false)
        .then(reveal);
}

// 兜底隐藏调度：只负责在淡出结束后补 display:none，不再自己写 transition。
// 淡出属于 .window.minimized（window.css，带 `visibility 0s linear 0.24s` 延迟）：
// 内联 transition 优先级更高，会抹掉这段延迟导致第一帧就不可见；
// 不写内联也就没有残留要还原（旧写法在淡出期间还原会永久盖掉 .wm-animating 的尺寸过渡）。
function fallBackFadeOut(winEl) {
    winEl.classList.add("minimized");
    // display:none 等淡出结束再设，避免动画被截断；必须可取消并复核状态：
    // 淡出期间用户还原窗口时，迟到的定时器会把刚恢复的窗口重新藏成 display:none。
    clearTimeout(winEl._hideTimer);
    winEl._hideTimer = setTimeout(() => {
        winEl._hideTimer = null;
        if (winEl._minimized || winEl.classList.contains("minimized")) {
            winEl.style.display = "none";
        }
    }, MINIMIZE_FADE_MS + 20);
}

// 设置红色标记（Badge）：count<=0 隐藏
function setBadge(app, count) {
    const img = getDockIconImg(app);
    if (!img) return;
    const host = img.parentElement;
    const badge = host.querySelector(".badge");
    if (!badge) return;
    if (!count || count <= 0) {
        badge.style.display = "none";
        badge.textContent = "";
        badge.removeAttribute("id");
        host.removeAttribute("aria-describedby");
    } else {
        badge.style.display = "";
        badge.textContent = count > 99 ? "99+" : String(count);
        // badge 本身是 aria-hidden 的纯视觉标记：数字要靠容器上的 aria-describedby
        // 才带得出去，否则读屏用户永远不知道图标上挂着 5 条未读。
        // 不动容器的 aria-label（那是应用名，覆盖掉就把应用名念没了）。
        badge.id = `dock-badge-${host.dataset.app}`;
        host.setAttribute("aria-describedby", badge.id);
    }
}

// ===== 恢复默认布局（系统设置「恢复程序坞默认顺序」调用） =====
/**
 * 把收藏顺序恢复成出厂列表并清空「最近使用」。
 * 写入一律经设置中枢（它是唯一的设置写入方，落盘后按 dock-order-change /
 * dock-recents-change 广播）；定义未注册时退回直接落盘 + 自行补发事件。
 * 两条路径最后都在本函数内重新渲染，调用方不必再画一遍。
 * @returns {Array<string>} 恢复后的收藏顺序
 */
export function resetDockLayout() {
    const order = [...FAVORITE_DEFAULTS];
    const api = window.__settings;
    if (api && typeof api.set === "function" && typeof api.has === "function" && api.has("dock.order")) {
        api.set("dock.order", order, { source: "dock" });
        api.set("dock.recents", [], { source: "dock" });
    } else {
        safeSetItem(DOCK_ORDER_KEY, JSON.stringify(order));
        safeSetItem(RECENTS_KEY, JSON.stringify([]));
        // 兜底路径按设置中枢的 json 约定补发（detail 为数组本身，不是 on/off）
        window.dispatchEvent(new CustomEvent("dock-order-change", { detail: order }));
        window.dispatchEvent(new CustomEvent("dock-recents-change", { detail: [] }));
    }
    favorites = order;
    recentApps = [];
    renderFavorites();
    renderRecents();
    syncRunningApps();
    return favorites.slice();
}

/**
 * 当前程序坞布局快照，供「调试 / 诊断」面板显示与断言（只读，返回副本）。
 * `protectedNames` 一并给出，界面才能解释「为什么访达 / 启动台移不掉」。
 * @returns {{favorites: Array<string>, recents: Array<string>, protectedNames: Array<string>}} 布局快照
 */
export function getDockLayoutSnapshot() {
    return {
        favorites: favorites.slice(),
        recents: recentApps.slice(),
        protectedNames: DOCK_PROTECTED.slice(),
    };
}

window.__dock = {
    minimizeToDock,
    restoreFromDock,
    getDockIconImg,
    setBadge,
    addToDock,
    updateRecents,
    syncRunningApps,
    resetDockLayout,
    getDockLayoutSnapshot,
};

init();
