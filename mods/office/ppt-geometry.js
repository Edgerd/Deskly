/**
 * ppt-geometry.js — PPTX 形状几何抽取（P1 保真渲染的底座）
 *
 * 为什么需要它：
 * 现有视图（view-ppt.js）是「语义 DOM」——标题一个 input、正文一个 ul，
 * 靠 flex 布局排版，所以和真实幻灯片的版式对不上（这就是"排版异常"的来源）。
 * 要让画面忠实还原，需要知道每个形状在页面上的真实位置（EMU 矩形）、
 * 字号、对齐、颜色；而要同时"能编辑"，又需要把这些形状按位置贴回 DOM。
 *
 * 这里只做一件事：从 renderer 已经解析好的原始包里，读出每页文本形状的
 * 几何与文字样式。规则：
 *   - 形状自带 a:xfrm → 直接用（最常见）；
 *   - 没有（占位符继承）→ 依次到 slideLayout、slideMaster 找同 type/idx 的占位符取其 xfrm；
 *   - 都找不到 → 返回 null，由调用方按默认版式兜底。
 *
 * 坐标单位一律 EMU（1 inch = 914400 EMU），调用方按需换算成像素。
 *
 * 纯读，不改包；只用 DOMParser（浏览器 / dev 的 xmldom 垫片都能跑）。
 */

/** 1 英寸 = 914400 EMU */
export const EMU_PER_INCH = 914400;
/** 1 pt = 12700 EMU */
export const EMU_PER_PT = 12700;

const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";

/** 命名空间无关的取子元素 */
function child(el, localName) {
  if (!el) return null;
  const list = el.getElementsByTagName("*");
  for (let i = 0; i < list.length; i++) {
    if (list[i].localName === localName) return list[i];
  }
  return null;
}

/** 直接子元素（不跨层级） */
function directChild(el, localName) {
  if (!el) return null;
  const kids = el.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType === 1 && k.localName === localName) return k;
  }
  return null;
}

/** 取属性 */
function attr(el, name, def = null) {
  if (!el) return def;
  const v = el.getAttribute(name);
  return v === null ? def : v;
}

function num(el, name, def = null) {
  const v = attr(el, name);
  if (v === null) return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

/** a:off/a:ext → {x,y,w,h} */
function readXfrm(xfrm) {
  if (!xfrm) return null;
  const off = child(xfrm, "off");
  const ext = child(xfrm, "ext");
  if (!off || !ext) return null;
  const x = num(off, "x");
  const y = num(off, "y");
  const w = num(ext, "cx");
  const h = num(ext, "cy");
  if (x === null || y === null || w === null || h === null) return null;
  return { x, y, w, h };
}

/** 颜色：a:solidFill/a:srgbClr@val → #RRGGBB；schemeClr 暂不解析 */
function readColor(el) {
  if (!el) return null;
  const solid = child(el, "solidFill");
  if (!solid) return null;
  const srgb = child(solid, "srgbClr");
  const val = attr(srgb, "val");
  if (!val) return null;
  return "#" + String(val).toUpperCase();
}

/**
 * 读一个 a:txBody 的段落样式。
 * @returns {Array<{text:string,align:string|null,level:number,fontSize:number|null,color:string|null,bold:boolean,italic:boolean,bullet:boolean}>}
 */
function readParagraphs(txBody) {
  const out = [];
  if (!txBody) return out;
  const ps = txBody.getElementsByTagName("*");
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p.localName !== "p") continue;
    // 只取直接属于本 txBody 的 a:p（避免嵌套表格里的段落）
    if (p.parentNode !== txBody) continue;
    const pPr = directChild(p, "pPr");
    const align = attr(pPr, "algn", null);
    const level = num(pPr, "lvl", 0) || 0;
    const bullet = !!(pPr && (directChild(pPr, "buChar") || directChild(pPr, "buAutoNum")));
    let text = "";
    let fontSize = null;
    let color = null;
    let bold = false;
    let italic = false;
    const runs = p.getElementsByTagName("*");
    for (let j = 0; j < runs.length; j++) {
      const r = runs[j];
      if (r.localName !== "r") continue;
      if (r.parentNode !== p) continue;
      const rPr = directChild(r, "rPr");
      const t = directChild(r, "t");
      if (t) text += t.textContent || "";
      if (rPr) {
        const sz = num(rPr, "sz");
        if (sz !== null) fontSize = sz / 100; // 1/100 pt → pt
        const c = readColor(rPr);
        if (c) color = c;
        if (attr(rPr, "b") === "1") bold = true;
        if (attr(rPr, "i") === "1") italic = true;
      }
    }
    if (!text && !fontSize && !color) {
      // 空段落也保留（占位可能靠它撑高度），但没有文字就不产出条目
      if (!text.trim()) continue;
    }
    out.push({ text, align, level, fontSize, color, bold, italic, bullet });
  }
  return out;
}

