import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const xmldom = require("../vendor/xmldom/index.js");
function patchDoc(doc){const walk=(n)=>{if(!n||n.nodeType!==1)return;const proto=Object.getPrototypeOf(n);if(!Object.prototype.hasOwnProperty.call(proto,"__cp")){Object.defineProperty(proto,"children",{configurable:true,get(){return Array.from(this.childNodes||[]).filter(c=>c.nodeType===1);}});Object.defineProperty(proto,"__cp",{configurable:true,value:true});}for(const c of n.childNodes||[])walk(c);};walk(doc.documentElement);return doc;}
class P extends xmldom.DOMParser{parseFromString(...a){return patchDoc(super.parseFromString(...a));}}
globalThis.DOMParser=P; globalThis.XMLSerializer=xmldom.XMLSerializer;
await import(new URL("../../assets/vendor/jszip.min.js", import.meta.url).href);
const { createPptEngine } = await import(new URL("../../mods/office/ppt-engine.js", import.meta.url).href);
const bytes = new Uint8Array(readFileSync("dev/_tmp/note.pptx"));
const eng = createPptEngine();
const model = await eng.parse(bytes);
console.log("slides:", model.slides.length, "page:", JSON.stringify(model.page));
for (let i=0;i<Math.min(4,model.slides.length);i++){
  const s = model.slides[i];
  console.log(`--- slide ${i+1} title=${JSON.stringify(s.title)} bullets=${s.bullets.length} images=${s.images.length} plan=${s.plan?"YES":"null"}`);
  if (s.plan) console.log("   plan:", JSON.stringify(s.plan).slice(0,400));
  console.log("   bullets[0..3]:", JSON.stringify(s.bullets.slice(0,3)));
}
let planCount=0; model.slides.forEach(s=>{if(s.plan)planCount++;});
console.log("plan coverage:", planCount, "/", model.slides.length);
