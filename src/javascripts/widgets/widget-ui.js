/**
 * widgets/widget-ui.js —— 小组件共享 UI 构件（重构建议 W2 / W3 / W4）
 *
 * 把「视觉规范」「占位骨架」「最后更新」三件跨组件复用的事收拢到一处：
 * - skeletonRow()      静态半透明骨架块：没有真实数据时用它表达「此处待填充」，
 *                      而不是画一个像真的一样的假数值（G9）。
 * - attachUpdatedAt()  轻量「更新于 HH:MM」标签：只在拿到真实时间戳时显示时间；
 *                      拿不到就显示「无数据源」，绝不伪造更新时间（G9）。
 *
 * 本模块只操作 DOM、不持有状态、不发网络请求；所有文案走 i18n 静态键（G3）。
 */

import { i18n } from "../i18n.js";

/**
 * 创建一行骨架块（W3）。宽度 / 高度用内联样式以便不同版式复用，
 * 视觉由 .wg-skeleton 统一定义（半透明、无数据含义）。
 * @param {string} [width="60%"] CSS 宽度
 * @param {number} [height=12] 像素高度
 * @returns {HTMLSpanElement}
 */
export function skeletonRow(width = "60%", height = 12) {
    const el = document.createElement("span");
    el.className = "wg-skeleton";
    el.style.width = width;
    el.style.height = `${height}px`;
    return el;
}

/**
 * 给组件挂一个「最后更新」标签（W4）。
 * - 有真实时间戳（getUpdatedAt 返回有效 Date）→ 显示「更新于 HH:MM」，并按 intervalMs 周期刷新；
 * - 无数据源 → 显示「无数据源」，不启动定时器，也不编造时间。
 * @param {HTMLElement} container 组件内容容器（绝对定位，标签会追加到末尾）
 * @param {object} [opts]
 * @param {() => (Date|number|null)} [opts.getUpdatedAt] 返回真实更新时间的函数
 * @param {number} [opts.intervalMs=60000] 刷新间隔（默认 60s，避免实时动画）
 * @returns {() => void} cleanup，销毁组件时调用
 */
export function attachUpdatedAt(container, opts = {}) {
    const { getUpdatedAt, intervalMs = 60000 } = opts;
    const label = document.createElement("span");
    label.className = "wg-updated";
    container.appendChild(label);

    let timer = null;
    const render = () => {
        let ts = null;
        if (typeof getUpdatedAt === "function") {
            try { ts = getUpdatedAt(); } catch { ts = null; }
        }
        if (ts instanceof Date) ts = ts.getTime();
        if (typeof ts === "number" && Number.isFinite(ts)) {
            const d = new Date(ts);
            const hh = String(d.getHours()).padStart(2, "0");
            const mm = String(d.getMinutes()).padStart(2, "0");
            label.textContent = `${i18n.t("widgets.updatedAt", "更新于")} ${hh}:${mm}`;
        } else {
            label.textContent = i18n.t("widgets.noDataSource", "无数据源");
        }
    };

    render();
    const offLang = i18n.onChange(render);
    if (typeof getUpdatedAt === "function") {
        timer = setInterval(render, intervalMs);
    }
    return () => {
        if (timer) clearInterval(timer);
        if (typeof offLang === "function") offLang();
        if (label.parentNode) label.parentNode.removeChild(label);
    };
}
