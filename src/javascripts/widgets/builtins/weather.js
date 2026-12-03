/**
 * widgets/builtins/weather.js —— 天气小组件（F-18，本地占位）
 *
 * 原版 weather 小组件需要外部天气数据源（定位 + 网络服务）。Deskly 是纯本地 MV3
 * 扩展，G9 禁止假数据：这里只保留版式骨架与明确降级说明，不编造城市/温度/图标。
 * 待真实数据源接入后替换 render，并把 getUpdatedAt 接上真实时间戳即可。
 *
 * 重构建议 W1/W3/W4：medium 与 large 采用不同的骨架密度（不拉伸同一套内容），
 * 用静态半透明骨架块表达「此处待填充」，并挂「无数据源」更新标签。
 */

import { i18n } from "../../i18n.js";
import { skeletonRow, attachUpdatedAt } from "../widget-ui.js";

export const weatherWidget = [
    {
        id: "weather",
        sizes: ["medium", "large"],
        render(container, size) {
            container.classList.add("wg-weather");

            const head = document.createElement("p");
            head.className = "wg-weather__title";
            head.textContent = i18n.t("widgets.weather", "天气");

            // 骨架区：medium 三行、large 五行 —— 尺寸间重新平衡密度，而非拉伸（W1）。
            const skeleton = document.createElement("div");
            skeleton.className = "wg-weather__skeleton";
            const rows = size === "large" ? 5 : 3;
            const widths = size === "large"
                ? ["48%", "72%", "36%", "64%", "42%"]
                : ["58%", "80%", "46%"];
            for (let i = 0; i < rows; i++) {
                skeleton.appendChild(skeletonRow(widths[i], i === 0 ? 18 : 12));
            }

            const note = document.createElement("p");
            note.className = "wg-weather__note";
            note.textContent = i18n.t("widgets.weatherNote", "实时天气需要联网数据源，当前仅保留版式");

            container.append(head, skeleton, note);
            const cleanupUpdated = attachUpdatedAt(container, {
                // 无真实数据源 → getUpdatedAt 返回 null，显示「无数据源」而非假时间（G9/W4）。
                getUpdatedAt: () => null,
            });

            const off = i18n.onChange(() => {
                head.textContent = i18n.t("widgets.weather", "天气");
                note.textContent = i18n.t("widgets.weatherNote", "实时天气需要联网数据源，当前仅保留版式");
            });
            return () => {
                if (typeof off === "function") off();
                cleanupUpdated();
            };
        },
    },
];
