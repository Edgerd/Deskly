/**
 * 时钟插件主体
 *
 * 四个页签：世界时钟、闹钟、秒表、计时器。
 * 全部本地运行：时区用 Intl（浏览器自带时区库），不请求任何网络服务。
 *
 * 闹钟数据与内核共用（src/javascripts/clock-alarms.js）：
 * 这样窗口关掉后闹钟仍由内核 ticker 守着，插件再打开时也能看到同样的列表。
 */

import { i18n } from "../../src/javascripts/i18n.js";
import { settings } from "../../src/javascripts/settings.js";
import { CLOCK_MESSAGES } from "./messages.js";
import { CITY_LIST, coordsForCity } from "./cities.js";
import { sunTimes, solarAltitude, formatUtcMinutesInZone } from "./solar.js";
import { createCityDial } from "./city-dial.js";
import { createWorldMap } from "./world-map.js";
import { clockDate, syncStatus } from "../../src/javascripts/clock-time.js";
import {
    loadAlarms,
    saveAlarms,
    createAlarm,
    nextOccurrence,
    WEEKDAY_KEYS,
} from "../../src/javascripts/clock-alarms.js";

i18n.registerMessagesAll(CLOCK_MESSAGES);

/* ─────────────── 设置 ─────────────── */

settings.defineMany([
    {
        key: "clock.use24",
        type: "boolean",
        default: false,
        label: "clock.setting.use24.label",
        hint: "clock.setting.use24.hint",
        control: "switch",
        owner: "clock",
        pane: "plugins",
        order: 10,
    },
    {
        key: "clock.mapDetail",
        type: "string",
        default: "simple",
        values: ["simple", "detailed"],
        valuesLabel: ["clock.setting.mapDetail.simple", "clock.setting.mapDetail.detailed"],
        label: "clock.setting.mapDetail.label",
        hint: "clock.setting.mapDetail.hint",
        control: "segmented",
        owner: "clock",
        pane: "plugins",
        order: 11,
    },
    {
        key: "clock.networkTime",
        type: "boolean",
        default: true,
        label: "clock.setting.networkTime.label",
        hint: "clock.setting.networkTime.hint",
        control: "switch",
        owner: "clock",
        pane: "plugins",
        order: 12,
    },
    {
        key: "clock.timeSource",
        type: "string",
        default: "apple",
        values: ["apple", "microsoft", "ntsc", "custom"],
        valuesLabel: [
            "clock.setting.timeSource.apple",
            "clock.setting.timeSource.microsoft",
            "clock.setting.timeSource.ntsc",
            "clock.setting.timeSource.custom",
        ],
        label: "clock.setting.timeSource.label",
        hint: "clock.setting.timeSource.hint",
        control: "dropdown",
        owner: "clock",
        pane: "plugins",
        order: 13,
    },
    {
        key: "clock.customApi",
        type: "string",
        default: "",
        label: "clock.setting.customApi.label",
        hint: "clock.setting.customApi.hint",
        control: "text",
        owner: "clock",
        pane: "plugins",
        order: 14,
    },
]);

/* ─────────────── 常量 ─────────────── */

const CITIES_KEY = "webstartos_clock_cities";

/* 常用城市表（含经纬度）由 ./cities.js 的 CITY_LIST 提供。 */

/** 计时器快捷时长（分钟）。 */
const TIMER_PRESETS = [1, 3, 5, 10, 15, 30, 60];

/* ─────────────── 工具 ─────────────── */

const root = document.querySelector(".clock.window");
const el = (role) => root.querySelector(`[data-role="${role}"]`);

/** 取当前语言的文案；缺键时回落到中文基线。 */
function t(key, fallback = "") {
    const value = i18n.t(`clock.${key}`, null); // i18n-dynamic-ok: 前缀固定为 clock.，键名全部来自本文件内的静态字面量表
    return typeof value === "string" && value ? value : fallback;
}

/** 是否使用 24 小时制。 */
function use24() {
    return settings.get("clock.use24", false) === true;
}

/** 按当前设置格式化时间。 */
function formatTime(date, timeZone) {
    const hour12 = !use24();
    const options = {
        hour: "2-digit",
        minute: "2-digit",
        hour12,
    };
    if (timeZone) options.timeZone = timeZone;
    try {
        return new Intl.DateTimeFormat(i18n.getLanguage() || "zh-CN", options).format(date);
    } catch {
        const hh = String(date.getHours()).padStart(2, "0");
        const mm = String(date.getMinutes()).padStart(2, "0");
        return `${hh}:${mm}`;
    }
}

