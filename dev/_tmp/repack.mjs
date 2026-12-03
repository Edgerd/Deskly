import { readFileSync, writeFileSync } from "node:fs";
const JSZip = (await import(new URL("../../assets/vendor/jszip.min.js", import.meta.url).href)).default || globalThis.JSZip;
const src = readFileSync("dev/_tmp/note.pptx");
const zip = await JSZip.loadAsync(src);
const out = new JSZip();
const names = Object.keys(zip.files);
for (const n of names) {
  if (n.startsWith("ppt/fonts/")) continue;
  const f = zip.files[n];
  if (f.dir) { out.folder(n); continue; }
  out.file(n, await f.async("uint8array"));
}
const buf = await out.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
writeFileSync("dev/_tmp/note-small.pptx", buf);
console.log("wrote", buf.length, "files", names.length);
