import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const xmldom = require("../vendor/xmldom/index.js");
function patchDoc(doc){const walk=(n)=>{if(!n||n.nodeType!==1)return;const proto=Object.getPrototypeOf(n);if(!Object.prototype.hasOwnProperty.call(proto,"__cp")){Object.defineProperty(proto,"children",{configurable:true,get(){return Array.from(this.childNodes||[]).filter(c=>c.nodeType===1);}});Object.defineProperty(proto,"__cp",{configurable:true,value:true});}for(const c of n.childNodes||[])walk(c);};walk(doc.documentElement);return doc;}
class P extends xmldom.DOMParser{parseFromString(...a){return patchDoc(super.parseFromString(...a));}}
globalThis.DOMParser=P; globalThis.XMLSerializer=xmldom.XMLSerializer;
await import(new URL("../../assets/vendor/jszip.min.js", import.meta.url).href);
const { parseXml } = await import(new URL("../../mods/office/vendor/pptx-browser/src/utils.js", import.meta.url).href);
const { renderTextBody } = await import(new URL("../../mods/office/vendor/pptx-browser/src/render.js", import.meta.url).href);
const JSZip = globalThis.JSZip;
const zip = await JSZip.loadAsync(readFileSync("dev/_tmp/note-small.pptx"));
const xml = await zip.file("ppt/slides/slide3.xml").async("string");
const doc = parseXml(xml);
const sps = Array.from(doc.getElementsByTagName("*")).filter(e=>e.localName==="sp");
const scale = 900/12192000;
const themeColors={accent1:"4874CB",accent2:"EE822F",accent3:"F2BA02",accent4:"75BD42",accent5:"30C0B4",accent6:"E54C5E",dk1:"000000",lt1:"FFFFFF",tx1:"000000",bg1:"FFFFFF",dk2:"44546A",lt2:"E7E6E6",bg2:"E7E6E6",tx2:"44546A"};
function run(sp, label){
  const calls=[];
  let font="10px sans-serif";
  const ctx={get font(){return font;},set font(v){font=v;},fillStyle:"#000",strokeStyle:"#000",lineWidth:1,shadowBlur:0,shadowColor:"",
    save(){},restore(){},beginPath(){},rect(){},clip(){},moveTo(){},lineTo(){},stroke(){},
    fillText(t,x,y){calls.push({t:String(t).slice(0,10),x:Math.round(x),y:Math.round(y)});},
    measureText(t){const m=/(\d+(?:\.\d+)?)px/.exec(font);const sz=m?parseFloat(m[1]):10;return {width:String(t).length*sz*0.95};}};
  const spPr=Array.from(sp.children).find(c=>c.localName==="spPr");
  const xf=Array.from(spPr.children).find(c=>c.localName==="xfrm");
  const off=Array.from(xf.children).find(c=>c.localName==="off");
  const ext=Array.from(xf.children).find(c=>c.localName==="ext");
  const x=+off.getAttribute("x"), y=+off.getAttribute("y"), cx=+ext.getAttribute("cx"), cy=+ext.getAttribute("cy");
  const txBody=Array.from(sp.children).find(c=>c.localName==="txBody");
  renderTextBody(ctx,txBody,x*scale,y*scale,cx*scale,cy*scale,scale,themeColors,{},1800);
  console.log(label, "box y%", (y/6858000*100).toFixed(1), "h%",(cy/6858000*100).toFixed(1), "->", calls.map(c=>`${JSON.stringify(c.t)}@${(c.y/506*100).toFixed(1)}%`).join(" "));
}
for (const sp of sps){
  const nv=Array.from(sp.getElementsByTagName("*")).find(e=>e.localName==="cNvPr");
  const name=nv.getAttribute("name");
  if(/文本框 (19|5|20|6|4)$/.test(name)) run(sp,name);
}