/** 占位符类型归一：title/ctrTitle → title，subTitle → subtitle，body → body，其余 textBox */
function phType(sp) {
  const nvSpPr = child(sp, "nvSpPr");
  const nvPr = nvSpPr ? child(nvSpPr, "nvPr") : null;
  const ph = nvPr ? directChild(nvPr, "ph") : null;
  const t = attr(ph, "type", null);
  if (t === "title" || t === "ctrTitle") return "title";
  if (t === "subTitle") return "subtitle";
  if (t === "body") return "body";
  const tx = child(sp, "txBody");
  return tx ? "textBox" : "other";
}

/** 占位符 idx */
function phIdx(sp) {
  const nvSpPr = child(sp, "nvSpPr");
  const nvPr = nvSpPr ? child(nvSpPr, "nvPr") : null;
  const ph = nvPr ? directChild(nvPr, "ph") : null;
  const i = num(ph, "idx", null);
  return i === null ? 0 : i;
}

function shapeName(sp) {
  const nvSpPr = child(sp, "nvSpPr");
  const cNvPr = nvSpPr ? child(nvSpPr, "cNvPr") : null;
  return attr(cNvPr, "name", "") || "";
}

function shapeId(sp) {
  const nvSpPr = child(sp, "nvSpPr");
  const cNvPr = nvSpPr ? child(nvSpPr, "cNvPr") : null;
  return attr(cNvPr, "id", "") || "";
}

/** 从一份文档里收集所有 p:sp 形状（含嵌套 group 里的） */
function collectShapes(doc) {
  const shapes = [];
  if (!doc) return shapes;
  const all = doc.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName !== "sp") continue;
    const tx = child(el, "txBody");
    if (!tx) continue; // 只关心有文字的形状
    const spPr = child(el, "spPr");
    const xfrm = spPr ? directChild(spPr, "xfrm") : null;
    shapes.push({
      name: shapeName(el),
      id: shapeId(el),
      type: phType(el),
      idx: phIdx(el),
      xfrm: readXfrm(xfrm),
      paragraphs: readParagraphs(tx),
    });
  }
  return shapes;
}

/** 文档解析 */
function parseXml(text) {
  return new DOMParser().parseFromString(text, "application/xml");
}

/** 从原始包读某部件的 XML */
function docOf(files, path) {
  const data = files[path];
  if (!data) return null;
  try {
    return parseXml(new TextDecoder().decode(data));
  } catch (_) {
    return null;
  }
}

/** 找某页 slide 的 rels 里指向 layout 的关系 */
async function layoutPathOf(files, slidePath, getRels) {
  const rels = await getRels(files, slidePath);
  for (const id of Object.keys(rels)) {
    const rel = rels[id];
    if (rel.external) continue;
    if (/slideLayout$/i.test(rel.type || "")) return rel.fullPath;
  }
  return null;
}

/** 找 layout 的 rels 里指向 master 的关系 */
async function masterPathOf(files, layoutPath, getRels) {
  if (!layoutPath) return null;
  const rels = await getRels(files, layoutPath);
  for (const id of Object.keys(rels)) {
    const rel = rels[id];
    if (rel.external) continue;
    if (/slideMaster$/i.test(rel.type || "")) return rel.fullPath;
  }
  return null;
}

/**
 * 抽取一页所有文本形状的几何与样式。
 *
 * @param {object} renderer pptx-browser 的 PptxRenderer 实例
 * @param {number} slideIndex 页序号（0 起）
 * @param {Function} getRels vendor render.js 导出的 getRels(files, partPath)
 * @returns {{shapes:Array,size:{cx:number,cy:number}}} shapes 里每项：
 *   {name,id,type,idx,x,y,w,h,paragraphs:[{text,align,level,fontSize,color,bold,italic,bullet}]}
 *   x/y/w/h 为 EMU；找不到继承时为 null。
 */
export async function extractTextGeometry(renderer, slideIndex, getRels) {
  const files = renderer._files || {};
  const slidePath = renderer.slidePaths && renderer.slidePaths[slideIndex];
  const size = renderer.slideSize || { cx: 9144000, cy: 5143500 };
  if (!slidePath) return { shapes: [], size };

  const slideDoc = docOf(files, slidePath);
  const layoutPath = await layoutPathOf(files, slidePath, getRels);
  const masterPath = await masterPathOf(files, layoutPath, getRels);
  const layoutShapes = collectShapes(docOf(files, layoutPath));
  const masterShapes = collectShapes(docOf(files, masterPath));

  const shapes = collectShapes(slideDoc).map((sp) => {
    let rect = sp.xfrm;
    if (!rect) {
      // 占位符继承：先 layout，再 master
      const byType = (list) =>
        list.find((s) => s.type === sp.type && s.idx === sp.idx) ||
        list.find((s) => s.type === sp.type && s.idx === 0) ||
        null;
      const src = byType(layoutShapes) || byType(masterShapes);
      if (src && src.xfrm) rect = src.xfrm;
    }
    const text = sp.paragraphs.map((p) => p.text).join("\n");
    return {
      name: sp.name,
      id: sp.id,
      type: sp.type,
      idx: sp.idx,
      x: rect ? rect.x : null,
      y: rect ? rect.y : null,
      w: rect ? rect.w : null,
      h: rect ? rect.h : null,
      paragraphs: sp.paragraphs,
      text,
    };
  });

  return { shapes, size };
}

