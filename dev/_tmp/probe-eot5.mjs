import { readFileSync } from "node:fs";
import { parseEot } from "../../mods/office/vendor/pptx-browser/src/fntdata.js";
for (const f of ["font1","font2","font3","font4","font5","font6","font7","font8"]) {
  const raw = new Uint8Array(readFileSync(`dev/_tmp/note/ppt/fonts/${f}.fntdata`));
  const r = parseEot(raw);
  if (!r) { console.log(f, "not-eot"); continue; }
  if (!r.data) { console.log(`${f}: subset=${r.subset} family="${r.family}" -> no plain payload`); continue; }
  const dv = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  const sig = String.fromCharCode(...r.data.subarray(0,4));
  const numTables = dv.getUint16(4);
  const tags = [];
  for (let i=0;i<Math.min(numTables,6);i++) tags.push(String.fromCharCode(...r.data.subarray(12+i*16,16+i*16)));
  console.log(`${f}: family="${r.family}" sig=${sig} bytes=${r.data.length} numTables=${numTables} tags=${tags.join(",")}`);
}
