/**
 * ppt-engine.js — PPTX 原生引擎适配层（P0 地基）
 *
 * 背景 / 为什么要这一层：
 * 旧的 codecs/pptx.js 走的是「语义压缩」路线：parsePptx 把每页压成
 * {title, bullets, images, ...}，buildPptx 再据此重新生成整个 OOXML 包（含全新的
 * master/layout/theme）。于是 SmartArt / 动画 / 图表 / 表格 / 母版 / 主题 / 自定义版式
 * 等一切未被建模的部件在「打开→保存」之间被静默丢弃，并伴随排版错乱。
 *
 * 这一层改用引入的 pptx-browser（MIT，零依赖，见 vendor/pptx-browser/LICENSE）：
 *   - 打开：PptxRenderer.load() 解析原始包；extractSlide() 抽出语义文本喂给现有视图模型。
 *   - 保存：PptxWriter.fromRenderer() 在「原始 files 表的深拷贝」上做定点编辑，
 *           save() 把同一张表重新打包 —— 所有未触碰的部件（母版/主题/SmartArt/动画/
 *           图表/媒体）原样保留，从根上消除数据丢失。
 *
 * 关键设计：只有「文本真的变了」的形状才被 setShapeText 重写；没编辑过的形状 XML
 * 一个字节都不动，保证最大保真（对应「忠实还原优先」的取舍）。
 *
 * 一个 office 实例对应一个 engine 会话，挂在 inst._pptEngine 上，随 open/new/template
 * 流转。P0 只负责解析/保包保存与文本/备注/结构编辑；canvas 保真渲染（P1）与动画
 * 播放（P2）在后续阶段通过本模块暴露的 renderSlide/getAnimations 钩子接入。
 */

const EMU_PER_INCH = 914400;

/** 视图侧一页的最小形态（与 view-ppt.js normalizeSlide 的默认输出同口径） */
function emptyViewSlide() {
    return {
        title: "",
        bullets: [],
        bulletsRight: [],
        layout: "titleContent",
        background: null,
        color: null,
        titleColor: null,
        size: null,
        images: [],
        notes: "",
        transition: "none",
        plan: null,
    };
}

/** 把渲染器给的切换类型收敛到视图认识的四种 */
function mapTransition(tr) {
    if (!tr) return "none";
    const type = String(tr.type || "").toLowerCase();
    if (type.includes("fade")) return "fade";
    if (type.includes("push")) return "push";
    if (type.includes("wipe")) return "wipe";
    return "none";
}

/** 由 EMU 宽高比判断视图页幅（视图只认 16:9 / 4:3） */
function pageAspect(size) {
    const cx = size && size.cx;
    const cy = size && size.cy;
    if (!(cx > 0) || !(cy > 0)) return "16:9";
    const ratio = cx / cy;
    return Math.abs(ratio - 4 / 3) < Math.abs(ratio - 16 / 9) ? "4:3" : "16:9";
}

