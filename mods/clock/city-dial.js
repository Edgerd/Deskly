/**
 * city-dial.js — 世界时钟城市卡片上的昼夜模拟表盘
 *
 * 白天：白底、黑色刻度、黑指针；夜晚：深蓝底、浅色刻度、白指针。
 * 表盘指针按该城市的本地时间静止摆放（不走秒针，与原版一致）。
 * 纯 SVG 拼装，零网络、无外部依赖。
 */

const NS = "http://www.w3.org/2000/svg";

function svgEl(name, attrs) {
    const node = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
    return node;
}

/**
 * 生成一个昼夜表盘 SVG 元素。
 * @param {Date} date 当前时刻（用该城市时区格式化）
 * @param {string} timeZone IANA 时区
 * @param {boolean} isDay 是否白天
 * @param {number} size 像素边长
 * @returns {SVGElement}
 */
export function createCityDial(date, timeZone, isDay, size = 48) {
    const svg = svgEl("svg", {
        viewBox: "0 0 100 100",
        width: size,
        height: size,
        class: "clock-dial" + (isDay ? " clock-dial-day" : " clock-dial-night"),
        "aria-hidden": "true",
    });
    const face = isDay ? "#ffffff" : "#1c2230";
    const tickMajor = isDay ? "#1c1c1e" : "#e8ecf4";
    const tickMinor = isDay ? "#b0b0b6" : "#5a6478";
    const handColor = isDay ? "#1c1c1e" : "#ffffff";
    const accent = "#ff9f0a";

    // 表盘底色 + 细边
    svg.appendChild(svgEl("circle", { cx: 50, cy: 50, r: 49, fill: face, stroke: isDay ? "#d6d6db" : "#394157", "stroke-width": 2 }));

    // 60 根刻度（12 粗 + 48 细），用 path
    const hourParts = [], minuteParts = [];
    for (let i = 0; i < 60; i++) {
        const angle = (i * 6) * Math.PI / 180;
        const outer = 44;
        const inner = i % 5 === 0 ? 34 : 39;
        const x1 = (50 + Math.sin(angle) * inner).toFixed(2);
        const y1 = (50 - Math.cos(angle) * inner).toFixed(2);
        const x2 = (50 + Math.sin(angle) * outer).toFixed(2);
        const y2 = (50 - Math.cos(angle) * outer).toFixed(2);
        const d = `M${x1} ${y1}L${x2} ${y2}`;
        (i % 5 === 0 ? hourParts : minuteParts).push(d);
    }
    if (minuteParts.length) svg.appendChild(svgEl("path", { d: minuteParts.join(""), stroke: tickMinor, "stroke-width": 1.6, fill: "none" }));
    if (hourParts.length) svg.appendChild(svgEl("path", { d: hourParts.join(""), stroke: tickMajor, "stroke-width": 3, "stroke-linecap": "round", fill: "none" }));

    // 取该城市的本地时/分/秒
    let h = 0, m = 0, s = 0;
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
        }).formatToParts(date);
        const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
        h = get("hour") % 12; m = get("minute"); s = get("second");
    } catch {
        h = date.getHours() % 12; m = date.getMinutes(); s = date.getSeconds();
    }

    // 时针 / 分针（圆头），橙色秒针
    const hourAngle = (h * 30 + m * 0.5);
    const minuteAngle = (m * 6 + s * 0.1);
    const secondAngle = (s * 6);
    const hand = (angle, length, tail, width, color) => {
        const rad = (angle - 90) * Math.PI / 180;
        const x1 = (50 + Math.cos(rad) * -tail).toFixed(2);
        const y1 = (50 + Math.sin(rad) * -tail).toFixed(2);
        const x2 = (50 + Math.cos(rad) * length).toFixed(2);
        const y2 = (50 + Math.sin(rad) * length).toFixed(2);
        return svgEl("line", { x1, y1, x2, y2, stroke: color, "stroke-width": width, "stroke-linecap": "round" });
    };
    svg.appendChild(hand(hourAngle, 24, 6, 5, handColor));
    svg.appendChild(hand(minuteAngle, 34, 8, 3.4, handColor));
    svg.appendChild(hand(secondAngle, 38, 10, 1.6, accent));
    svg.appendChild(svgEl("circle", { cx: 50, cy: 50, r: 3, fill: "#e0a03c" }));

    return svg;
}
