/**
 * world-map.js — 世界地图 + 晨昏线（等距圆柱投影）
 *
 * 用等距圆柱投影把陆地轮廓画成 SVG，并按太阳直射点计算晨昏线：
 *  - 夜半球：覆盖一层半透明深色 path
 *  - 晨昏线：按 cos(天顶角)=0 的曲线逐经度采样成 path
 *  - 城市点：橙色圆点，昼/夜用不同亮度
 *
 * 纯本地数据（world-map-data.js）+ NOAA 太阳位置（solar.js），零网络。
 */

import { WORLD_SIMPLE, WORLD_DETAILED, shapesToPath } from "./world-map-data.js";
import { subsolarPoint } from "./solar.js";

const NS = "http://www.w3.org/2000/svg";
const MAP_W = 360;
const MAP_H = 180;

function svgEl(name, attrs) {
    const node = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
    return node;
}

/**
 * 计算夜半球的边界（晨昏线）多边形。
 * 等距圆柱投影下，晨昏线满足：sin(lat)·sin(dec) + cos(lat)·cos(dec)·cos(lon - subsolarLon) = 0
 * 解出每个经度 lon 对应的晨昏纬度 lat = atan(-cos(lon-lon0) / tan(dec))。
 *
 * @param {Date} date 时刻
 * @returns {string} SVG path d
 */
function terminatorPath(date) {
    const { lat: decLat, lon: lon0 } = subsolarPoint(date);
    const dec = decLat * Math.PI / 180;
    if (Math.abs(dec) < 1e-6) {
        // 赤道上（二分日）：晨昏线是两条竖线（lon0±90）
        return "";
    }
    const nightSide = dec > 0 ? -1 : 1; // 夜半球方向（南/北）
    const upper = [], lower = [];
    for (let lonDeg = -180; lonDeg <= 180; lonDeg += 3) {
        const delta = (lonDeg - lon0) * Math.PI / 180;
        let lat = Math.atan(-Math.cos(delta) / Math.tan(dec)) * 180 / Math.PI;
        lat = Math.max(-90, Math.min(90, lat));
        const x = ((lonDeg + 180) / 360 * MAP_W).toFixed(2);
        const y = ((90 - lat) / 180 * MAP_H).toFixed(2);
        upper.push(`${x} ${y}`);
    }
    // 夜半球 = 晨昏线 + 极侧边角（直射在北半球时夜区在南侧，反之亦然）
    const poleY = nightSide < 0 ? MAP_H : 0;
    const d = `M${upper.join(" L")} L${MAP_W} ${poleY} L0 ${poleY} Z`;
    return d;
}

/**
 * 生成完整世界地图 SVG 元素。
 * @param {object} opts {date, detail:'simple'|'detailed', cities:[{name,zone,lat,lon,isDay}], use24:boolean}
 * @returns {SVGElement}
 */
export function createWorldMap(opts) {
    const { date = new Date(), detail = "simple", cities = [] } = opts || {};
    const svg = svgEl("svg", {
        viewBox: `0 0 ${MAP_W} ${MAP_H}`,
        class: "clock-worldmap" + (detail === "detailed" ? " clock-worldmap-detailed" : ""),
        preserveAspectRatio: "xMidYMid meet",
        "aria-hidden": "true",
    });

    // 海洋底色
    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: MAP_W, height: MAP_H, fill: "#22304a" }));

    // 夜半球遮罩（晨昏线）
    const term = terminatorPath(date);
    if (term) svg.appendChild(svgEl("path", { d: term, fill: "rgba(6,12,26,0.55)" }));

    // 陆地轮廓
    const shapes = detail === "detailed" ? WORLD_DETAILED : WORLD_SIMPLE;
    svg.appendChild(svgEl("path", {
        d: shapesToPath(shapes, MAP_W, MAP_H),
        fill: "#3d4a63",
        stroke: "#5a6780",
        "stroke-width": 0.5,
    }));

    // 城市点
    cities.forEach((city) => {
        if (typeof city.lat !== "number" || typeof city.lon !== "number") return;
        const cx = (city.lon + 180) / 360 * MAP_W;
        const cy = (90 - city.lat) / 180 * MAP_H;
        const group = svgEl("g", { class: "clock-map-city" });
        group.appendChild(svgEl("circle", {
            cx: cx.toFixed(2), cy: cy.toFixed(2), r: 2.6,
            fill: city.isDay ? "#ff9f0a" : "#7fa0d0",
            stroke: "#ffffff", "stroke-width": 0.7,
        }));
        const label = svgEl("text", {
            x: (cx + 3.5).toFixed(2), y: (cy + 1.2).toFixed(2),
            fill: "#e8ecf4", "font-size": 3.2, "font-family": "sans-serif",
        });
        label.textContent = city.name || "";
        group.appendChild(label);
        svg.appendChild(group);
    });

    return svg;
}
