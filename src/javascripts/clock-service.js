/**
 * clock-service.js — 时钟内核服务（常驻）
 *
 * 两件事，插件窗口关不关都要做：
 * 1. 图标走时：程序坞 / 启动台 / 桌面上的时钟图标随真实时间变化。
 *    做法是每到整分边界把图标覆盖成对应那一分钟的 SVG 帧；
 *    帧内的时针 / 分针 / 秒针由 SVG 自带的 SMIL 继续走，所以观感是连续的。
 * 2. 闹钟响铃：到点后弹通知 + 播放提示音。闹钟数据放在 clock-alarms.js。
 *
 * 这个模块由 bootstrap.js 作为可选内核模块装载（initClockService）。
 */

import { modFile } from "./paths.js";
import { setRuntimeIcon } from "./plugin-manager.js";
import { loadAlarms, saveAlarms, dueOccurrence, applyFired } from "./clock-alarms.js";
import { clockDate } from "./clock-time.js";

/** 时钟应用的 id（插件目录名）。 */
const CLOCK_ID = "clock";

/** 静态回退图标（帧文件缺失时用它）。 */
const FALLBACK_ICON = modFile(CLOCK_ID, "Clock.webp");

/** ticker 间隔：20 秒一次，够密（闹钟窗口 90 秒）又不至于太吵。 */
const TICK_MS = 20 * 1000;

let timer = 0;
let lastMinute = -1;
let lastFrame = "";

/** 当前分钟对应的帧文件名，如 clock-0345.svg */
function frameNameFor(date) {
    let hour = date.getHours() % 12;
    if (hour === 0) hour = 12;
    const minute = date.getMinutes();
    return `clock-${String(hour).padStart(2, "0")}${String(minute).padStart(2, "0")}.svg`;
}

/**
 * 把时钟图标切到当前分钟对应的帧。
 * @param {Date} now 当前时刻
 */
export function refreshClockIcon(now = new Date()) {
    const name = frameNameFor(now);
    if (name === lastFrame) return;
    lastFrame = name;
    setRuntimeIcon(CLOCK_ID, modFile(CLOCK_ID, `icons/${name}`));
}

/** 播放提示音：优先用内核声音模块，失败时静默（不让闹钟拖垮桌面）。 */
function playAlarmSound() {
    try {
        const sound = globalThis.__sound;
        if (sound && typeof sound.playTone === "function") sound.playTone("alert");
    } catch { /* 声音不可用时忽略 */ }
}

/** 弹通知：走内核通知中心，插件自己也可以用 window.__notify。 */
function showAlarmNotice(alarm) {
    try {
        const notify = globalThis.__notify || (window.__notify);
        if (notify && typeof notify.show === "function") {
            notify.show({
                icon: FALLBACK_ICON,
                title: alarm.label || "闹钟",
                text: `${String(alarm.hour).padStart(2, "0")}:${String(alarm.minute).padStart(2, "0")}`,
                duration: 0,
            });
        }
    } catch { /* 通知不可用时忽略 */ }
}

/**
 * 检查闹钟是否到点。到点的弹通知、响铃，并把单次闹钟自动关掉。
 * @param {Date} now 当前时刻
 */
export function checkAlarms(now = new Date()) {
    const alarms = loadAlarms();
    if (!alarms.length) return;
    const fired = [];
    alarms.forEach((alarm) => {
        if (!dueOccurrence(alarm, now)) return;
        fired.push(alarm);
        showAlarmNotice(alarm);
        playAlarmSound();
    });
    if (!fired.length) return;
    let next = alarms;
    fired.forEach((alarm) => { next = applyFired(next, alarm); });
    saveAlarms(next);
}

/** 单次 tick：刷新图标 + 检查闹钟。 */
function tick() {
    const now = clockDate();
    const minute = now.getMinutes();
    if (minute !== lastMinute) {
        lastMinute = minute;
        refreshClockIcon(now);
    }
    checkAlarms(now);
}

/**
 * 初始化时钟内核服务。
 * 幂等：重复调用只保证有一个 ticker 在跑。
 * @returns {boolean} 是否成功启动
 */
export function initClockService() {
    if (timer) return true;
    refreshClockIcon(clockDate());
    lastMinute = clockDate().getMinutes();
    timer = setInterval(tick, TICK_MS);
    return true;
}

/** 停止服务（调试用）。 */
export function stopClockService() {
    if (!timer) return false;
    clearInterval(timer);
    timer = 0;
    return true;
}
