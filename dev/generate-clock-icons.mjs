/**
 * 生成时钟应用的分钟级图标帧（SVG）。
 *
 * 每个文件对应「12 小时制的小时 + 分钟」组合（共 12 × 60 = 720 个）：
 *   - 时针 / 分针用 SMIL 连续旋转（负 begin 偏移让加载瞬间就落在正确角度，并随时间继续走）；
 *   - 秒针用 60s 循环的 SMIL，从 0 秒起走。
 * 内核 clock-service.js 每到整分边界就把程序坞 / 启动台 / 桌面上的图标切到对应帧。
 *
 * 另外生成「无秒针」版本（icons/nosecond/）：程序坞里的时钟图标按原版 macOS 行为
 * 不显示秒针，启动台 / 桌面等位置仍显示秒针。两版文件名一致，dock 侧在解析图标时
 * 单独映射到 nosecond/ 目录。
 *
 * 用法：node dev/generate-clock-icons.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(HERE, "..", "mods", "clock", "icons");
const NOSECOND_DIR = resolve(OUT_DIR, "nosecond");

const CX = 128;
const CY = 128;

// 表盘白底方块在画布里只占 ~82%：macOS 图标资源（assets/icons/*.webp）的实心内容
// 约占画布 82%，四周留一圈透明边。铺满 100%（更早的版本是 94.5%）会让程序坞里
// 这枚图标明显比邻居大一号 —— 底板是整块不透明白方，视觉重量尤其重。
// 做法：整块表盘几何（含白底方块）统一按中心缩放，白底方块边长 242 → 209.9。
const PLATE = 209.9;                 // 白底方块最终边长（256 × 0.82，与 assets/icons/*.webp 的实心占比一致）
const DIAL_SCALE = PLATE / 242;     // 表盘整体缩放系数（相对原 242 画布）
const PLATE_CENTER = 128;

// 圆角半径：原版 macOS 时钟图标的圆角比早期版本更大（实测圆角/边长 ≈ 0.24，
// 早期 rx=54 只有 ≈ 0.18，明显偏方）。rx=70 缩放后正好落在 ≈ 0.237，与原版一致。
const PLATE_RADIUS = 70;

/** 表盘刻度：12 根粗黑，其余细灰（按粗细分两条 path，减小文件体积） */
function ticks() {
  const major = [];
  const minor = [];
  for (let i = 0; i < 60; i += 1) {
    const isMajor = i % 5 === 0;
    const angle = (i * 6 * Math.PI) / 180;
    const outer = 112;
    const inner = isMajor ? 92 : 101;
    const x1 = CX + Math.sin(angle) * inner;
    const y1 = CY - Math.cos(angle) * inner;
    const x2 = CX + Math.sin(angle) * outer;
    const y2 = CY - Math.cos(angle) * outer;
    (isMajor ? major : minor).push(
      `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`,
    );
  }
  return (
    `<path d="${major.join("")}" stroke="#1c1c1e" stroke-width="5" stroke-linecap="round" fill="none"/>` +
    `<path d="${minor.join("")}" stroke="#a9a9ae" stroke-width="3" stroke-linecap="round" fill="none"/>`
  );
}

/** 数字 12 / 3 / 6 / 9 */
function numerals() {
  const marks = [
    { text: "12", x: 0, y: -74 },
    { text: "3", x: 74, y: 0 },
    { text: "6", x: 0, y: 74 },
    { text: "9", x: -74, y: 0 },
  ];
  return marks
    .map(
      (m) =>
        `<text x="${(CX + m.x).toFixed(2)}" y="${(CY + m.y).toFixed(2)}" text-anchor="middle" dominant-baseline="central" font-family="'Helvetica Neue', Helvetica, Arial, sans-serif" font-size="34" font-weight="600" fill="#1c1c1e">${m.text}</text>`,
    )
    .join("");
}

/** 一根指针：形状朝上（12 点方向），由外层 <g> 的 SMIL 旋转负责摆位 */
function hand({ length, tail, width, stroke, dur, begin }) {
  return (
    `<g><animateTransform attributeName="transform" type="rotate" from="0 ${CX} ${CY}" to="360 ${CX} ${CY}" dur="${dur}" begin="${begin}" repeatCount="indefinite"/>` +
    `<line x1="${CX}" y1="${(CY + tail).toFixed(2)}" x2="${CX}" y2="${(CY - length).toFixed(2)}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round"/></g>`
  );
}

/**
 * @param {number} hour 12 小时制小时（0-11）
 * @param {number} minute 分钟
 * @param {boolean} withSecond 是否包含秒针（程序坞版本不需要）
 */
function frameSvg(hour, minute, withSecond) {
  const hourBegin = -(hour * 3600 + minute * 60);
  const minuteBegin = -(minute * 60);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">` +
    `<g transform="translate(${PLATE_CENTER} ${PLATE_CENTER}) scale(${DIAL_SCALE.toFixed(4)}) translate(-${PLATE_CENTER} -${PLATE_CENTER})">` +
    `<rect x="7" y="7" width="242" height="242" rx="${PLATE_RADIUS}" fill="#fcfcfd" stroke="#d6d6db" stroke-width="2"/>` +
    ticks() +
    numerals() +
    hand({ length: 56, tail: 8, width: 11, stroke: "#1c1c1e", dur: "43200s", begin: `${hourBegin}s` }) +
    hand({ length: 84, tail: 12, width: 8, stroke: "#1c1c1e", dur: "3600s", begin: `${minuteBegin}s` }) +
    (withSecond ? hand({ length: 96, tail: 22, width: 3, stroke: "#ff9f0a", dur: "60s", begin: "0s" }) : "") +
    `<circle cx="${CX}" cy="${CY}" r="6" fill="#e0a03c"/>` +
    `</g>` +
    `</svg>\n`
  );
}

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(NOSECOND_DIR, { recursive: true });
let count = 0;
for (let hour = 1; hour <= 12; hour += 1) {
  // 12 点整对应 0 点方向
  const hourIndex = hour % 12;
  for (let minute = 0; minute < 60; minute += 1) {
    const name = `clock-${String(hour).padStart(2, "0")}${String(minute).padStart(2, "0")}.svg`;
    writeFileSync(resolve(OUT_DIR, name), frameSvg(hourIndex, minute, true), "utf8");
    writeFileSync(resolve(NOSECOND_DIR, name), frameSvg(hourIndex, minute, false), "utf8");
    count += 1;
  }
}
console.log(`generated ${count} clock frames (+ ${count} no-second) in ${OUT_DIR}`);
