import { readFileSync } from "node:fs";
for (const f of ["font1","font2","font4"]) {
  const d = new Uint8Array(readFileSync(`dev/_tmp/note/ppt/fonts/${f}.fntdata`));
  // find OTTO / 00010000 / wOFF signatures anywhere
  const sigs = [];
  for (let i = 0; i < Math.min(d.length - 4, 4000); i++) {
    const s = (d[i]<<24)|(d[i+1]<<16)|(d[i+2]<<8)|d[i+3];
    if (s === 0x4F54544F || s === 0x00010000 || s === 0x74727565 || s === 0x774F4646 || s === 0x774F4632) sigs.push({i, sig:s.toString(16)});
  }
  console.log(f, "size", d.length, "sigs:", JSON.stringify(sigs));
  // dump 60 bytes at the computed header end region
  const start = 150;
  console.log("  bytes 150..230:", [...d.subarray(start, start+80)].map(b=>b.toString(16).padStart(2,"0")).join(" "));
}
