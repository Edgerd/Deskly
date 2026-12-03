/**
 * dev/gen-ppt-preservation-fixture.mjs
 *
 * 生成一个「保真回归」用 PPTX：在 empty.pptx 基础上注入 P0 必须原样保留的
 * 外来部件——SmartArt(dgm)、图表(chart)、动画(p:timing)、额外母版/主题变体，
 * 每个部件都带一个可 grep 的标记串。
 *
 * 用途：在浏览器里「打开 → 改标题/要点 → 保存 → 重新打开或解压」，确认这些
 * 外来部件还在、标记串还在。旧 buildPptx() 整包重写会把它们全部冲掉；新的
 * PptxWriter.fromRenderer().save() 保留原包所有部件，应当原样仍在。
 *
 * 用法：`node dev/gen-ppt-preservation-fixture.mjs`
 * 产物：dev/fixtures/ppt-preservation.pptx
 */
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = (rel) => pathToFileURL(join(root, rel)).href;

// JSZip 是 UMD，ESM 方式导入会挂到 globalThis 上（与 gen-empty-templates.mjs 一致）
await import(mod("assets/vendor/jszip.min.js"));
const JSZip = globalThis.JSZip;

const base = await JSZip.loadAsync(readFileSync(join(root, "assets/templates/empty.pptx")));

// ── 1. 给 slide1 注入文本改动点 + SmartArt + 图表 + 动画 ─────────────────────
let slideXml = await base.file("ppt/slides/slide1.xml").async("string");
slideXml = slideXml
  .replace(
    '<a:p><a:pPr><a:defRPr lang="zh-CN" dirty="0"/></a:pPr><a:endParaRPr lang="zh-CN"/></a:p>',
    '<a:p><a:pPr><a:defRPr lang="zh-CN" dirty="0"/></a:pPr><a:r><a:rPr lang="zh-CN"/><a:t>保真测试标题</a:t></a:r><a:endParaRPr lang="zh-CN"/></a:p>'
  )
  .replace(
    '<a:p><a:pPr><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr lang="zh-CN" dirty="0"/></a:pPr><a:endParaRPr lang="zh-CN"/></a:p>',
    '<a:p><a:pPr><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr lang="zh-CN" dirty="0"/></a:pPr><a:r><a:rPr lang="zh-CN"/><a:t>原始要点一</a:t></a:r><a:endParaRPr lang="zh-CN"/></a:p>'
  );

// SmartArt graphicFrame（rId10 → diagram data）；图表 graphicFrame（rId11 → chart）
const graphicFrames = `
<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="SMARTART_MARKER_7f3a"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1673225"/><a:ext cx="2743200" cy="1828800"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId10" r:lo="rId12" r:qs="rId13" r:cs="rId14"/></a:graphicData></a:graphic></p:graphicFrame>
<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="11" name="CHART_MARKER_9c21"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="3200400" y="1673225"/><a:ext cx="2743200" cy="1828800"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId11"/></a:graphicData></a:graphic></p:graphicFrame>`;
slideXml = slideXml.replace("</p:spTree>", graphicFrames + "</p:spTree>");

// 一个最简单的 p:timing（点击触发的淡入），带可 grep 标记
const timing = `
<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="4" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="5" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="10"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
slideXml = slideXml.replace("</p:sld>", timing + "</p:sld>");
base.file("ppt/slides/slide1.xml", slideXml);

// ── 2. 给 slide1.rels 追加 diagram / chart / style / colors 关系 ──────────────
let rels = await base.file("ppt/slides/_rels/slide1.xml.rels").async("string");
const RELNS = "http://schemas.openxmlformats.org/package/2006/relationships";
const O = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const addRel = (id, type, target) =>
  `<Relationship Id="${id}" Type="${O}${type}" Target="${target}"/>`;
rels = rels.replace(
  `</Relationships>`,
  [
    addRel("rId10", "diagramData", "../diagrams/data1.xml"),
    addRel("rId11", "chart", "../charts/chart1.xml"),
    addRel("rId12", "diagramLayout", "../diagrams/layout1.xml"),
    addRel("rId13", "diagramQuickStyle", "../diagrams/quickStyle1.xml"),
    addRel("rId14", "diagramColors", "../diagrams/colors1.xml"),
    `</Relationships>`,
  ].join("")
);
base.file("ppt/slides/_rels/slide1.xml.rels", rels);

// ── 3. 外来部件本体（每个都带 MARKER 串） ───────────────────────────────────
const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const dgmNs = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
base.file("ppt/diagrams/data1.xml", `${xmlHead}<dgm:dataModel xmlns:dgm="${dgmNs}"><dgm:ptLst><dgm:pt modelId="{MARK-SMARTART-DATA-1}"/></dgm:ptLst></dgm:dataModel>`);
base.file("ppt/diagrams/layout1.xml", `${xmlHead}<dgm:layoutDef xmlns:dgm="${dgmNs}" uniqueId="MARK-SMARTART-LAYOUT"/>`);
base.file("ppt/diagrams/quickStyle1.xml", `${xmlHead}<dgm:styleDef xmlns:dgm="${dgmNs}" uniqueId="MARK-SMARTART-STYLE"/>`);
base.file("ppt/diagrams/colors1.xml", `${xmlHead}<dgm:colorsDef xmlns:dgm="${dgmNs}" uniqueId="MARK-SMARTART-COLORS"/>`);
base.file("ppt/charts/chart1.xml", `${xmlHead}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title>MARK-CHART-TITLE</c:title></c:chart></c:chartSpace>`);

// 额外母版/主题变体：文件存在但在关系图里孤立，旧 buildPptx 一定丢，新 writer 保留
base.file("ppt/slideMasters/slideMaster2.xml", `${xmlHead}<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" name="MARK-EXTRA-MASTER"/>`);
base.file("ppt/theme/theme2.xml", `${xmlHead}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="MARK-EXTRA-THEME"/>`);

