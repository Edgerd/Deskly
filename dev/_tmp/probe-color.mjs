import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const xmldom = require("../vendor/xmldom/index.js");
function patchDoc(doc){const walk=(n)=>{if(!n||n.nodeType!==1)return;const proto=Object.getPrototypeOf(n);if(!Object.prototype.hasOwnProperty.call(proto,"__cp")){Object.defineProperty(proto,"children",{configurable:true,get(){return Array.from(this.childNodes||[]).filter(c=>c.nodeType===1);}});Object.defineProperty(proto,"__cp",{configurable:true,value:true});}for(const c of n.childNodes||[])walk(c);};walk(doc.documentElement);return doc;}
class P extends xmldom.DOMParser{parseFromString(...a){return patchDoc(super.parseFromString(...a));}}
globalThis.DOMParser=P; globalThis.XMLSerializer=xmldom.XMLSerializer;
await import(new URL("../../assets/vendor/jszip.min.js", import.meta.url).href);
const { default: PptxRenderer } = await import(new URL("../../mods/office/vendor/pptx-browser/src/index.js", import.meta.url).href);
const bytes = new Uint8Array(readFileSync("dev/_tmp/note-small.pptx"));
const r = new PptxRenderer();
await r.load(bytes);
console.log("themeColors:", JSON.stringify(r.themeColors));
const { parseXml, g1 } = await import(new URL("../../mods/office/vendor/pptx-browser/src/utils.js", import.meta.url).href);
const { resolveColorElement } = await import(new URL("../../mods/office/vendor/pptx-browser/src/colors.js", import.meta.url).href);
const xml = new TextDecoder().decode(r._files[r.slidePaths[0]]);
const doc = parseXml(xml);
const sps = [...doc.getElementsByTagName("p:sp")];
for (const sp of sps) {
  const rPr = sp.getElementsByTagName("a:rPr")[0];
  if (!rPr) continue;
  const solid = g1(rPr, "solidFill");
  const cc = solid ? [...solid.children][0] : null;
  if (!cc) continue;
  console.log("scheme=", cc.localName, cc.getAttribute("val"), "->", JSON.stringify(resolveColorElement(cc, r.themeColors)));
}