/** 把毫秒格式化成秒表显示（分:秒.百分秒）。 */
function formatStopwatch(ms) {
    const total = Math.max(0, ms);
    const minutes = Math.floor(total / 60000);
    const seconds = Math.floor((total % 60000) / 1000);
    const centis = Math.floor((total % 1000) / 10);
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

/** 把毫秒格式化成计时器显示（时:分:秒）。 */
function formatTimer(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** 读取城市列表（存储）。 */
function loadCities() {
    try {
        const raw = JSON.parse(localStorage.getItem(CITIES_KEY) || "[]");
        if (!Array.isArray(raw)) return [];
        return raw.filter((item) => item && typeof item.zone === "string");
    } catch {
        return [];
    }
}

/** 保存城市列表。 */
function saveCities(list) {
    try {
        localStorage.setItem(CITIES_KEY, JSON.stringify(list));
    } catch { /* 存储不可用时仅本次会话有效 */ }
}

/** 取本地时区名。 */
function localZone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
        return "UTC";
    }
}

/** 计算某时区与本地的时差（小时，可能带小数）。 */
function zoneOffsetHours(zone, now) {
    try {
        const fmt = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            hour12: false,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
        });
        const parts = {};
        fmt.formatToParts(now).forEach((p) => { parts[p.type] = p.value; });
        const asUtc = Date.UTC(
            Number(parts.year),
            Number(parts.month) - 1,
            Number(parts.day),
            Number(parts.hour) % 24,
            Number(parts.minute),
            Number(parts.second),
        );
        return (asUtc - now.getTime()) / 3600000;
    } catch {
        return 0;
    }
}

/* ─────────────── 世界时钟 ─────────────── */

const citySelect = el("city-select");
const cityList = el("world-list");
const mapWrap = el("map-wrap");
const mapHost = el("world-map");
const mapLegend = el("map-legend");
const worldHint = el("world-hint");

/** 渲染下拉框选项（带经纬度）。 */
function renderCityOptions() {
    const current = citySelect.value;
    citySelect.innerHTML = "";
    CITY_LIST.forEach(([name, zone]) => {
        const option = document.createElement("option");
        option.value = zone;
        option.textContent = name;
        citySelect.appendChild(option);
    });
    if (current) citySelect.value = current;
}

/** 将 UTC 分钟数转成城市本地 HH:mm；跨日给出「今天/明天/昨天」前缀。 */
function formatCityTimeLabel(minutesUTC, cityNow, zone) {
    const label = formatUtcMinutesInZone(minutesUTC, cityNow, zone);
    if (label === "--:--") return label;
    // 用该时区的日期判断相对城市「现在」是否跨日
    const dayOf = (m) => {
        const base = Date.UTC(cityNow.getUTCFullYear(), cityNow.getUTCMonth(), cityNow.getUTCDate());
        const d = new Date(base + m * 60000);
        try {
            return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
        } catch { return d.toISOString().slice(0, 10); }
    };
    const nowDay = dayOf(cityNow.getUTCHours() * 60 + cityNow.getUTCMinutes());
    const targetDay = dayOf(minutesUTC);
    if (targetDay > nowDay) return `${t("world.tomorrow", "明天")} ${label}`;
    if (targetDay < nowDay) return `${t("world.yesterday", "昨天")} ${label}`;
    return label;
}

/** 渲染地图（含晨昏线与城市点）。 */
function renderMap(cities, now) {
    if (!mapHost) return;
    const detail = settings.get("clock.mapDetail", "simple") === "detailed" ? "detailed" : "simple";
    const points = cities.map((city) => {
        const coords = coordsForCity(city);
        if (!coords) return null;
        const isDay = solarAltitude(now, coords.lat, coords.lon) > 0;
        return { name: city.name || city.zone, lat: coords.lat, lon: coords.lon, isDay };
    }).filter(Boolean);
    mapHost.replaceChildren(createWorldMap({ date: now, detail, cities: points }));
    if (mapLegend) mapLegend.textContent = `${t("world.day", "白天")} ●  ${t("world.night", "夜晚")} ●`;
}

