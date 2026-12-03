/**
 * dev/office-ppt-roundtrip-check.mjs
 *
 * 在无浏览器的 Node 里验证 P0 保真引擎的「打开 → 编辑 → 保存」往返：
 * 用 dev/vendor/xmldom（MIT，dev-only）补齐 DOMParser/XMLSerializer，
 * 直接跑 vendored pptx-browser 的 PptxRenderer / PptxWriter，
 * 确认 SmartArt / 图表 / 动画 / 额外母版主题等外来部件在保存后原样保留，
 * 且编辑（标题/正文/备注）写回成功。
 *
 * 这不是浏览器等价测试（canvas 字体/渲染差异测不到），但能守住最关键的
 * 「保存不丢」回归——旧的 buildPptx() 整包重写会在这里 FAIL。
 *
 * 用法：`node dev/office-ppt-roundtrip-check.mjs`
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const xmldom = require("./vendor/xmldom/index.js");

// pptx-browser 依赖浏览器 DOMParser 的 `.children` 可迭代（xmldom 的 NodeList 用数组补齐）
function patchDoc(doc) {
  const walk = (n) => {
    if (!n || n.nodeType !== 1) return;
    const proto = Object.getPrototypeOf(n);
    if (!Object.prototype.hasOwnProperty.call(proto, "__cp")) {
      Object.defineProperty(proto, "children", {
        configurable: true,
        get() { return Array.from(this.childNodes || []).filter((c) => c.nodeType === 1); },
      });
      Object.defineProperty(proto, "__cp", { configurable: true, value: true });
    }
    for (const c of n.childNodes || []) walk(c);
  };
  walk(doc.documentElement);
  return doc;
}
class PatchedDOMParser extends xmldom.DOMParser {
  parseFromString(...args) { return patchDoc(super.parseFromString(...args)); }
}
globalThis.DOMParser = PatchedDOMParser;
globalThis.XMLSerializer = xmldom.XMLSerializer;

// JSZip 是 UMD，ESM 导入会挂到 globalThis
await import(new URL("../assets/vendor/jszip.min.js", import.meta.url).href);
const JSZip = globalThis.JSZip;

const { PptxRenderer, PptxWriter, extractSlide } = await import(
  new URL("../mods/office/vendor/pptx-browser/src/index.js", import.meta.url).href
);
const { getRels } = await import(
  new URL("../mods/office/vendor/pptx-browser/src/render.js", import.meta.url).href
);
const { extractTextGeometry } = await import(
  new URL("../mods/office/ppt-geometry.js", import.meta.url).href
);

const fixture = readFileSync(join(ROOT, "dev/fixtures/ppt-preservation.pptx"));
const bytes = new Uint8Array(fixture);

// 1. 打开（parse 路径）
const renderer = new PptxRenderer();
await renderer.load(bytes);
if (renderer.slideCount !== 1) throw new Error(`预期 1 页，实际 ${renderer.slideCount} 页`);

const extracted = await extractSlide(0, renderer);
if (!extracted.title.includes("保真测试标题")) {
  throw new Error(`标题解析异常：${JSON.stringify(extracted.title)}`);
}

// 2. 编辑（模拟 view.read() 的变化写回原包）
const writer = PptxWriter.fromRenderer(renderer);
writer.setShapeText(0, "titleContent Title", "改过的标题");
writer.setShapeText(0, "titleContent Content 1", "改过的要点一\n新增要点二");
writer.setSlideNotes(0, "这是测试备注");
const saved = await writer.save();

// 3. 保存后回读：确认外来部件与标记仍在
const zip = await JSZip.loadAsync(saved);
const mustKeep = [
  ["ppt/diagrams/data1.xml", "MARK-SMARTART-DATA"],
  ["ppt/diagrams/layout1.xml", "MARK-SMARTART-LAYOUT"],
  ["ppt/diagrams/quickStyle1.xml", "MARK-SMARTART-STYLE"],
  ["ppt/diagrams/colors1.xml", "MARK-SMARTART-COLORS"],
  ["ppt/charts/chart1.xml", "MARK-CHART-TITLE"],
  ["ppt/slideMasters/slideMaster2.xml", "MARK-EXTRA-MASTER"],
  ["ppt/theme/theme2.xml", "MARK-EXTRA-THEME"],
];
const failures = [];
for (const [part, marker] of mustKeep) {
  const f = zip.file(part);
  if (!f) { failures.push(`丢失部件：${part}`); continue; }
  const text = await f.async("string");
  if (!text.includes(marker)) failures.push(`部件 ${part} 缺少标记 ${marker}`);
}
const slide = await zip.file("ppt/slides/slide1.xml").async("string");
if (!slide.includes("<p:timing>") || !slide.includes('nodeType="clickEffect"')) {
  failures.push("动画 <p:timing> 丢失");
}
if (!slide.includes("改过的标题")) failures.push("标题编辑未写回");
if (!slide.includes("新增要点二")) failures.push("正文编辑未写回");

if (failures.length) {
  console.error("P0 保真往返检查失败：");
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}

const keptCount = mustKeep.length + 1; // +1 动画

// 4. 真正走产品胶水层 ppt-engine.js：parse() → 视图模型 → build()，
//    而不是只测 vendored 库。这里能抓住 bulletOrigin 映射 / 形状名匹配等 glue bug。
const { createPptEngine } = await import(
  new URL("../mods/office/ppt-engine.js", import.meta.url).href
);
const engine = createPptEngine();
try {
  const model = await engine.parse(bytes);
  if (!engine.native || engine.slideCount !== 1) throw new Error("引擎 parse 未进入原生路径");
  if (!(model.slides[0].title || "").includes("保真测试标题")) {
    throw new Error("引擎视图模型标题解析异常");
  }
  const edited = {
    page: model.page,
    slides: model.slides.map((s, i) => i === 0 ? {
      ...s,
      title: "引擎改过的标题",
      bullets: [...s.bullets, "引擎新增要点二"],
      notes: "引擎测试备注",
    } : s),
  };
  const engineSaved = await engine.build(edited);
  const ezip = await JSZip.loadAsync(engineSaved);
  const eslide = await ezip.file("ppt/slides/slide1.xml").async("string");
  const enotes = await ezip.file("ppt/notesSlides/notesSlide1.xml")?.async("string") || "";
  const glueChecks = [
    [eslide.includes("引擎改过的标题"), "引擎标题写回"],
    [eslide.includes("引擎新增要点二"), "引擎正文写回"],
    [enotes.includes("引擎测试备注"), "引擎备注写回"],
    [eslide.includes("<p:timing>"), "引擎动画保留"],
    [(await ezip.file("ppt/diagrams/data1.xml").async("string")).includes("MARK-SMARTART-DATA"), "引擎 SmartArt 保留"],
    [(await ezip.file("ppt/charts/chart1.xml").async("string")).includes("MARK-CHART-TITLE"), "引擎图表保留"],
    [!!ezip.file("ppt/slideMasters/slideMaster2.xml"), "引擎额外母版保留"],
    [!!ezip.file("ppt/theme/theme2.xml"), "引擎额外主题保留"],
  ];
  const glueFail = glueChecks.filter(([ok]) => !ok).map(([, label]) => label);
  if (glueFail.length) throw new Error("引擎胶水往返失败：" + glueFail.join("、"));
} finally {
  engine.dispose();
}

// 5. 结构编辑：新增/删除页走 duplicateSlide/removeSlide，外来部件不能因结构变化丢失
{
  const struct = createPptEngine();
  try {
    const baseModel = await struct.parse(bytes);
    const one = baseModel.slides[0];
    const added = await struct.build({
      page: baseModel.page,
      slides: [
        { ...one, title: "第一页", bullets: ["甲"] },
        { ...one, title: "第二页新加", bullets: ["乙"], notes: "新页备注" },
      ],
    });
    const az = await JSZip.loadAsync(added);
    const apres = await az.file("ppt/presentation.xml").async("string");
    if ((apres.match(/<p:sldId\b/g) || []).length !== 2) throw new Error("新增页后 sldId 数不为 2");
    const aslide2 = await az.file("ppt/slides/slide2.xml").async("string");
    if (!aslide2.includes("第二页新加")) throw new Error("新增页标题未写入");
    if (!(await az.file("ppt/diagrams/data1.xml").async("string")).includes("MARK-SMARTART-DATA")) {
      throw new Error("结构编辑后 SmartArt 丢失");
    }
    const removed = await struct.build({
      page: baseModel.page,
      slides: [{ ...one, title: "只剩一页" }],
    });
    const rz = await JSZip.loadAsync(removed);
    const rpres = await rz.file("ppt/presentation.xml").async("string");
    if ((rpres.match(/<p:sldId\b/g) || []).length !== 1) throw new Error("删除页后 sldId 数不为 1");
  } finally {
    struct.dispose();
  }
}

// 6. 新建文档回退路径：无 renderer 时 blank()→build() 走旧 codec，仍须可存可读
{
  const fresh = createPptEngine();
  try {
    const freshModel = fresh.blank();
    freshModel.slides[0].title = "新建测试标题";
    freshModel.slides[0].bullets = ["要点A", "要点B"];
    const freshBytes = await fresh.build(freshModel);
    const { parsePptx } = await import(
      new URL("../mods/office/codecs/pptx.js", import.meta.url).href
    );
    const reparsed = await parsePptx(freshBytes);
    if (reparsed.slides[0].title !== "新建测试标题" || reparsed.slides[0].bullets.length !== 2) {
      throw new Error("新建文档保存回退失败");
    }
  } finally {
    fresh.dispose();
  }
}

// 7. 几何抽取（P1 保真渲染的底座）：形状自身带 xfrm 时直接取；
//    页面占位符不带 xfrm 时要沿 slideLayout → slideMaster 继承
{
  const geoRenderer = new PptxRenderer();
  await geoRenderer.load(bytes);
  const geo = await extractTextGeometry(geoRenderer, 0, getRels);
  const gTitle = geo.shapes.find((s) => s.type === "title");
  const gBody = geo.shapes.find((s) => s.type === "body");
  if (!gTitle || !gTitle.text.includes("保真测试标题")) throw new Error("几何抽取缺标题");
  if (!gBody || !gBody.text.includes("原始要点一")) throw new Error("几何抽取缺正文");
  if (!(gTitle.w > 0 && gTitle.h > 0 && gTitle.x !== null)) throw new Error("几何抽取缺标题矩形");
  if (!gBody.paragraphs.some((p) => p.bullet)) throw new Error("几何抽取未识别项目符号");

  // 继承变体：页面无 xfrm，应从版式拿到矩形
  const inheritBytes = new Uint8Array(
    readFileSync(join(ROOT, "dev/fixtures/ppt-inherit-geometry.pptx"))
  );
  const inheritRenderer = new PptxRenderer();
  await inheritRenderer.load(inheritBytes);
  const inheritGeo = await extractTextGeometry(inheritRenderer, 0, getRels);
  const iTitle = inheritGeo.shapes.find((s) => s.type === "title");
  if (!iTitle || iTitle.x !== 111111 || iTitle.y !== 222222
      || iTitle.w !== 3333333 || iTitle.h !== 444444) {
    throw new Error("占位符几何继承失败：" + JSON.stringify(iTitle));
  }
}

// 8. 排版层换算（P1 排版底座）：EMU 矩形 → 页内比例矩形；主框挑选；百分比字号
{
  const { buildSlideLayout, pickPrimaryBoxes, fontSizePercent, hasFullGeometry } = await import(
    new URL("../mods/office/ppt-layout.js", import.meta.url).href
  );
  const geoRenderer2 = new PptxRenderer();
  await geoRenderer2.load(bytes);
  const geo2 = await extractTextGeometry(geoRenderer2, 0, getRels);
  const layout = buildSlideLayout(geo2.shapes, geo2.size);
  const primary = pickPrimaryBoxes(layout);
  if (!primary.title || !primary.title.name.includes("Title")) throw new Error("排版层挑不出标题框");
  if (!primary.bodies.length) throw new Error("排版层挑不出正文框");
  if (!hasFullGeometry(layout)) throw new Error("排版层几何不完整");
  const tb = primary.title.rect;
  if (Math.abs(tb.w - 11277600 / 12192000) > 1e-6) throw new Error("标题矩形换算不对：" + tb.w);
  if (primary.title.fontSizePt !== 44) throw new Error("标题字号兜底不对：" + primary.title.fontSizePt);
  const pct = fontSizePercent(18, layout.size);
  if (!(pct > 1 && pct < 10)) throw new Error("百分比字号异常：" + pct);
}

// 9. 保真摆位方案贯通：引擎 parse 出来的 plan 必须能被视图直接用
//    （视图 normalizePlan 要求 title/body 至少一个带 left/top/width/height 四个定位值）
{
  const engine2 = createPptEngine();
  try {
    const em = await engine2.parse(bytes);
    const plan = em.slides[0].plan;
    if (!plan || !(plan.title || plan.body)) throw new Error("引擎没产出保真摆位方案");
    const need = ["left", "top", "width", "height"];
    for (const box of [plan.title, plan.body]) {
      if (!box) continue;
      for (const k of need) {
        if (typeof box[k] !== "string" || !box[k]) throw new Error("摆位方案缺字段：" + k);
      }
      if (box.fontSize && !/cqw$/.test(box.fontSize)) throw new Error("摆位字号不是 cqw：" + box.fontSize);
    }
    // 数值必须来自真实几何，不是兜底常量
    const expLeft = (457200 / 12192000 * 100).toFixed(4) + "%";
    if (plan.title.left !== expLeft) throw new Error("标题左边界不对：" + plan.title.left);
    const expTop = (365125 / 6858000 * 100).toFixed(4) + "%";
    if (plan.title.top !== expTop) throw new Error("标题上边界不对：" + plan.title.top);
  } finally {
    engine2.dispose();
  }
}

// 10. 保真画布层：引擎给出的 overlayIds 必须正好是「归 DOM 管的形状」，
//     且画布按这些 id 跳过它们（文字由 DOM 叠在画布上，不能画两遍）
{
  const { renderSlideCanvas } = await import(
    new URL("../mods/office/ppt-canvas.js", import.meta.url).href
  );
  const engine3 = createPptEngine();
  try {
    const em = await engine3.parse(bytes);
    const plan = em.slides[0].plan;
    if (!plan || !Array.isArray(plan.overlayIds) || !plan.overlayIds.length) {
      throw new Error("摆位方案没带 overlayIds");
    }
    // 画布垫片：记录调用名即可，Node 里没有真 Canvas
    const mkCtx = () => {
      const calls = [];
      const rec = (n) => () => { calls.push(n); };
      const ctx = {
        calls, canvas: { width: 0, height: 0 },
        fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, font: "10px sans-serif",
        textAlign: "left", textBaseline: "alphabetic", lineCap: "butt", lineJoin: "miter",
        shadowColor: "", shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
        globalCompositeOperation: "source-over",
        measureText: () => ({ width: 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createPattern: () => ({}),
      };
      for (const n of ["save", "restore", "beginPath", "closePath", "moveTo", "lineTo", "rect", "arc",
        "ellipse", "arcTo", "fill", "stroke", "fillRect", "strokeRect", "clearRect", "fillText",
        "strokeText", "clip", "roundRect", "translate", "rotate", "scale", "setTransform",
        "resetTransform", "quadraticCurveTo", "bezierCurveTo", "setLineDash", "drawImage"]) ctx[n] = rec(n);
      return ctx;
    };
    const mkCanvas = () => ({
      width: 0, height: 0, _ctx: null,
      getContext() { if (!this._ctx) this._ctx = mkCtx(); return this._ctx; },
    });

    const c1 = mkCanvas();
    const r1 = await renderSlideCanvas(engine3.renderer, 0, c1, 1280, { skipShapeIds: plan.overlayIds });
    if (r1.skipped !== plan.overlayIds.length) {
      throw new Error(`画布跳过数不对：${r1.skipped} ≠ ${plan.overlayIds.length}`);
    }
    // 图表等非文本内容必须真画到画布上（不能被"跳过文字"误伤）
    if (!c1.getContext("2d").calls.includes("fillText")) {
      throw new Error("画布没有画出图表等非文本内容");
    }
    const c2 = mkCanvas();
    const r2 = await renderSlideCanvas(engine3.renderer, 0, c2, 1280, {});
    if (r2.skipped !== 0) throw new Error("不跳过时不该有跳过项");
  } finally {
    engine3.dispose();
  }
}

// 11. 动画播放层（P2）：动画步骤要能被解析成入场，底图与动画目标分离，
//     放帧能画出来，单组播放能跑完（真实播放需要浏览器，这里测的是时间轴与合成链路）
{
  // canvas 垫片：OffscreenCanvas + rAF（Node 里没有真 Canvas）
  const mkCtx = () => {
    const calls = [];
    const rec = (n) => () => { calls.push(n); };
    const ctx = {
      calls, canvas: { width: 0, height: 0 },
      fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, font: "10px sans-serif",
      textAlign: "left", textBaseline: "alphabetic", lineCap: "butt", lineJoin: "miter",
      shadowColor: "", shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
      globalCompositeOperation: "source-over",
      measureText: () => ({ width: 10 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createPattern: () => ({}),
    };
    for (const n of ["save", "restore", "beginPath", "closePath", "moveTo", "lineTo", "rect", "arc",
      "ellipse", "arcTo", "fill", "stroke", "fillRect", "strokeRect", "clearRect", "fillText",
      "strokeText", "clip", "roundRect", "translate", "rotate", "scale", "setTransform",
      "resetTransform", "quadraticCurveTo", "bezierCurveTo", "setLineDash", "drawImage"]) ctx[n] = rec(n);
    return ctx;
  };
  class FakeCanvas {
    constructor(w = 0, h = 0) { this.width = w; this.height = h; this._ctx = null; }
    getContext() { if (!this._ctx) this._ctx = mkCtx(); return this._ctx; }
  }
  globalThis.OffscreenCanvas = FakeCanvas;
  globalThis.Image = globalThis.Image || class { constructor() { this.width = 1; this.height = 1; } set src(v) {} };
  globalThis.URL.createObjectURL = globalThis.URL.createObjectURL || (() => "blob:stub");
  globalThis.URL.revokeObjectURL = globalThis.URL.revokeObjectURL || (() => {});
  const rafQueue = [];
  globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  globalThis.cancelAnimationFrame = () => {};

  const { prepareSlide, drawFrame, playGroup, ensureAnimFns } = await import(
    new URL("../mods/office/ppt-play.js", import.meta.url).href
  );
  await ensureAnimFns();

  const engine4 = createPptEngine();
  try {
    await engine4.parse(bytes);
    const canvas = new FakeCanvas(1280, 720);
    const prep = await prepareSlide(engine4.renderer, 0, canvas, 1280, {});
    if (!prep.hasAnimation) throw new Error("动画层没识别到动画");
    if (!prep.timeline.groups.length) throw new Error("动画时间轴为空");
    if (!prep.shapes.size) throw new Error("动画目标没有单独渲染出来");
    // 入场动画：动画类型必须是 entrance（老实现会误判成 emphasis）
    const step = prep.timeline.groups[0].steps[0];
    if (step.type !== "entrance") throw new Error("动画类型判定错误：" + step.type);

    const drawn = drawFrame(canvas, prep, 0, 100);
    if (drawn !== true) throw new Error("放帧失败");

    // 单组播放：手动推进 rAF，应当能跑完并回调 onDone
    let done = false;
    const handle = playGroup(canvas, prep, 0, { onDone: () => { done = true; } });
    if (!handle) throw new Error("单组播放没有返回句柄");
    let t = 0;
    for (let i = 0; i < 80 && !done; i++) {
      const fn = rafQueue.shift();
      if (!fn) break;
      t += 50;
      fn(t);
    }
    if (!done) throw new Error("单组动画没有播放完");
  } finally {
    engine4.dispose();
  }
}

console.log(`P0 保真往返检查通过 ✓ — ${keptCount} 处外来内容保留、标题/正文/备注编辑写回、引擎胶水往返 PASS、结构编辑(增删页) PASS、新建文档回退 PASS、几何抽取(含继承) PASS、排版换算 PASS、保真摆位贯通 PASS、保真画布层 PASS、动画播放层 PASS、${saved.length}B`);