// ── 4. [Content_Types].xml 追加 Override ────────────────────────────────────
let ct = await base.file("[Content_Types].xml").async("string");
const CTNS = "http://schemas.openxmlformats.org/package/2006/content-types";
const override = (part, type) => `<Override PartName="${part}" ContentType="${type}"/>`;
ct = ct.replace(
  `</Types>`,
  [
    override("/ppt/diagrams/data1.xml", "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml"),
    override("/ppt/diagrams/layout1.xml", "application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml"),
    override("/ppt/diagrams/quickStyle1.xml", "application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml"),
    override("/ppt/diagrams/colors1.xml", "application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml"),
    override("/ppt/charts/chart1.xml", "application/vnd.openxmlformats-officedocument.drawingml.chart+xml"),
    override("/ppt/slideMasters/slideMaster2.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"),
    override("/ppt/theme/theme2.xml", "application/vnd.openxmlformats-officedocument.theme+xml"),
    `</Types>`,
  ].join("")
);
base.file("[Content_Types].xml", ct);

// ── 5. 落盘 + 自检 ──────────────────────────────────────────────────────────
const outDir = join(root, "dev/fixtures");
mkdirSync(outDir, { recursive: true });
const bytes = await base.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
const outPath = join(outDir, "ppt-preservation.pptx");
writeFileSync(outPath, bytes);

// 回读：确认外来部件都在、标记串都在
const check = await JSZip.loadAsync(bytes);
const markers = [
  ["ppt/slides/slide1.xml", "SMARTART_MARKER"],
  ["ppt/slides/slide1.xml", "CHART_MARKER"],
  ["ppt/slides/slide1.xml", "<p:timing>"],
  ["ppt/diagrams/data1.xml", "MARK-SMARTART-DATA"],
  ["ppt/diagrams/layout1.xml", "MARK-SMARTART-LAYOUT"],
  ["ppt/charts/chart1.xml", "MARK-CHART-TITLE"],
  ["ppt/slideMasters/slideMaster2.xml", "MARK-EXTRA-MASTER"],
  ["ppt/theme/theme2.xml", "MARK-EXTRA-THEME"],
];
for (const [part, marker] of markers) {
  const f = check.file(part);
  if (!f) throw new Error(`缺少部件：${part}`);
  const text = await f.async("string");
  if (!text.includes(marker)) throw new Error(`部件 ${part} 缺少标记 ${marker}`);
}
console.log(`已生成 dev/fixtures/ppt-preservation.pptx (${bytes.length}B)，${markers.length} 处保真标记自检通过`);

// ── 6. 派生一个「占位符继承版式几何」的变体 ────────────────────────────────
// 真实 PPTX 常见：页面上的占位符不带 a:xfrm，位置继承自 slideLayout/slideMaster。
// 抽一份出来，用于验证几何抽取能沿 layout→master 链继承。
{
  const inherit = await JSZip.loadAsync(bytes);
  let s2 = await inherit.file("ppt/slides/slide1.xml").async("string");
  s2 = s2
    .replace('<a:xfrm><a:off x="457200" y="365125"/><a:ext cx="11277600" cy="1320830"/></a:xfrm>', "")
    .replace('<a:xfrm><a:off x="457200" y="1673225"/><a:ext cx="11277600" cy="4673599"/></a:xfrm>', "");
  inherit.file("ppt/slides/slide1.xml", s2);
  // 给版式的 title 占位符补几何，页面即可继承
  let l2 = await inherit.file("ppt/slideLayouts/slideLayout1.xml").async("string");
  l2 = l2.replace(
    '<p:spPr></p:spPr>',
    '<p:spPr><a:xfrm><a:off x="111111" y="222222"/><a:ext cx="3333333" cy="444444"/></a:xfrm></p:spPr>'
  );
  inherit.file("ppt/slideLayouts/slideLayout1.xml", l2);
  const bytes2 = await inherit.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  writeFileSync(join(outDir, "ppt-inherit-geometry.pptx"), bytes2);
  console.log(`已生成 dev/fixtures/ppt-inherit-geometry.pptx (${bytes2.length}B)，页面占位符改为继承版式几何`);
}