/** 渲染城市卡片（含昼夜表盘、日出日落、拖动排序）。 */
function renderWorld() {
    const cities = loadCities();
    cityList.innerHTML = "";
    if (!cities.length) {
        const empty = document.createElement("div");
        empty.className = "clock-empty";
        empty.textContent = t("world.empty", "还没有添加城市。");
        cityList.appendChild(empty);
        if (mapWrap) mapWrap.hidden = true;
        if (worldHint) worldHint.textContent = "";
        return;
    }
    if (mapWrap) mapWrap.hidden = false;
    if (worldHint) worldHint.textContent = t("world.dragHint", "拖动卡片可调整顺序");

    const now = clockDate();
    const local = localZone();

    // 地图用统一时刻算晨昏线
    renderMap(cities, now);

    cities.forEach((city, index) => {
        const card = document.createElement("div");
        card.className = "clock-city";
        card.draggable = true;
        card.dataset.index = String(index);

        const coords = coordsForCity(city);
        const isDay = coords ? solarAltitude(now, coords.lat, coords.lon) > 0 : true;
        if (!isDay) card.classList.add("is-night");

        // 昼夜模拟表盘
        if (coords) {
            const dial = createCityDial(now, city.zone, isDay, 52);
            card.appendChild(dial);
        } else {
            const placeholder = document.createElement("div");
            placeholder.className = "clock-dial";
            placeholder.style.width = "52px";
            card.appendChild(placeholder);
        }

        const name = document.createElement("div");
        name.className = "clock-city-name";
        name.textContent = city.name || city.zone;

        const time = document.createElement("div");
        time.className = "clock-city-time";
        time.textContent = formatTime(now, city.zone);

        const diff = document.createElement("div");
        diff.className = "clock-city-diff";
        if (city.zone === local) {
            diff.textContent = t("world.local", "本地");
        } else {
            const hours = zoneOffsetHours(city.zone, now);
            const sign = hours >= 0 ? "+" : "-";
            const abs = Math.abs(hours);
            const hh = String(Math.floor(abs)).padStart(2, "0");
            const mm = String(Math.round((abs - Math.floor(abs)) * 60)).padStart(2, "0");
            diff.textContent = `${t("world.diff", "与本地相差")} ${sign}${hh}:${mm}`;
        }

        // 日出 / 日落
        const sun = document.createElement("div");
        sun.className = "clock-city-sun";
        if (coords) {
            const times = sunTimes(now, coords.lat, coords.lon);
            const rise = formatCityTimeLabel(times.sunrise, now, city.zone);
            const set = formatCityTimeLabel(times.sunset, now, city.zone);
            const riseLine = document.createElement("div");
            riseLine.innerHTML = `${t("world.sunrise", "日出")} <b>${rise}</b>`;
            const setLine = document.createElement("div");
            setLine.innerHTML = `${t("world.sunset", "日落")} <b>${set}</b>`;
            sun.append(riseLine, setLine);
        }
        card.append(name, time, diff, sun);

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "clock-city-remove";
        remove.textContent = t("world.remove", "移除");
        remove.addEventListener("click", (e) => {
            e.stopPropagation();
            saveCities(loadCities().filter((c, i) => i !== index));
            renderWorld();
        });
        card.appendChild(remove);

        // 拖动排序
        card.addEventListener("dragstart", (e) => {
            card.classList.add("is-dragging");
            e.dataTransfer.setData("text/plain", String(index));
            e.dataTransfer.effectAllowed = "move";
        });
        card.addEventListener("dragend", () => {
            card.classList.remove("is-dragging");
            cityList.querySelectorAll(".is-drop-target").forEach((n) => n.classList.remove("is-drop-target"));
        });
        card.addEventListener("dragover", (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            card.classList.add("is-drop-target");
        });
        card.addEventListener("dragleave", () => card.classList.remove("is-drop-target"));
        card.addEventListener("drop", (e) => {
            e.preventDefault();
            card.classList.remove("is-drop-target");
            const from = Number(e.dataTransfer.getData("text/plain"));
            if (!Number.isInteger(from) || from === index) return;
            const list = loadCities();
            if (from < 0 || from >= list.length) return;
            const [moved] = list.splice(from, 1);
            list.splice(index, 0, moved);
            saveCities(list);
            renderWorld();
        });

        cityList.appendChild(card);
    });
}