/**
 * 抽取一页里**所有**形状（不限文字）的画面矩形，供动画逐形状合成使用。
 *
 * 动画要「某个形状淡入」，就得知道这个形状在页面上的矩形；文字形状由
 * extractTextGeometry 负责，但图片、图表、表格、连接线同样可能有动画，
 * 所以这里另开一份覆盖全部形状的表。
 *
 * @param {object} renderer pptx-browser 的 PptxRenderer 实例
 * @param {number} slideIndex 页序号（0 起）
 * @returns {Promise<Array<{id:string,name:string,kind:string,x:number,y:number,w:number,h:number}>>}
 *   x/y/w/h 为 EMU；组内形状的坐标按组变换换算到页面坐标系；取不到则为 null。
 */
export async function extractShapeBoxes(renderer, slideIndex) {
    const files = renderer._files || {};
    const slidePath = renderer.slidePaths && renderer.slidePaths[slideIndex];
    if (!slidePath) return [];

    const doc = docOf(files, slidePath);
    if (!doc) return [];
    const cSld = child(doc, "cSld");
    const spTree = cSld ? directChild(cSld, "spTree") : null;
    if (!spTree) return [];

    const out = [];

    /**
     * 读一个形状的 xfrm（自带或继承）。
     * @param {Element} el 形状元素
     * @param {object|null} parentXfrm 父组变换
     * @returns {object|null}
     */
    const readShapeRect = (el, parentXfrm) => {
        const spPr = directChild(el, "spPr") || directChild(el, "grpSpPr");
        const xfrm = spPr ? directChild(spPr, "xfrm") : null;
        let rect = readXfrm(xfrm);
        if (!rect) {
            // graphicFrame 的变换在 p:xfrm，连接线在 spPr/xfrm
            const alt = directChild(el, "xfrm");
            if (alt) rect = readXfrm(alt);
        }
        if (!rect) return null;
        if (!parentXfrm) return rect;
        // 组内坐标 → 页面坐标：按父组的 off/ext 与 chOff/chExt 线性映射
        const { off, ext, chOff, chExt } = parentXfrm;
        if (!off || !ext || !chOff || !chExt) return rect;
        const sx = ext.cx / chExt.cx || 1;
        const sy = ext.cy / chExt.cy || 1;
        return {
            x: off.x + (rect.x - chOff.x) * sx,
            y: off.y + (rect.y - chOff.y) * sy,
            w: rect.w * sx,
            h: rect.h * sy,
        };
    };

    /**
     * 读一个组的变换描述。
     * @param {Element} el 组元素
     * @returns {object|null}
     */
    const readGroupXfrm = (el) => {
        const grpSpPr = directChild(el, "grpSpPr");
        const xfrm = grpSpPr ? directChild(grpSpPr, "xfrm") : null;
        if (!xfrm) return null;
        const off = child(xfrm, "off");
        const ext = child(xfrm, "ext");
        const chOff = child(xfrm, "chOff");
        const chExt = child(xfrm, "chExt");
        if (!off || !ext || !chOff || !chExt) return null;
        return {
            off: { x: num(off, "x", 0), y: num(off, "y", 0) },
            ext: { cx: num(ext, "cx", 0), cy: num(ext, "cy", 0) },
            chOff: { x: num(chOff, "x", 0), y: num(chOff, "y", 0) },
            chExt: { cx: num(chExt, "cx", 1), cy: num(chExt, "cy", 1) },
        };
    };

    /**
     * 递归遍历一个形状树。
     * @param {Element} el 形状元素
     * @param {object|null} parentXfrm 父组变换
     */
    const walk = (el, parentXfrm) => {
        const ln = el.localName;
        if (ln !== "sp" && ln !== "pic" && ln !== "graphicFrame" && ln !== "cxnSp" && ln !== "grpSp") return;
        const nvList = el.getElementsByTagName("*");
        let id = null;
        let name = "";
        for (let i = 0; i < nvList.length; i++) {
            if (nvList[i].localName !== "cNvPr") continue;
            id = nvList[i].getAttribute("id");
            name = nvList[i].getAttribute("name") || "";
            break;
        }
        if (ln === "grpSp") {
            const gx = readGroupXfrm(el);
            for (const kid of el.childNodes || []) {
                if (kid.nodeType === 1) walk(kid, gx || parentXfrm);
            }
            return;
        }
        const rect = readShapeRect(el, parentXfrm);
        out.push({
            id: id == null ? "" : String(id),
            name,
            kind: ln,
            x: rect ? rect.x : null,
            y: rect ? rect.y : null,
            w: rect ? rect.w : null,
            h: rect ? rect.h : null,
        });
    };

    for (const el of spTree.childNodes || []) {
        if (el.nodeType === 1) walk(el, null);
    }
    return out;
}
