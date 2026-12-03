/**
 * ppt-layout.js — 把真实 PPTX 几何换算成「视图可直接摆位」的布局规格（P1 排版层）
 *
 * 为什么需要它：
 * 旧视图是语义 DOM——标题一个 input、正文一个 ul，靠 flex 上下排。真实幻灯片的
 * 标题/正文在页面上有确切的矩形位置，flex 排出来的东西和原件对不上，这就是用户
 * 说的「排版异常」。要让画面站得住，标题框/正文框必须按原件的真实矩形摆。
 *
 * 本模块只做换算，不碰 DOM：
 *   形状矩形(EMU) → 相对页面的百分比矩形（视图用 left/top/width/height 摆位）
 *   段落样式      → 字号(pt)/颜色/对齐/层级/项目符号
 *   几何缺失      → 按版式给默认矩形兜底（不认识的页也不会塌掉）
 *
 * 坐标一律相对整页（0..1），视图拿百分比直接映射到纸面尺寸，与缩放无关。
 */

/** 1 英寸 = 914400 EMU */
export const EMU_PER_INCH = 914400;
/** 1 pt = 12700 EMU */
export const EMU_PER_PT = 12700;

/** 缺几何时的兜底版式（16:9 常用比例，写成页面的比例值，与页幅无关） */
const FALLBACK_BOXES = {
    title: { x: 0.0375, y: 0.0532, w: 0.925, h: 0.1926 },
    subtitle: { x: 0.0375, y: 0.0532, w: 0.925, h: 0.1926 },
    body: { x: 0.0375, y: 0.244, w: 0.925, h: 0.6815 },
    textBox: { x: 0.0375, y: 0.244, w: 0.925, h: 0.6815 },
};

/** 缺字号时的兜底（与 vendor getDefaultFontSize 同口径，单位 pt） */
const FALLBACK_FONT_PT = { title: 44, subtitle: 28, body: 28, textBox: 18 };

/** 形状类型 → 视图角色 */
function roleOf(type) {
    if (type === "title") return "title";
    if (type === "subtitle") return "subtitle";
    if (type === "body") return "body";
    return "textBox";
}

/**
 * 把一页的几何换算成布局规格。
 *
 * @param {Array} shapes ppt-geometry.js 的 extractTextGeometry().shapes
 * @param {{cx:number,cy:number}} size 页面尺寸（EMU）
 * @returns {{size:{cx:number,cy:number}, boxes:Array}} boxes 每项：
 *   {role,name,type,rect:{x,y,w,h}（占页面 0..1 的比例）,fontSizePt,color,align,lines:[…]}
 *   lines 每项 {text,level,bullet,fontSizePt,color,bold,italic}
 */
export function buildSlideLayout(shapes, size) {
    const cx = (size && size.cx) || 12192000;
    const cy = (size && size.cy) || 6858000;
    const list = Array.isArray(shapes) ? shapes : [];
    const boxes = [];

    for (const sp of list) {
        const role = roleOf(sp.type);
        let rect;
        if (sp.x !== null && sp.y !== null && sp.w !== null && sp.h !== null
            && sp.w > 0 && sp.h > 0) {
            rect = {
                x: sp.x / cx,
                y: sp.y / cy,
                w: sp.w / cx,
                h: sp.h / cy,
            };
        } else {
            const fb = FALLBACK_BOXES[role] || FALLBACK_BOXES.textBox;
            rect = { x: fb.x, y: fb.y, w: fb.w, h: fb.h };
        }

        const paras = Array.isArray(sp.paragraphs) ? sp.paragraphs : [];
        // 形状级字号：取第一个有明确字号的段落，否则用版式默认
        let fontSizePt = null;
        for (const p of paras) {
            if (p.fontSize) { fontSizePt = p.fontSize; break; }
        }
        if (fontSizePt === null) fontSizePt = FALLBACK_FONT_PT[role] || 18;

        // 形状级颜色：取第一个有明确颜色的段落
        let color = null;
        for (const p of paras) {
            if (p.color) { color = p.color; break; }
        }

        const align = (paras.find((p) => p.align) || {}).align || null;

        const lines = paras.map((p) => ({
            text: p.text || "",
            level: p.level || 0,
            bullet: !!p.bullet,
            fontSizePt: p.fontSize || fontSizePt,
            color: p.color || color,
            bold: !!p.bold,
            italic: !!p.italic,
        }));

        boxes.push({
            role,
            name: sp.name || "",
            type: sp.type,
            // 形状 id：canvas 层要按它把「交给 DOM 的文字」从画布上跳过
            shapeId: sp.id != null ? String(sp.id) : null,
            rect,
            fontSizePt,
            color,
            align,
            lines,
        });
    }

    return { size: { cx, cy }, boxes };
}

