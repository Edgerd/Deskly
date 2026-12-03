/**
 * ppt-canvas.js — 保真画面层（P1）：把一页的「非文本内容」画到 canvas 上
 *
 * 为什么要分两层：
 *   画布层负责那些 DOM 画不出来的东西——背景图、渐变、SmartArt、图表、表格、
 *   连接线、组合形状、图片裁剪旋转。它们只能由 OOXML 渲染器画。
 *   DOM 层负责文字——标题与正文要能点、能改、能撤销，所以不能画死在 canvas 上。
 *
 * 于是做法是：canvas 上画整页，但**跳过**由 DOM 接管的那几个文本形状，
 * DOM 再用真实几何把标题/正文贴回原位。两者合起来就是「看起来和原件一样，
 * 而且字还能改」。
 *
 * 只依赖 vendored pptx-browser（MIT），不引入新依赖。
 */

/** 纸面默认渲染宽度（像素）：够清晰又不至于慢 */
export const DEFAULT_RENDER_WIDTH = 1280;

/**
 * 判断一个 p:sp 是否是「文字由 DOM 接管」的形状。
 * 判据：有 txBody 且带文本占位符（title/ctrTitle/subTitle/body）。
 * @param {Element} spEl 形状元素
 * @returns {boolean}
 */
export function isPlaceholderShape(spEl) {
    if (!spEl) return false;
    const nv = spEl.getElementsByTagName("*");
    for (let i = 0; i < nv.length; i++) {
        const el = nv[i];
        if (el.localName !== "ph") continue;
        const t = el.getAttribute("type") || "";
        if (t === "title" || t === "ctrTitle" || t === "subTitle" || t === "body") return true;
    }
    return false;
}

/**
 * 取一组形状的 id（cNvPr@id），用来跟渲染时的跳过集合比对。
 * @param {Array} shapes ppt-geometry.js 的 shapes
 * @returns {Set<string>}
 */
export function overlayShapeIds(shapes) {
    const ids = new Set();
    for (const sp of shapes || []) {
        if (sp && sp.id != null) ids.add(String(sp.id));
    }
    return ids;
}

/**
 * 把一页里**单个形状**渲染到自己的画布上（动画逐形状合成用）。
 *
 * 动画要「某个形状淡入」而不是整页一起动，就必须能只画这一个形状；
 * 之后由 ppt-anim.js 按时间轴把各形状用变换合成回主画布。
 *
 * @param {object} renderer pptx-browser 的 PptxRenderer 实例
 * @param {number} slideIndex 页序号
 * @param {string} shapeId 形状 id（cNvPr@id）
 * @param {HTMLCanvasElement} canvas 目标画布
 * @param {number} [width] 渲染宽度
 * @returns {Promise<{width:number,height:number,found:boolean}>}
 */
export async function renderShapeCanvas(renderer, slideIndex, shapeId, canvas, width = DEFAULT_RENDER_WIDTH) {
    if (!renderer) throw new Error("尚未加载 PPTX");
    if (!canvas || typeof canvas.getContext !== "function") throw new Error("缺少 canvas");

    const { parseXml, g1 } = await import("./vendor/pptx-browser/src/utils.js");
    const {
        getRels, loadImages, renderShape, renderPicture,
        renderGroupShape, renderGraphicFrame, renderConnector, buildPlaceholderMap,
    } = await import("./vendor/pptx-browser/src/render.js");

    const files = renderer._files || {};
    const slidePath = renderer.slidePaths && renderer.slidePaths[slideIndex];
    if (!slidePath) throw new RangeError(`页序号越界：${slideIndex}`);

    const readText = (path) => {
        const data = files[path];
        if (!data) return null;
        try { return new TextDecoder().decode(data); } catch (_) { return null; }
    };
    const slideXml = readText(slidePath);
    if (!slideXml) throw new Error(`读不到页面部件：${slidePath}`);
    const slideDoc = parseXml(slideXml);
    const slideRels = await getRels(files, slidePath);
    const slideImages = await loadImages(files, slideRels);

    let layoutDoc = null, layoutRels = {}, layoutImages = {};
    const layoutRel = Object.values(slideRels).find((r) => (r.type || "").includes("slideLayout"));
    if (layoutRel) {
        const layoutXml = readText(layoutRel.fullPath);
        if (layoutXml) {
            layoutDoc = parseXml(layoutXml);
            layoutRels = await getRels(files, layoutRel.fullPath);
            layoutImages = await loadImages(files, layoutRels);
        }
    }
    const allImages = { ...(renderer.masterImages || {}), ...layoutImages, ...slideImages };
    const placeholderMap = buildPlaceholderMap([layoutDoc, renderer.masterDoc]);

    const size = renderer.slideSize || { cx: 9144000, cy: 5143500 };
    const scale = width / size.cx;
    canvas.width = width;
    canvas.height = Math.round(size.cy * scale);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 找到目标形状
    const cSld = g1(slideDoc, "cSld");
    const spTree = cSld ? g1(cSld, "spTree") : null;
    let target = null;
    if (spTree) {
        for (const child of spTree.children || []) {
            const nvList = child.getElementsByTagName("*");
            for (let i = 0; i < nvList.length; i++) {
                if (nvList[i].localName !== "cNvPr") continue;
                if (nvList[i].getAttribute("id") === String(shapeId)) { target = child; break; }
            }
            if (target) break;
        }
    }
    if (!target) return { width: canvas.width, height: canvas.height, found: false };

    const ln = target.localName;
    if (ln === "sp") {
        await renderShape(ctx, target, slideRels, allImages, renderer.themeColors || {}, renderer.themeData, scale, null, placeholderMap);
    } else if (ln === "pic") {
        await renderPicture(ctx, target, slideRels, allImages, renderer.themeColors || {}, scale);
    } else if (ln === "grpSp") {
        await renderGroupShape(ctx, target, slideRels, allImages, renderer.themeColors || {}, renderer.themeData, scale);
    } else if (ln === "graphicFrame") {
        await renderGraphicFrame(ctx, target, renderer.themeColors || {}, renderer.themeData, scale, files, slideRels);
    } else if (ln === "cxnSp") {
        await renderConnector(ctx, target, renderer.themeColors || {}, scale);
    }
    return { width: canvas.width, height: canvas.height, found: true };
}

