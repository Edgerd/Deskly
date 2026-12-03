/**
 * 图标画面归一化：把不同来源的图标统一成「可见画面占比一致」。
 *
 * 问题背景：程序坞与启动台的图标来自不同来源 —— 有的 PNG 四周留一圈透明边
 * （实心内容只占画布 80%~87%），有的铺满整张画布（100%），烘焙阴影还会把
 * alpha 包围盒撑大。直接铺进方框，肉眼看到的图形就会一大一小。
 *
 * 做法：量出每张图「实心内容」的包围盒（alpha 阈值过滤掉淡阴影），再统一缩放到
 * 目标占比。这里不做横纵各向缩放，只按最长边等比缩放，图形形状保持不变。
 *
 * 与启动台（mods/launchpad/script.js）用的是同一套算法，只是目标占比不同：
 * 启动台的排版盒里图形占 70/84，程序坞的图标盒就是图形本身，目标占比取 0.87
 * （与 assets/icons/*.webp 这批 macOS 图标资源的留白比例一致）。
 */

/**
 * 程序坞：可见画面占图标盒的比例。
 * 取 0.82 —— 与 assets/icons/*.webp 这批 macOS 图标资源实测的实心内容占比一致
 * （Finder / Launchpad / Photos 等量 alpha 包围盒均为 0.818~0.820）。
 */
export const DOCK_ARTWORK_RATIO = 0.82;

/** alpha 阈值：低于此值视为透明或极淡的烘焙阴影，不计入实心内容。 */
const ARTWORK_ALPHA_THRESHOLD = 64;

/** 缩放上下限：太小会看不清，太大会顶满格子。 */
const SCALE_MIN = 0.6;
const SCALE_MAX = 1.6;

/** src -> Promise<number>，同一张图只量一次。 */
const artworkScaleCache = new Map();

/**
 * 量出某张图标需要的缩放系数。
 * @param {string} src 图标路径（站点根相对或绝对地址）
 * @param {number} [ratio] 目标可见占比，默认 DOCK_ARTWORK_RATIO
 * @returns {Promise<number>} 缩放系数；量不到像素时退回 1（保持原样，不做任何猜测性缩小）
 */
export function artworkScale(src, ratio = DOCK_ARTWORK_RATIO) {
    if (!src) return Promise.resolve(1);
    const key = `${ratio}|${src}`;
    if (artworkScaleCache.has(key)) return artworkScaleCache.get(key);
    const task = new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => {
            try {
                // 缩到 128 以内再逐像素扫 alpha：精度足够，又不必对 512² 全图跑循环
                const k = Math.min(1, 128 / Math.max(probe.naturalWidth, probe.naturalHeight));
                const w = Math.max(1, Math.round(probe.naturalWidth * k));
                const h = Math.max(1, Math.round(probe.naturalHeight * k));
                const canvas = document.createElement("canvas");
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext("2d", { willReadFrequently: true });
                ctx.drawImage(probe, 0, 0, w, h);
                const data = ctx.getImageData(0, 0, w, h).data;
                let minX = w, minY = h, maxX = -1, maxY = -1;
                for (let y = 0; y < h; y += 1) {
                    for (let x = 0; x < w; x += 1) {
                        if (data[(y * w + x) * 4 + 3] > ARTWORK_ALPHA_THRESHOLD) {
                            if (x < minX) minX = x;
                            if (x > maxX) maxX = x;
                            if (y < minY) minY = y;
                            if (y > maxY) maxY = y;
                        }
                    }
                }
                if (maxX < 0) {
                    resolve(1);
                    return;
                }
                const content = Math.max(maxX - minX + 1, maxY - minY + 1) / Math.max(w, h);
                if (!content || content <= 0) {
                    resolve(1);
                    return;
                }
                resolve(Math.min(SCALE_MAX, Math.max(SCALE_MIN, ratio / content)));
            } catch (e) {
                // 跨域图标读不到像素：退回 1，至少不擅自缩小别人的图标
                resolve(1);
            }
        };
        probe.onerror = () => resolve(1);
        probe.src = src;
    });
    artworkScaleCache.set(key, task);
    return task;
}

/** 清空缓存（图标来源变更后用）。 */
export function resetArtworkScaleCache() {
    artworkScaleCache.clear();
}