el("city-add").addEventListener("click", () => {
    const zone = citySelect.value;
    if (!zone) return;
    const cities = loadCities();
    if (cities.some((c) => c.zone === zone)) return;
    const selected = citySelect.selectedOptions[0];
    const meta = CITY_LIST.find((c) => c[1] === zone);
    cities.push({
        name: selected ? selected.textContent : zone,
        zone,
        lat: meta ? meta[2] : undefined,
        lon: meta ? meta[3] : undefined,
    });
    saveCities(cities);
    renderWorld();
});

/* ─────────────── 闹钟 ─────────────── */

const alarmList = el("alarm-list");

/** 渲染闹钟列表。 */
function renderAlarms() {
    const alarms = loadAlarms();
    alarmList.innerHTML = "";
    if (!alarms.length) {
        const empty = document.createElement("div");
        empty.className = "clock-empty";
        empty.textContent = t("alarm.empty", "还没有闹钟。");
        alarmList.appendChild(empty);
        return;
    }
    const now = clockDate();
    alarms.forEach((alarm) => {
        const row = document.createElement("div");
        row.className = `clock-alarm${alarm.enabled ? "" : " is-off"}`;

        const time = document.createElement("div");
        time.className = "clock-alarm-time";
        const hh = String(alarm.hour).padStart(2, "0");
        const mm = String(alarm.minute).padStart(2, "0");
        time.textContent = use24() ? `${hh}:${mm}` : formatTime(new Date(now.getFullYear(), now.getMonth(), now.getDate(), alarm.hour, alarm.minute));

        const meta = document.createElement("div");
        meta.className = "clock-alarm-meta";

        const label = document.createElement("div");
        label.className = "clock-alarm-label";
        label.textContent = alarm.label || t("alarm.labelPh", "闹钟");

        const next = document.createElement("div");
        next.className = "clock-alarm-next";
        const upcoming = nextOccurrence(alarm, now);
        next.textContent = upcoming
            ? `${t("alarm.next", "下次提醒")} ${formatTime(upcoming)}`
            : t("alarm.off", "已关闭");

        meta.append(label, next);

        const days = document.createElement("div");
        days.className = "clock-weekdays";
        WEEKDAY_KEYS.forEach((key, index) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = `clock-weekday${alarm.days.includes(index) ? " is-on" : ""}`;
            button.textContent = t(`alarm.weekdays.${key}`, key); // i18n-dynamic-ok: key 来自 WEEKDAY_KEYS 固定七项
            button.title = t("alarm.repeat", "重复");
            button.addEventListener("click", () => {
                const list = loadAlarms().map((a) => {
                    if (a.id !== alarm.id) return a;
                    const nextDays = a.days.includes(index)
                        ? a.days.filter((d) => d !== index)
                        : [...a.days, index];
                    return { ...a, days: nextDays, repeat: false };
                });
                saveAlarms(list);
                renderAlarms();
            });
            days.appendChild(button);
        });

        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = `clock-alarm-toggle${alarm.enabled ? " is-on" : ""}`;
        toggle.setAttribute("aria-label", alarm.enabled ? t("alarm.on", "已开启") : t("alarm.off", "已关闭"));
        toggle.addEventListener("click", () => {
            const list = loadAlarms().map((a) => (a.id === alarm.id ? { ...a, enabled: !a.enabled } : a));
            saveAlarms(list);
            renderAlarms();
        });

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "clock-city-remove";
        remove.textContent = t("alarm.delete", "删除");
        remove.addEventListener("click", () => {
            saveAlarms(loadAlarms().filter((a) => a.id !== alarm.id));
            renderAlarms();
        });

        row.append(time, meta, days, toggle, remove);
        alarmList.appendChild(row);
    });
}

el("alarm-add").addEventListener("click", () => {
    const alarms = loadAlarms();
    alarms.push(createAlarm({ label: "" }));
    saveAlarms(alarms);
    renderAlarms();
});

/* ─────────────── 秒表 ─────────────── */

const swDisplay = el("sw-display");
const swLapList = el("sw-lap-list");
let swRunning = false;
let swBase = 0;
let swStartedAt = 0;
let swLaps = [];
let swFrame = 0;

/** 秒表当前经过的毫秒数。 */
function swElapsed() {
    return swBase + (swRunning ? performance.now() - swStartedAt : 0);
}