/**
 * 把一页渲染到 canvas，跳过交给 DOM 的文本形状。
 *
 * @param {object} renderer pptx-browser 的 PptxRenderer 实例
 * @param {number} slideIndex 页序号（0 起）
 * @param {HTMLCanvasElement} canvas 目标画布
 * @param {number} [width] 渲染宽度（像素）
 * @param {object} [opts]
 * @param {Set<string>|string[]} [opts.skipShapeIds] 这些形状不画（DOM 接管其文字）
 * @param {boolean} [opts.skipAllText] 是否跳过所有带 txBody 的形状（默认只跳占位符）
 * @param {boolean} [opts.loadFonts] 是否联网加载替代字体（默认不联网，避免卡顿）
 * @returns {Promise<{width:number,height:number,scale:number,skipped:number}>}
 */
export async function renderSlideCanvas(renderer, slideIndex, canvas, width = DEFAULT_RENDER_WIDTH, opts = {}) {
    if (!renderer) throw new Error("尚未加载 PPTX");
    if (!canvas || typeof canvas.getContext !== "function") throw new Error("缺少 canvas");

    const skip = new Set();
    const skipIds = opts.skipShapeIds;
    if (skipIds) {
        if (skipIds instanceof Set) skipIds.forEach((v) => skip.add(String(v)));
        else skipIds.forEach((v) => skip.add(String(v)));
    }
    const skipAllText = !!opts.skipAllText;

    // 动态导入 vendored 模块（保持 office 插件的懒加载风格）
    const { parseXml, g1 } = await import("./vendor/pptx-browser/src/utils.js");
    const {
        getRels, loadImages, renderBackground, renderShape, renderPicture,
        renderGroupShape, renderGraphicFrame, renderConnector, buildPlaceholderMap,
    } = await import("./vendor/pptx-browser/src/render.js");

    const files = renderer._files || {};
    const slidePath = renderer.slidePaths && renderer.slidePaths[slideIndex];
    if (!slidePath) throw new RangeError(`页序号越界：${slideIndex}`);

    const readText = (path) => {
        const data = files[path];
        if (!data) return null;
        try { return new TextDecoder().decode(data); } catch (_) { return null; }
    };

    const slideXml = readText(slidePath);
    if (!slideXml) throw new Error(`读不到页面部件：${slidePath}`);
    const slideDoc = parseXml(slideXml);
    const slideRels = await getRels(files, slidePath);
    const slideImages = await loadImages(files, slideRels);

    // 版式与母版
    let layoutDoc = null, layoutRels = {}, layoutImages = {};
    const layoutRel = Object.values(slideRels).find((r) => (r.type || "").includes("slideLayout"));
    if (layoutRel) {
        const layoutXml = readText(layoutRel.fullPath);
        if (layoutXml) {
            layoutDoc = parseXml(layoutXml);
            layoutRels = await getRels(files, layoutRel.fullPath);
            layoutImages = await loadImages(files, layoutRels);
        }
    }
    const allImages = { ...(renderer.masterImages || {}), ...layoutImages, ...slideImages };
    const placeholderMap = buildPlaceholderMap([layoutDoc, renderer.masterDoc]);

    // 字体：默认不联网（扩展里不该为一次预览卡 5 秒）；要联网再打开开关
    if (opts.loadFonts) {
        try {
            const { collectUsedFonts } = await import("./vendor/pptx-browser/src/fonts.js");
            const { loadGoogleFontsFor } = await import("./vendor/pptx-browser/src/fonts.js");
            const used = collectUsedFonts([slideDoc, layoutDoc, renderer.masterDoc]);
            await loadGoogleFontsFor(used, renderer.themeData);
        } catch (err) {
            console.warn("[ppt-canvas] 字体加载失败，按系统字渲染：", err);
        }
    }

    // 画布尺寸
    const size = renderer.slideSize || { cx: 9144000, cy: 5143500 };
    const scale = width / size.cx;
    const height = Math.round(size.cy * scale);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, width, height);

    // 背景（含母版/版式的底图与填充）
    await renderBackground(
        ctx, slideDoc, renderer.masterDoc, layoutDoc,
        slideRels, renderer.masterRels || {},
        allImages, renderer.themeColors || {},
        scale, size.cx, size.cy,
    );

    // 母版与版式上的装饰形状（非占位符）
    const renderDecor = async (doc, rels, images) => {
        if (!doc) return;
        const cSld = g1(doc, "cSld");
        const spTree = cSld ? g1(cSld, "spTree") : null;
        if (!spTree) return;
        for (const child of spTree.children || []) {
            const ln = child.localName;
            try {
                if (ln === "sp") await renderShape(ctx, child, rels, images, renderer.themeColors || {}, renderer.themeData, scale, null, placeholderMap);
                else if (ln === "pic") await renderPicture(ctx, child, rels, images, renderer.themeColors || {}, scale);
                else if (ln === "grpSp") await renderGroupShape(ctx, child, rels, images, renderer.themeColors || {}, renderer.themeData, scale);
                else if (ln === "graphicFrame") await renderGraphicFrame(ctx, child, renderer.themeColors || {}, renderer.themeData, scale, files, rels);
                else if (ln === "cxnSp") await renderConnector(ctx, child, renderer.themeColors || {}, scale);
            } catch (err) {
                console.warn("[ppt-canvas] 装饰形状渲染失败：", ln, err);
            }
        }
    };
    await renderDecor(renderer.masterDoc, renderer.masterRels || {}, renderer.masterImages || {});
    await renderDecor(layoutDoc, layoutRels, layoutImages);

    // 页面内容：逐个子元素分发，跳过交给 DOM 的文本形状
    const cSld = g1(slideDoc, "cSld");
    const spTree = cSld ? g1(cSld, "spTree") : null;
    let skipped = 0;
    if (spTree) {
        for (const child of spTree.children || []) {
            const ln = child.localName;
            try {
                if (ln === "sp") {
                    // 交给 DOM 的形状：这里不画，DOM 会用真实几何把字贴回去
                    const nvSpPr = child.getElementsByTagName("*");
                    let shapeId = null;
                    for (let i = 0; i < nvSpPr.length; i++) {
                        if (nvSpPr[i].localName === "cNvPr") { shapeId = nvSpPr[i].getAttribute("id"); break; }
                    }
                    const inSkip = shapeId != null && skip.has(String(shapeId));
                    const hasText = !!child.getElementsByTagName("txBody").length;
                    if (inSkip || (skipAllText && hasText) || (skipAllText && isPlaceholderShape(child))) {
                        skipped++;
                        continue;
                    }
                    await renderShape(ctx, child, slideRels, allImages, renderer.themeColors || {}, renderer.themeData, scale, null, placeholderMap);
                } else if (ln === "pic") {
                    await renderPicture(ctx, child, slideRels, allImages, renderer.themeColors || {}, scale);
                } else if (ln === "grpSp") {
                    await renderGroupShape(ctx, child, slideRels, allImages, renderer.themeColors || {}, renderer.themeData, scale);
                } else if (ln === "graphicFrame") {
                    await renderGraphicFrame(ctx, child, renderer.themeColors || {}, renderer.themeData, scale, files, slideRels);
                } else if (ln === "cxnSp") {
                    await renderConnector(ctx, child, renderer.themeColors || {}, scale);
                }
            } catch (err) {
                console.warn("[ppt-canvas] 形状渲染失败：", ln, err);
            }
        }
    }

    return { width, height, scale, skipped };
}
