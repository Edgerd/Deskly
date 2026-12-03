/**
 * dock/mobile-touch.js — Dock 触屏特调（只加不改，原 dock.js 不动）。
 *
 * 触屏没有 mousemove，dock.js 的放大动画（pointerMoveHooks → animation rAF）和
 * 悬浮提示全部失效。这里用触摸事件把手指当作"虚拟鼠标"喂给同一套管线：
 * - 手指在 Dock 上滑动 → 合成 document mousemove（复用 dock.js 唯一的全局监听），
 *   滑过哪个图标放大哪个，与鼠标悬浮完全一致；
 * - 手指抬起 → 合成一次远处 mousemove，图标回缩、提示条消失（松手恢复默认大小）；
 * - 点按图标 → dock/drag.js 走 Pointer Events 天然兼容触屏，松开即打开，不干预；
 * - 长按图标 ≥500ms 不动 → 合成 contextmenu（dock.js:1163 的右键处理接管：
 *   运行中的应用弹窗口缩略条，其余弹右键菜单），移动超过 10px 视为拖动排序并取消。
 */

import { isMobileDevice } from "../mobile-landscape.js";

if (isMobileDevice()) {
    const dock = document.getElementById("dock");
    if (dock) {
        const LONG_PRESS_MS = 500;
        const MOVE_THRESHOLD = 10;

        // 触摸会话：一次接触内的状态（合成 mousemove / 长按计时）
        let session = null; // { x, y, timer, fired }

        const synMouseMove = (x, y) => {
            document.dispatchEvent(new MouseEvent("mousemove", {
                bubbles: true, cancelable: true, clientX: x, clientY: y,
            }));
        };

        dock.addEventListener("touchstart", (e) => {
            if (e.touches.length !== 1) { session = null; return; }
            const t = e.touches[0];
            session = { x0: t.clientX, y0: t.clientY, fired: false, timer: 0 };
            // 立即喂一次坐标：悬停高亮 / 放大动画即时响应，不等手指移动
            synMouseMove(t.clientX, t.clientY);
            const cell = e.target.closest && e.target.closest(".container[data-app]");
            if (cell) {
                session.timer = setTimeout(() => {
                    if (!session || session.fired) return;
                    session.fired = true;
                    cell.dispatchEvent(new MouseEvent("contextmenu", {
                        bubbles: true, cancelable: true,
                        clientX: session.x0, clientY: session.y0,
                    }));
                }, LONG_PRESS_MS);
            }
        }, { passive: true });

        dock.addEventListener("touchmove", (e) => {
            if (!session || e.touches.length !== 1) return;
            const t = e.touches[0];
            if (!session.fired &&
                Math.hypot(t.clientX - session.x0, t.clientY - session.y0) > MOVE_THRESHOLD) {
                clearTimeout(session.timer);
                session.fired = true; // 已成拖拽手势，不再触发热区长按
            }
            synMouseMove(t.clientX, t.clientY);
        }, { passive: true });

        const endSession = () => {
            if (!session) return;
            clearTimeout(session.timer);
            session = null;
            // 远处喂一次 mousemove：overDock 判定失效 → 图标回缩、tip 隐藏
            synMouseMove(-9999, -9999);
        };
        dock.addEventListener("touchend", endSession, { passive: true });
        dock.addEventListener("touchcancel", endSession, { passive: true });
    }
}