/** 渲染秒表。 */
function renderStopwatch() {
    swDisplay.textContent = formatStopwatch(swElapsed());
    swLapList.innerHTML = "";
    if (!swLaps.length) {
        const empty = document.createElement("li");
        empty.className = "clock-empty";
        empty.textContent = t("stopwatch.empty", "还没有计次记录。");
        swLapList.appendChild(empty);
        return;
    }
    swLaps.forEach((lap, index) => {
        const item = document.createElement("li");
        item.className = "clock-lap-item";
        const left = document.createElement("span");
        left.textContent = `计次 ${swLaps.length - index}`;
        const right = document.createElement("span");
        right.textContent = formatStopwatch(lap.total);
        item.append(left, right);
        swLapList.appendChild(item);
    });
}

/** 秒表计时循环（仅在运行时开）。 */
function swLoop() {
    renderStopwatch();
    if (swRunning) swFrame = requestAnimationFrame(swLoop);
}

el("sw-toggle").addEventListener("click", () => {
    if (swRunning) {
        swBase = swElapsed();
        swRunning = false;
        cancelAnimationFrame(swFrame);
    } else {
        swStartedAt = performance.now();
        swRunning = true;
        swFrame = requestAnimationFrame(swLoop);
    }
    renderStopwatch();
});

el("sw-reset").addEventListener("click", () => {
    swRunning = false;
    cancelAnimationFrame(swFrame);
    swBase = 0;
    swLaps = [];
    renderStopwatch();
});

el("sw-lap").addEventListener("click", () => {
    if (!swRunning && !swBase) return;
    const total = swElapsed();
    swLaps.unshift({ total, split: total - (swLaps[0] ? swLaps[0].total : 0) });
    renderStopwatch();
});

/* ─────────────── 计时器 ─────────────── */

const tmDisplay = el("tm-display");
const tmPresets = el("tm-presets");
let tmTotal = 0;
let tmRemaining = 0;
let tmRunning = false;
let tmStartedAt = 0;
let tmHandle = 0;

TIMER_PRESETS.forEach((minutes) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "clock-preset";
    button.textContent = `${minutes} ${t("timer.minutes", "分钟")}`;
    button.addEventListener("click", () => {
        tmTotal = minutes * 60000;
        tmRemaining = tmTotal;
        tmRunning = false;
        clearInterval(tmHandle);
        renderTimer();
    });
    tmPresets.appendChild(button);
});

/** 渲染计时器。 */
function renderTimer() {
    tmDisplay.textContent = formatTimer(tmRunning ? tmRemaining - (performance.now() - tmStartedAt) : tmRemaining);
}

/** 计时器到点：通知 + 提示音。 */
function timerFinished() {
    tmRunning = false;
    clearInterval(tmHandle);
    tmRemaining = 0;
    renderTimer();
    const name = t("timer.done", "计时结束");
    try {
        const notify = globalThis.__notify || window.__notify;
        if (notify && typeof notify.show === "function") {
            notify.show({ title: name, text: t("timer.doneText", "{name} 的计时已经结束。").replace("{name}", name), duration: 0 });
        }
    } catch { /* 通知不可用时忽略 */ }
    try {
        const sound = globalThis.__sound;
        if (sound && typeof sound.playTone === "function") sound.playTone("alert");
    } catch { /* 声音不可用时忽略 */ }
}

el("tm-toggle").addEventListener("click", () => {
    if (tmRunning) {
        tmRemaining = Math.max(0, tmRemaining - (performance.now() - tmStartedAt));
        tmRunning = false;
        clearInterval(tmHandle);
    } else {
        if (tmRemaining <= 0) tmRemaining = 5 * 60000;
        tmStartedAt = performance.now();
        tmRunning = true;
        clearInterval(tmHandle);
        tmHandle = setInterval(() => {
            if (tmRemaining - (performance.now() - tmStartedAt) <= 0) timerFinished();
            else renderTimer();
        }, 200);
    }
    renderTimer();
});

el("tm-reset").addEventListener("click", () => {
    tmRunning = false;
    clearInterval(tmHandle);
    tmRemaining = tmTotal;
    renderTimer();
});

/* ─────────────── 页签 ─────────────── */

const TABS = ["world", "alarms", "stopwatch", "timer"];

