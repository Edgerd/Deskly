/**
 * clock-time.js — 网络时间校准（内核常驻模块）
 *
 * 联网时通过后台 service worker 读取时间源的 HTTP Date 头（SW 跨域不受 CORS 限制），
 * 算出本机时钟与网络时间的偏移量；离线或关闭时偏移归零，照常用本机时间。
 * 全系统统一通过 clockNow() 取「校准后的时间」，窗口关闭后仍有效。
 *
 * 纯本地 + 可选网络：不向任何第三方上传数据，只发一个 GET 读时间。
 */

import { settings } from "./settings.js";

/** 内置时间源（都是 NTP 服务器，同时提供 HTTP Date 头）。 */
export const TIME_SOURCES = [
    { id: "apple", url: "https://time.apple.com" },
    { id: "microsoft", url: "https://time.windows.com" },
    { id: "ntsc", url: "https://time.ntsc.ac.cn" },
];

const SYNC_INTERVAL = 10 * 60 * 1000; // 每 10 分钟重新校准一次
const SYNC_EVENT = "clock-sync-changed";

let offsetMs = 0;
let state = "idle";        // idle | syncing | synced | offline | failed
let lastSync = 0;
let activeSource = "";
let lastError = "";
let syncTimer = null;
let initialized = false;

/** 读取当前设置。 */
function config() {
    return {
        enabled: settings.get("clock.networkTime", true) === true,
        source: settings.get("clock.timeSource", "apple"),
        custom: settings.get("clock.customApi", ""),
    };
}

/** 当前时间源的 URL；自定义源走用户填的地址。 */
function sourceUrl(cfg) {
    if (cfg.source === "custom") {
        return typeof cfg.custom === "string" ? cfg.custom.trim() : "";
    }
    const found = TIME_SOURCES.find((s) => s.id === cfg.source);
    return found ? found.url : TIME_SOURCES[0].url;
}

/** 广播校时状态（插件页头等消费方监听）。 */
function broadcast() {
    const detail = {
        state,
        offsetMs,
        lastSync,
        source: activeSource,
        error: lastError,
    };
    document.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail, bubbles: true }));
}

/** 把状态写成对外快照。 */
export function syncStatus() {
    return { state, offsetMs, lastSync, source: activeSource, error: lastError };
}

/** 校准后的当前时间（毫秒时间戳）。所有时钟读数都走这里。 */
export function clockNow() {
    return Date.now() + offsetMs;
}

/** 校准后的 Date 对象。 */
export function clockDate() {
    return new Date(clockNow());
}

/** 请求 service worker 读一次时间源；返回 Promise<{ok,serverMs,rtt,error}>。 */
function requestSync(url) {
    return new Promise((resolve) => {
        try {
            const nav = navigator.serviceWorker;
            if (!nav || !nav.controller) { resolve({ ok: false, error: "后台服务未就绪" }); return; }
            const channel = new MessageChannel();
            const timer = setTimeout(() => { resolve({ ok: false, error: "校时超时" }); }, 8000);
            channel.port1.onmessage = (event) => {
                clearTimeout(timer);
                channel.port1.close();
                resolve(event.data || { ok: false, error: "无响应" });
            };
            nav.controller.postMessage({ type: "clock-sync", url }, [channel.port2]);
        } catch (err) {
            resolve({ ok: false, error: String(err && err.message || err) });
        }
    });
}

/** 执行一次校时。 */
export async function syncTime() {
    const cfg = config();
    if (!cfg.enabled) {
        offsetMs = 0; state = "idle"; activeSource = ""; lastError = "";
        broadcast();
        return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
        offsetMs = 0; state = "offline"; lastError = "";
        broadcast();
        return false;
    }
    const url = sourceUrl(cfg);
    if (!url) {
        offsetMs = 0; state = "failed"; lastError = "未设置时间源";
        broadcast();
        return false;
    }

    state = "syncing";
    activeSource = cfg.source;
    broadcast();

    const result = await requestSync(url);
    if (result.ok && Number.isFinite(result.serverMs)) {
        // SW 已把 RTT/2 加进 serverMs，直接减去本机时间即为偏移
        offsetMs = Math.round(result.serverMs - Date.now());
        state = "synced";
        lastSync = Date.now();
        lastError = "";
    } else {
        offsetMs = 0;
        state = "failed";
        lastError = result.error || "校时失败";
    }
    broadcast();
    return state === "synced";
}

/** 设置变化时重新校时或停用。settings.on 的回调签名是 fn(value, detail)。 */
function onSettingsChanged(value, detail) {
    const key = detail && detail.key;
    if (key === "clock.networkTime" || key === "clock.timeSource" || key === "clock.customApi") {
        syncTime();
    }
}

/** 上线/下线事件。 */
function onOnline() { syncTime(); }
function onOffline() {
    offsetMs = 0; state = "offline"; lastError = "";
    broadcast();
}

/** 启动常驻校时（幂等）。 */
export function initClockTime() {
    if (initialized) return;
    initialized = true;
    if (settings.on) settings.on("clock.networkTime", onSettingsChanged);
    if (settings.on) settings.on("clock.timeSource", onSettingsChanged);
    if (settings.on) settings.on("clock.customApi", onSettingsChanged);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    syncTime();
    syncTimer = setInterval(() => {
        if (config().enabled && !(navigator.onLine === false)) syncTime();
    }, SYNC_INTERVAL);
}

/** 停止（测试/卸载用）。 */
export function stopClockTime() {
    if (!initialized) return;
    initialized = false;
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    offsetMs = 0; state = "idle";
}
