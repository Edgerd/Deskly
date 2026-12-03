/**
 * clock-alarms.js — 闹钟数据模型（内核与时钟插件共用）
 *
 * 为什么放在内核而不是插件目录：闹钟要在「时钟窗口没打开」时也能响。
 * 插件窗口一关，插件脚本就被卸载，留在插件里的定时器随之消失；
 * 只有内核常驻的 ticker 才能保证闹钟到点必响。
 *
 * 纯数据模块：不碰 DOM，不依赖插件生命周期，Node 里也能 import（便于校验）。
 *
 * 存储键：webstartos_clock_alarms
 */

/** 存储键 */
export const ALARMS_KEY = "webstartos_clock_alarms";

/** 星期常量：与 Date#getDay() 对齐（0=周日）。 */
export const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** 一条闹钟的字段：
 *  id      唯一 id
 *  hour    0-23
 *  minute  0-59
 *  enabled 是否开启
 *  label   备注
 *  repeat  是否每天重复
 *  days    重复的星期（0=周日），repeat 为 false 时生效
 *  once    单次闹钟（响过之后自动关闭）
 */
function normalizeAlarm(raw) {
    const alarm = raw && typeof raw === "object" ? raw : {};
    const hour = Number(alarm.hour);
    const minute = Number(alarm.minute);
    const days = Array.isArray(alarm.days)
        ? alarm.days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        : [];
    return {
        id: typeof alarm.id === "string" && alarm.id ? alarm.id : `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 7,
        minute: Number.isInteger(minute) && minute >= 0 && minute <= 59 ? minute : 0,
        enabled: alarm.enabled !== false,
        label: typeof alarm.label === "string" ? alarm.label : "",
        repeat: alarm.repeat === true,
        days: Array.from(new Set(days)).sort(),
        once: alarm.once === true,
    };
}

/** 读取全部闹钟（损坏数据回退为空列表）。 */
export function loadAlarms() {
    try {
        const raw = JSON.parse(localStorage.getItem(ALARMS_KEY) || "[]");
        if (!Array.isArray(raw)) return [];
        return raw.map(normalizeAlarm);
    } catch {
        return [];
    }
}

/** 保存全部闹钟。 */
export function saveAlarms(list) {
    try {
        const safe = (Array.isArray(list) ? list : []).map(normalizeAlarm);
        localStorage.setItem(ALARMS_KEY, JSON.stringify(safe));
        return true;
    } catch {
        return false;
    }
}

/** 新建一条闹钟（默认值：早上 7:00，每天重复）。 */
export function createAlarm(overrides = {}) {
    return normalizeAlarm({ hour: 7, minute: 0, repeat: true, enabled: true, ...overrides });
}

/**
 * 闹钟当天是否允许响：每天重复 → 允许；指定星期 → 星期命中才允许；
 * 单次闹钟 → 只在「还没响过」时允许（由 once 标记与 enabled 体现）。
 */
function dayAllowed(alarm, weekday) {
    if (alarm.repeat) return true;
    if (alarm.days.length) return alarm.days.includes(weekday);
    return true;
}

/**
 * 找出「刚刚应该响」的那一次响铃时刻。
 *
 * 判定窗口取最近 90 秒：内核 ticker 每 20 秒检查一次，
 * 窗口略大于检查间隔，保证不漏响也不重复响。
 * @param {object} alarm 闹钟
 * @param {Date} now 当前时刻
 * @returns {Date|null} 该次响铃的时刻；不响则 null
 */
export function dueOccurrence(alarm, now) {
    if (!alarm || !alarm.enabled) return null;
    const candidate = new Date(now.getTime());
    candidate.setSeconds(0, 0);
    candidate.setHours(alarm.hour, alarm.minute, 0, 0);
    const age = now.getTime() - candidate.getTime();
    if (age < 0 || age > 90 * 1000) return null;
    if (!dayAllowed(alarm, candidate.getDay())) return null;
    return candidate;
}

/**
 * 下一次响铃时刻（用于界面显示「下次提醒」）。
 * @param {object} alarm 闹钟
 * @param {Date} from 起点时刻
 * @returns {Date|null}
 */
export function nextOccurrence(alarm, from) {
    if (!alarm || !alarm.enabled) return null;
    const base = new Date(from.getTime());
    for (let i = 0; i <= 8; i += 1) {
        const day = new Date(base.getTime());
        day.setDate(base.getDate() + i);
        day.setHours(alarm.hour, alarm.minute, 0, 0);
        if (day.getTime() <= from.getTime()) continue;
        if (!dayAllowed(alarm, day.getDay())) continue;
        return day;
    }
    return null;
}

/** 响铃后回写状态：单次闹钟自动关闭。 */
export function applyFired(alarms, alarm) {
    return alarms.map((a) => {
        if (a.id !== alarm.id) return a;
        if (a.once || (!a.repeat && !a.days.length)) return { ...a, enabled: false };
        return a;
    });
}