/** 切换页签。 */
function selectTab(name) {
    TABS.forEach((tab) => {
        const button = root.querySelector(`.clock-tab[data-tab="${tab}"]`);
        const panel = root.querySelector(`.clock-panel[data-panel="${tab}"]`);
        if (!button || !panel) return;
        const active = tab === name;
        button.setAttribute("aria-selected", active ? "true" : "false");
        panel.hidden = !active;
    });
    if (name === "world") renderWorld();
    if (name === "alarms") renderAlarms();
    if (name === "stopwatch") renderStopwatch();
    if (name === "timer") renderTimer();
}

root.querySelectorAll(".clock-tab").forEach((button) => {
    button.addEventListener("click", () => selectTab(button.dataset.tab));
});

/* ─────────────── 顶栏菜单命令 ─────────────── */

const MENU_COMMANDS = {
    clockSelectTab(name) { if (TABS.includes(name)) selectTab(name); },
};
const MENU_KEYS = Object.keys(MENU_COMMANDS);

function registerMenuCommands() {
    window.__menuActions = window.__menuActions || {};
    MENU_KEYS.forEach((key) => { window.__menuActions[key] = MENU_COMMANDS[key]; });
}

/* ─────────────── 卸载清理 ─────────────── */

const onClockUnload = (event) => {
    if ((event.detail || {}).id !== "clock") return;
    window.removeEventListener("plugin-unload", onClockUnload);
    MENU_KEYS.forEach((key) => {
        if (window.__menuActions && window.__menuActions[key] === MENU_COMMANDS[key]) delete window.__menuActions[key];
    });
};
window.addEventListener("plugin-unload", onClockUnload);

/* ─────────────── 文案与初始化 ─────────────── */

function applyText() {
    TABS.forEach((tab) => {
        const label = root.querySelector(`.clock-tab[data-tab="${tab}"] .clock-tab-label`);
        if (label) label.textContent = t(`tab.${tab}`, tab); // i18n-dynamic-ok: tab 来自 TABS 固定四项
    });
    el("city-add").textContent = t("world.add", "添加城市");
    el("alarms-title").textContent = t("tab.alarms", "闹钟");
    el("alarm-add").textContent = t("alarm.add", "添加闹钟");
    el("sw-lap").textContent = t("stopwatch.lap", "计次");
    el("sw-toggle").textContent = t("stopwatch.start", "开始");
    el("sw-reset").textContent = t("stopwatch.reset", "复位");
    el("sw-laps-title").textContent = t("stopwatch.laps", "计次记录");
    el("tm-toggle").textContent = t("timer.start", "开始");
    el("tm-reset").textContent = t("timer.reset", "复位");
    renderSyncState();
}

/** 页头显示网络校时状态。 */
function renderSyncState() {
    if (!worldHint) return;
    const status = syncStatus();
    const label = t(`setting.syncState.${status.state}`, status.state); // i18n-dynamic-ok: 状态来自 clock-time.js 的固定枚举
    const base = t("world.dragHint", "拖动卡片可调整顺序");
    worldHint.textContent = `${label} · ${base}`;
}

function refreshButtons() {
    el("sw-toggle").textContent = swRunning ? t("stopwatch.stop", "停止") : t("stopwatch.start", "开始");
    el("tm-toggle").textContent = tmRunning ? t("timer.pause", "暂停") : t("timer.start", "开始");
    el("sw-lap").textContent = t("stopwatch.lap", "计次");
}

// 每秒刷新世界时钟的读数与计时器读数。
setInterval(() => {
    if (!root.querySelector('.clock-panel[data-panel="world"]').hidden) renderWorld();
    if (!root.querySelector('.clock-panel[data-panel="timer"]').hidden) renderTimer();
    if (!root.querySelector('.clock-panel[data-panel="stopwatch"]').hidden) renderStopwatch();
}, 1000);

if (i18n.onChange) i18n.onChange(() => { applyText(); renderWorld(); renderAlarms(); });
settings.on("clock.use24", () => { renderWorld(); renderAlarms(); });
settings.on("clock.mapDetail", () => { renderWorld(); });

// 网络校时状态变化时更新页头（并顺带刷新世界时钟读数）
document.addEventListener("clock-sync-changed", () => {
    renderSyncState();
    if (!root.querySelector('.clock-panel[data-panel="world"]').hidden) renderWorld();
});

applyText();
refreshButtons();
registerMenuCommands();
renderCityOptions();
renderWorld();
renderAlarms();
renderStopwatch();
renderTimer();
selectTab("world");
