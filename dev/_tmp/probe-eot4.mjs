import { readFileSync } from "node:fs";
for (const f of ["font2","font4"]) {
  const d = new Uint8Array(readFileSync(`dev/_tmp/note/ppt/fonts/${f}.fntdata`));
  const start = f==="font2"?224:182;
  console.log(f, "first 48:", [...d.subarray(start, start+48)].map(b=>b.toString(16).padStart(2,"0")).join(" "));
  // look for ascii table tags
  const txt = Buffer.from(d.subarray(start, start+4000)).toString("latin1");
  for (const tag of ["glyf","cmap","head","hhea","hmtx","maxp","name","post","loca","CFF ","BSGP","MTX","cvt ","prep"]) {
    const i = txt.indexOf(tag);
    if (i >= 0) console.log("   tag", tag, "at", start + i);
  }
}
