import { readFileSync } from "node:fs";
await import(new URL("../../assets/vendor/jszip.min.js", import.meta.url).href);
const JSZip = globalThis.JSZip;
const zip = await JSZip.loadAsync(readFileSync("dev/_tmp/note-small.pptx"));
const xml = await zip.file("ppt/slides/slide1.xml").async("string");
const re = /<p:sp>[\s\S]*?<\/p:sp>/g;
let m, i=0;
while ((m = re.exec(xml))) {
  const sp = m[0];
  const name = (sp.match(/name="([^"]*)"/)||[])[1];
  const texts = [...sp.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(x=>x[1]);
  const szs = [...sp.matchAll(/sz="(\d+)"/g)].map(x=>x[1]);
  const ln = [...sp.matchAll(/<a:lnSpc>[\s\S]*?<\/a:lnSpc>/g)].map(x=>x[0].replace(/\s+/g,""));
  const latin = [...sp.matchAll(/<a:latin typeface="([^"]*)"/g)].map(x=>x[1]);
  const algn = [...sp.matchAll(/algn="([^"]*)"/g)].map(x=>x[1]);
  const marL = [...sp.matchAll(/marL="(\d+)"/g)].map(x=>x[1]);
  const ind = [...sp.matchAll(/indent="(-?\d+)"/g)].map(x=>x[1]);
  console.log(`#${i++} ${name} sz=${szs.join(",")} algn=${algn.join(",")} marL=${marL} indent=${ind} font=${latin}`);
  console.log("   lnSpc:", ln.join(" | "));
  console.log("   texts:", JSON.stringify(texts));
}