export function createPptEngine() {
    /** @type {object|null} 已加载的 PptxRenderer；为 null 表示当前是新建/模板文档 */
    let renderer = null;
    /** @type {Array} parse 时记录的每页形状元数据，供保存时定点编辑 */
    let slidesMeta = [];
    let page = { size: "16:9" };
    let native = false;
    /** @type {Array} 内嵌字体加载结果（{typeface,status,...}），供视图提示「字体缺失」 */
    let embeddedFonts = [];

    function reset() {
        if (renderer && typeof renderer.destroy === "function") {
            try { renderer.destroy(); } catch (_) { /* 释放 blob URL 失败不影响重置 */ }
        }
        renderer = null;
        slidesMeta = [];
        page = { size: "16:9" };
        native = false;
        embeddedFonts = [];
    }

    /** 新建/模板用的空白文档模型 */
    function blank() {
        return { page: { size: "16:9" }, slides: [emptyViewSlide()] };
    }

    /**
     * 解析 PPTX 字节 → 视图模型。
     * 同时把 renderer 与形状元数据留在会话里，供后续 build 做保包编辑。
     * @param {Uint8Array|ArrayBuffer} bytes
     * @returns {Promise<{page:{size:string},slides:Array}>}
     */
    async function parse(bytes) {
        // 同一窗口再开一份 PPTX：先释放上一份渲染器持有的 blob URL，避免泄漏
        if (renderer && typeof renderer.destroy === "function") {
            try { renderer.destroy(); } catch (_) { /* 忽略 */ }
        }
        const { default: PptxRenderer, extractSlide } = await import("./vendor/pptx-browser/src/index.js");
        const { getRels } = await import("./vendor/pptx-browser/src/render.js");
        const { extractTextGeometry } = await import("./ppt-geometry.js");
        const { buildSlideLayout, fidelityPlan } = await import("./ppt-layout.js");
        const r = new PptxRenderer();
        await r.load(bytes);
        renderer = r;
        native = true;
        page = { size: pageAspect(r.slideSize) };
        slidesMeta = [];

        // 内嵌字体：PPTX 可以把字体塞进 ppt/fonts/*.fntdata（WPS/PowerPoint 都会）。
        // 不加载的话，书法体/手写体全部退化成系统字体，画面与原件差得最明显。
        // 失败不阻塞打开 —— 字体只是锦上添花。
        embeddedFonts = [];
        try {
            embeddedFonts = (await r.loadEmbeddedFonts()) || [];
        } catch (err) {
            console.warn("[ppt] 内嵌字体加载失败：", err);
        }

        // P0 图片桥：视图（view-ppt.js）目前仍是 DOM 渲染，只认 {src,width,height,x,y} 的图片，
        // 而原生渲染器的图片要到 P1 canvas 保真渲染才直接画出。为避免「打开后图片消失」的回归，
        // 先用旧 codec 的只读解析把图片抽出来喂给视图 —— 注意只用它的 parse，绝不用它 lossy 的 build。
        let legacyImages = [];
        try {
            const { parsePptx } = await import("./codecs/pptx.js");
            const legacy = await parsePptx(bytes);
            legacyImages = (legacy && legacy.slides) || [];
        } catch (_) { /* 解析图片失败不影响文本/包保真，视图退化为无图 */ }

        const slides = [];
        const count = r.slideCount || 0;
        for (let i = 0; i < count; i++) {
            const content = await extractSlide(i, r);

            // 真实几何 → 版面摆位方案（拿不到就为 null，视图继续用 flex 语义排版）
            let plan = null;
            try {
                const geo = await extractTextGeometry(r, i, getRels);
                plan = fidelityPlan(buildSlideLayout(geo.shapes, geo.size));
            } catch (err) {
                console.warn("[ppt-engine] 几何抽取失败，回退语义排版：", i, err);
            }

            const titleShape = content.textShapes.find((s) => s.type === "title") || null;
            // 正文形状：非标题的全部文本形状（副标题/正文/文本框），按出现顺序
            const bodyShapes = content.textShapes.filter((s) => s.type !== "title");

            const bullets = [];
            const bulletOrigin = [];
            bodyShapes.forEach((shape, shapeIdx) => {
                for (const para of shape.paragraphs || []) {
                    if (!para || !para.text) continue;
                    bullets.push(para.text);
                    bulletOrigin.push({ shapeIdx, paraIdx: bullets.length - 1 });
                }
            });

            const transition = mapTransition(r.getTransition(i));

            slides.push({
                title: titleShape ? titleShape.text : "",
                bullets,
                bulletsRight: [],
                layout: "titleContent",
                background: null,
                color: null,
                titleColor: null,
                size: null,
                // 图片由旧 codec 只读抽取出（仅用于视图显示），保存仍走保包路径
                images: (legacyImages[i] && legacyImages[i].images) || [],
                notes: content.notes || "",
                transition,
                // 保真摆位方案（title/body 的定位与字号）；null = 用旧的语义排版
                plan,
            });

            slidesMeta.push({
                titleShape: titleShape ? { name: titleShape.name, origText: titleShape.text } : null,
                bodyShapes: bodyShapes.map((shape) => ({
                    name: shape.name,
                    origText: shape.text,
                    paras: (shape.paragraphs || []).map((p) => p.text),
                })),
                bulletOrigin,
                origNotes: content.notes || "",
            });
        }

        return { page: { size: page.size }, slides: slides.length ? slides : [emptyViewSlide()] };
    }

    /**
     * 视图模型 → PPTX 字节（保包保存）。
     * 有 renderer（打开过的文件）走定点编辑 + 原包保存；否则（新建/模板）回退旧 codec。
     * @param {{page?:{size:string},slides:Array}} model
     * @returns {Promise<Uint8Array>}
     */
    async function build(model) {
        const slides = (model && model.slides) || model || [];
        if (!renderer) {
            const { buildPptx } = await import("./codecs/pptx.js");
            return buildPptx(slides, (model && model.page) || page);
        }

        const { PptxWriter } = await import("./vendor/pptx-browser/src/index.js");
        const writer = PptxWriter.fromRenderer(renderer);

        const curCount = slides.length;
        const baseCount = slidesMeta.length;
        const common = Math.min(curCount, baseCount);

        // ① 先在「原索引仍有效」时做完公共前缀的定点编辑
        for (let i = 0; i < common; i++) {
            const meta = slidesMeta[i];
            const slide = slides[i] || {};

            // 标题：只在文本变化时重写
            const newTitle = String(slide.title || "");
            if (meta.titleShape && newTitle !== meta.titleShape.origText) {
                try { writer.setShapeText(i, meta.titleShape.name, newTitle); }
                catch (err) { console.warn("[ppt-engine] 写标题失败：", meta.titleShape.name, err); }
            }

            // 正文：按 parse 时的形状归属重建每个形状的文本；每个形状只写一次，
            // 视图里多出来的要点先并进最后一个正文形状，避免二次写入覆盖掉对原有要点的编辑。
            const rebuilt = meta.bodyShapes.map(() => []);
            meta.bulletOrigin.forEach((origin, bulletIdx) => {
                const value = slide.bullets && slide.bullets[bulletIdx] != null
                    ? String(slide.bullets[bulletIdx]) : null;
                if (value != null && rebuilt[origin.shapeIdx]) rebuilt[origin.shapeIdx].push(value);
            });
            const extra = (slide.bullets || []).slice(meta.bulletOrigin.length).map(String);
            if (extra.length) {
                if (meta.bodyShapes.length) rebuilt[meta.bodyShapes.length - 1].push(...extra);
                else writer.addTextBox(i, extra.join("\n"), {});
            }
            meta.bodyShapes.forEach((shape, shapeIdx) => {
                const lines = rebuilt[shapeIdx];
                if (!lines) return;
                const newText = lines.join("\n");
                if (newText !== shape.origText) {
                    try { writer.setShapeText(i, shape.name, newText); }
                    catch (err) { console.warn("[ppt-engine] 写正文失败：", shape.name, err); }
                }
            });

            // 备注
            const newNotes = String(slide.notes || "");
            if (newNotes !== meta.origNotes) {
                try { writer.setSlideNotes(i, newNotes); }
                catch (err) { console.warn("[ppt-engine] 写备注失败：", i, err); }
            }

            // 背景色（仅视图改过、合法 #RRGGBB 才写）
            if (slide.background && /^#[0-9a-fA-F]{6}$/.test(slide.background)) {
                try { writer.setSlideBackground(i, slide.background.slice(1).toUpperCase()); }
                catch (err) { console.warn("[ppt-engine] 写背景失败：", i, err); }
            }
        }

        // ② 结构变化：末尾增删页（P0 不做重排；重排在 P1 结合页 ID 处理）
        if (curCount > baseCount) {
            // 复制页会连同源页文本一起复制；用模板页记录下来的形状名把标题/正文清空重写，
            // 免得新页残留上一页的字（可见的排版异常）。复制不到形状名才退化成新建文本框。
            const tplMeta = baseCount - 1 >= 0 ? slidesMeta[baseCount - 1] : null;
            for (let k = baseCount; k < curCount; k++) {
                try { writer.duplicateSlide(baseCount - 1 >= 0 ? baseCount - 1 : 0); }
                catch (err) { console.warn("[ppt-engine] 复制页失败：", err); }
            }
            for (let i = baseCount; i < curCount; i++) {
                const slide = slides[i] || {};
                let wroteTitle = false;
                let wroteBody = false;
                if (tplMeta && tplMeta.titleShape) {
                    try { writer.setShapeText(i, tplMeta.titleShape.name, String(slide.title || "")); wroteTitle = true; }
                    catch (_) { /* 形状名不匹配，走文本框回退 */ }
                }
                if (tplMeta && tplMeta.bodyShapes.length && slide.bullets && slide.bullets.length) {
                    try { writer.setShapeText(i, tplMeta.bodyShapes[0].name, slide.bullets.join("\n")); wroteBody = true; }
                    catch (_) { /* 回退 */ }
                }
                if (!wroteTitle && slide.title) writer.addTextBox(i, String(slide.title), { fontSize: 4400 });
                if (!wroteBody && slide.bullets && slide.bullets.length) {
                    writer.addTextBox(i, slide.bullets.join("\n"), { y: 1.5 * EMU_PER_INCH });
                }
                if (slide.notes) {
                    try { writer.setSlideNotes(i, String(slide.notes)); } catch (_) { /* 忽略 */ }
                }
            }
        } else if (curCount < baseCount) {
            for (let k = baseCount - 1; k >= curCount; k--) {
                try { writer.removeSlide(k); }
                catch (err) { console.warn("[ppt-engine] 删除页失败：", err); }
            }
        }

        return await writer.save();
    }

    /** P1 钩子：把某页保真渲染到 canvas */
    async function renderSlide(index, canvas, width) {
        if (!renderer) throw new Error("尚未加载 PPTX");
        return renderer.renderSlide(index, canvas, width);
    }

    /** P2 钩子：动画/切换数据 */
    function getAnimations(index) {
        return renderer ? renderer.getAnimations(index) : [];
    }
    function getTransition(index) {
        return renderer ? renderer.getTransition(index) : null;
    }

    return {
        blank,
        parse,
        build,
        reset,
        renderSlide,
        getAnimations,
        getTransition,
        get native() { return native; },
        get embeddedFonts() { return embeddedFonts; },
        get renderer() { return renderer; },
        get slideCount() { return renderer ? renderer.slideCount : 0; },
        dispose: reset,
    };
}
