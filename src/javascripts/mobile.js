/**
 * mobile.js — 移动端核心特调（检测 + 触摸兼容层 + 窗口自动最大化 + 桌面图标长按菜单）。
 *
 * 仅在移动设备上启用，桌面端零影响。职责：
 * 1. viewport 禁缩放 + 全局触摸 CSS（禁双击缩放 / 禁长按系统呼出 / 去点按高亮）；
 * 2. 窗口创建即最大化（MutationObserver 监听 body > .window，走 window-manager 的
 *    setZoom 正规通道，尊重 maximizable:false 的窗口能力位），resize 时由
 *    wm.relayoutOnResize 保持铺满；
 * 3. 桌面图标触屏长按松手 = 右键菜单（合成 contextmenu 事件，复用 desktop.js
 *    已有的菜单装配，双击打开的习惯保持不变）。
 */

import { isMobileDevice } from "./mobile-landscape.js";

if (isMobileDevice()) {
    window.__mobileTouch = true; // 供 dock.js / launchpad 关闭鼠标时代的长按特判

    /* ── 1. viewport 与全局触摸 CSS ── */
    const vp = document.querySelector('meta[name="viewport"]');
    if (vp) {
        vp.setAttribute("content",
            "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover");
    }
    const style = document.createElement("style");
    style.id = "mobile-touch-compat";
    style.textContent = `
        html, body {
            touch-action: manipulation;            /* 禁双击缩放，保留平移/捏合给需要的组件 */
            -webkit-touch-callout: none;           /* iOS 禁长按系统菜单 */
        }
        * { -webkit-tap-highlight-color: transparent; }
        input, textarea { touch-action: auto; }    /* 输入框不受影响 */
        body > .window { touch-action: none; }     /* 窗口内手势交给窗口自身拖拽逻辑 */
    `;
    document.head.appendChild(style);
    // iOS Safari 专用的捏合缩放手势
    document.addEventListener("gesturestart", (e) => e.preventDefault());

    /* ── 2. 窗口自动最大化 ── */
    const maximize = (el) => {
        // 等 window-manager 完成几何初始化后再放大；双 rAF 与 window.js 的 bindLater 同节奏
        requestAnimationFrame(() => requestAnimationFrame(async () => {
            if (!el.isConnected || !document.body.contains(el)) return;
            try {
                const wm = await import("./window-manager.js");
                wm.setZoom(el, { on: true, animate: false });
            } catch (err) {
                console.warn("[mobile] 窗口最大化失败:", err);
            }
        }));
    };
    const winObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType !== 1) continue;
                if (node.matches && node.matches("body > .window")) maximize(node);
                else if (node.querySelectorAll) {
                    node.querySelectorAll("body > .window").forEach(maximize);
                }
            }
        }
    });
    winObserver.observe(document.body, { childList: true });

    /* ── 3. 桌面图标：长按松手 = 右键菜单（双击打开保持原样） ── */
    const LONG_PRESS_MS = 500;
    const MOVE_THRESHOLD = 10;
    let lp = null; // { timer, x0, y0, itemEl, fired }
    document.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) { lp = null; return; }
        const itemEl = e.target.closest && e.target.closest("#desktop .item");
        if (!itemEl) { lp = null; return; }
        const t = e.touches[0];
        lp = { itemEl, x0: t.clientX, y0: t.clientY, fired: false,
            timer: setTimeout(() => {
                if (!lp) return;
                lp.fired = true;
                // 合成右键事件：desktop.js 的 document contextmenu 监听负责选中和装配菜单
                lp.itemEl.dispatchEvent(new MouseEvent("contextmenu", {
                    bubbles: true, cancelable: true,
                    clientX: lp.x0, clientY: lp.y0,
                }));
            }, LONG_PRESS_MS) };
    }, { passive: true });
    document.addEventListener("touchmove", (e) => {
        if (!lp || lp.fired) return;
        const t = e.touches[0];
        if (t && Math.hypot(t.clientX - lp.x0, t.clientY - lp.y0) > MOVE_THRESHOLD) {
            clearTimeout(lp.timer);
            lp = null;
        }
    }, { passive: true });
    const endLp = () => { if (lp) { clearTimeout(lp.timer); lp = null; } };
    document.addEventListener("touchend", endLp, { passive: true });
    document.addEventListener("touchcancel", endLp, { passive: true });
}
