import { readFileSync } from "node:fs";
await import(new URL("../../assets/vendor/jszip.min.js", import.meta.url).href);
const JSZip = globalThis.JSZip;
const zip = await JSZip.loadAsync(readFileSync("dev/_tmp/note-small.pptx"));
for (const sn of ["slide2","slide3"]) {
  const f = zip.file(`ppt/slides/${sn}.xml`);
  if (!f) continue;
  const xml = await f.async("string");
  console.log("=====", sn);
  const re = /<p:sp>[\s\S]*?<\/p:sp>/g;
  let m, i = 0;
  while ((m = re.exec(xml))) {
    const sp = m[0];
    const name = (sp.match(/name="([^"]*)"/) || [])[1];
    const off = (sp.match(/<a:off x="(\d+)" y="(\d+)"\/>/) || []);
    const ext = (sp.match(/<a:ext cx="(\d+)" cy="(\d+)"\/>/) || []);
    const bodyPr = (sp.match(/<a:bodyPr[^>]*>[\s\S]*?<\/a:bodyPr>/) || sp.match(/<a:bodyPr[^>]*\/>/) || [""])[0];
    const sizes = [...sp.matchAll(/sz="(\d+)"/g)].map(x=>x[1]);
    const lnspc = [...sp.matchAll(/<a:lnSpc>[\s\S]*?<\/a:lnSpc>/g)].map(x=>x[0].replace(/\s+/g,""));
    const paras = (sp.match(/<a:p>/g)||[]).length;
    console.log(`#${i++} name=${name} off=${off[1]},${off[2]} ext=${ext[1]},${ext[2]} paras=${paras} sizes=${sizes.join(",")}`);
    console.log("   bodyPr:", (bodyPr||"").replace(/\s+/g," ").slice(0,240));
    console.log("   lnSpc:", lnspc.join(" | "));
  }
}