/**
 * 从布局规格里挑出标题框/正文框，供视图摆位。
 * 多个正文框时，第一个作主正文，其余作附加框（视图可按需只画主正文）。
 */
export function pickPrimaryBoxes(layout) {
    const boxes = (layout && layout.boxes) || [];
    let title = boxes.find((b) => b.role === "title") || null;
    if (!title) {
        // 没有标题占位：退而用第一个文本框当标题
        title = boxes.find((b) => b.role === "textBox" && b.lines.some((l) => l.text.trim())) || null;
    }
    const bodies = boxes.filter((b) => b !== title && (b.role === "body" || b.role === "subtitle" || b.role === "textBox"));
    return { title, bodies };
}

/**
 * 字号换算：pt → 相对页宽的百分比字号。
 * 纸面宽 = 100%，所以 1pt 相当于 (1/72) 英寸；页面宽多少英寸由尺寸决定。
 * 视图用 font-size: X% 相对纸面宽即可跟纸面一起缩放。
 * @param {number} pt 字号（pt）
 * @param {{cx:number,cy:number}} size 页面尺寸（EMU）
 * @returns {number} 百分比（0..100）
 */
export function fontSizePercent(pt, size) {
    const cx = (size && size.cx) || 12192000;
    const inches = cx / EMU_PER_INCH;
    const inchesPerPt = 1 / 72;
    const percent = (pt * inchesPerPt / inches) * 100;
    // 上下夹一下：小于 1% 或大于 40% 的字号基本是异常数据
    return Math.max(1, Math.min(40, Number(percent.toFixed(4))));
}

/**
 * 判断一页是否「有把握直接摆位」——所有框都拿到了真实几何。
 * 有几何才用真实排版；没有就回退旧语义排版，避免半真半假的混合画面。
 * @param {{boxes:Array}} layout
 * @returns {boolean}
 */
export function hasFullGeometry(layout) {
    const boxes = (layout && layout.boxes) || [];
    if (!boxes.length) return false;
    return boxes.every((b) => b.rect && b.rect.w > 0 && b.rect.h > 0);
}

/**
 * 把一个框换算成可直接写进 style 的定位值。
 * 矩形用百分比（相对纸面），字号用 cqw（容器查询单位，1cqw = 纸面宽的 1%），
 * 这样纸面一缩放，文字与框一起等比变化，不会出现「框变了字没变」的错位。
 *
 * @param {object} box layout.boxes 里的一项
 * @param {{cx:number,cy:number}} size 页面尺寸（EMU）
 * @returns {{left:string,top:string,width:string,height:string,fontSize:string,color:string|null}}
 */
export function boxStyle(box, size) {
    const r = (box && box.rect) || { x: 0, y: 0, w: 0, h: 0 };
    return {
        left: (r.x * 100).toFixed(4) + "%",
        top: (r.y * 100).toFixed(4) + "%",
        width: (r.w * 100).toFixed(4) + "%",
        height: (r.h * 100).toFixed(4) + "%",
        fontSize: fontSizePercent(box && box.fontSizePt, size).toFixed(4) + "cqw",
        color: (box && box.color) || null,
    };
}

/**
 * 生成一页的「保真摆位方案」：标题框与正文框各自的位置与字号。
 *
 * 只有在所有框都拿到了真实几何时才给方案——否则返回 null，调用方继续用旧的
 * flex 语义排版，绝不做「一半真实一半猜」的混合画面。
 *
 * @param {{boxes:Array,size:object}} layout buildSlideLayout 的结果
 * @returns {{title:object|null,body:object|null,styles:object}|null}
 */
export function fidelityPlan(layout) {
    if (!layout || !hasFullGeometry(layout)) return null;
    const { title, bodies } = pickPrimaryBoxes(layout);
    const size = layout.size;
    const boxes = (layout && layout.boxes) || [];
    return {
        title: title ? boxStyle(title, size) : null,
        body: bodies.length ? boxStyle(bodies[0], size) : null,
        // 交给 DOM 接管的形状 id：canvas 层据此把这些形状跳过，字由 DOM 按几何贴回
        overlayIds: boxes.map((b) => b.shapeId).filter(Boolean),
    };
}
