/**
 * launchpad/mobile-touch.js — 启动台触屏特调（只加不改，原 mods/launchpad 不动）。
 *
 * 与 Dock 同一套规则，另加启动台特有的翻页：
 * - 手指滑动 = 鼠标悬浮跟随：滑过哪个图标放大哪个（合成 hover-sim class，样式见下）；
 * - 点按图标：按下短暂放大，松手恢复默认大小并打开软件（单击激活交给原 pointerup→activate）；
 * - 长按 ≥500ms 不动 → 合成 contextmenu（script.js 的 openCtxMenu 接管）；
 *   移动超过 10px 视为拖拽排序，取消长按；
 * - 单指水平轻扫 → 整屏翻页（复用 goToPage / goToFolderPage 的滚动通道），
 *   文件夹内翻页同理（左右轻扫 turnFolderPage 语义由滚动容器统一承担）。
 *
 * 原生长按 600ms 进编辑模式仍保留（beginPress 不受影响），与 500ms 菜单共存：
 * 长按会先进菜单（500ms），如需编辑模式继续按住由原逻辑处理。
 */

import { isMobileDevice } from "../../src/javascripts/mobile-landscape.js";

if (isMobileDevice()) {
    const launchpad = document.querySelector(".launchpad");
    if (launchpad) {
        const LONG_PRESS_MS = 500;
        const MOVE_THRESHOLD = 10;
        const SWIPE_MIN = 60;          // 有效轻扫最小水平位移
        const SWIPE_MAX_RATIO = 0.5;   // 垂直位移不超过水平的一半才算横向轻扫

        // 注入 hover 模拟样式：与 style.css 的 .container:hover > img 同款放大
        const style = document.createElement("style");
        style.textContent = `
            .launchpad .container.hover-sim > img { transform: scale(1.07); }
        `;
        document.head.appendChild(style);

        let session = null;
        // { x0, y0, cell, timer, fired, swiped }

        const clearHover = () => {
            if (session && session.cell) session.cell.classList.remove("hover-sim");
        };
        const setHover = (cell) => {
            if (session && session.cell === cell) return;
            clearHover();
            if (session && cell) {
                session.cell = cell;
                cell.classList.add("hover-sim");
            }
        };

        launchpad.addEventListener("touchstart", (e) => {
            if (e.touches.length !== 1) { clearHover(); session = null; return; }
            const t = e.touches[0];
            clearHover();
            session = {
                x0: t.clientX, y0: t.clientY,
                cell: null, timer: 0, fired: false, swiped: false,
            };
            const cell = e.target.closest && e.target.closest(".container");
            if (cell) {
                session.cell = cell;
                cell.classList.add("hover-sim"); // 点按短暂放大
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

        launchpad.addEventListener("touchmove", (e) => {
            if (!session || e.touches.length !== 1) return;
            const t = e.touches[0];
            const dx = t.clientX - session.x0;
            const dy = t.clientY - session.y0;
            if (!session.fired && Math.hypot(dx, dy) > MOVE_THRESHOLD) {
                clearTimeout(session.timer);
                session.fired = true; // 已成滑动手势
            }
            if (!session.fired) return;
            // 滑动 = 悬浮跟随：手指滑到哪个图标就放大哪个
            const el = document.elementFromPoint(t.clientX, t.clientY);
            setHover(el && el.closest ? el.closest(".container") : null);
            // 横向轻扫翻页：位移达标且手势基本水平
            if (!session.swiped && Math.abs(dx) > SWIPE_MIN && Math.abs(dx) > Math.abs(dy) / SWIPE_MAX_RATIO) {
                session.swiped = true;
                const delta = dx < 0 ? 1 : -1; // 左滑下一页，右滑上一页
                // 复用原翻页节流窗口（wheel handler 用 320ms 节流；这里一次手势只翻一页）
                const gridScroll = launchpad.querySelector(".grid-scroll");
                if (gridScroll) {
                    const inFolder = !!e.target.closest(".folder-panel");
                    if (inFolder) {
                        // 文件夹内：轻扫也走 wheel 合成，folderPanel 的 wheel 监听接管
                        folderPanelDispatch(e, dx);
                    } else {
                        // 整屏翻页：onGridWheel 按 deltaY 判定方向，合成竖向 wheel
                        gridScroll.dispatchEvent(new WheelEvent("wheel", {
                            bubbles: true, cancelable: true,
                            deltaX: 0, deltaY: dx,
                            clientX: t.clientX, clientY: t.clientY,
                        }));
                    }
                }
            }
        }, { passive: true });

        const endSession = () => {
            if (!session) return;
            clearTimeout(session.timer);
            clearHover(); // 松手恢复默认大小
            session = null;
        };
        launchpad.addEventListener("touchend", endSession, { passive: true });
        launchpad.addEventListener("touchcancel", endSession, { passive: true });

        // 文件夹内轻扫：folderPanel 只挂了 wheel（vertical）翻页，合成竖向 wheel
        function folderPanelDispatch(touchEvent, dx) {
            const panel = touchEvent.target.closest(".folder-panel");
            if (!panel) return;
            panel.dispatchEvent(new WheelEvent("wheel", {
                bubbles: true, cancelable: true,
                deltaX: 0, deltaY: dx, // 文件夹翻页按 deltaY 判定
                clientX: session ? session.x0 : 0, clientY: session ? session.y0 : 0,
            }));
        }
    }
}
