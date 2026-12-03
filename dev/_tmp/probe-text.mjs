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
const r = new PptxRenderer(); await r.load(bytes);
const { parseXml, g1, gtn, attr, attrInt } = await import(new URL("../../mods/office/vendor/pptx-browser/src/utils.js", import.meta.url).href);
const xml = new TextDecoder().decode(r._files[r.slidePaths[1]]);
const doc = parseXml(xml);
for (const sp of [...doc.getElementsByTagName("p:sp")]) {
  const tb = g1(sp, "txBody"); if (!tb) continue;
  const bodyPr = g1(tb, "bodyPr");
  console.log("bodyPr attrs:", bodyPr && Array.from(bodyPr.attributes||[]).map(a=>a.name+"="+a.value).join(" "));
  console.log("children:", [...bodyPr.children].map(c=>c.localName).join(","));
  const paras = gtn(tb, "p");
  console.log("paras:", paras.length);
  paras.forEach((p,i)=>{
    const pPr=g1(p,"pPr");
    const runs=[...p.children].filter(c=>["r","br","fld"].includes(c.localName));
    const texts=runs.map(r2=>{const t=g1(r2,"t");return t?t.textContent:"";});
    console.log(" p"+i, "algn="+(pPr&&pPr.getAttribute("algn")), "runs="+runs.length, "chars="+texts.join("").length, JSON.stringify(texts.join("|").slice(0,40)));
  });
}
