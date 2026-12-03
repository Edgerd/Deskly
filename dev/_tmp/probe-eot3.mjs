import { readFileSync } from "node:fs";
function parseEot(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const eotSize = dv.getUint32(0, true);
  const fontDataSize = dv.getUint32(4, true);
  const version = dv.getUint32(8, true);
  const flags = dv.getUint32(12, true);
  let p = 82;
  const u16 = () => { const v = dv.getUint16(p, true); p += 2; return v; };
  const skipName = () => { const n = u16(); p += n; };
  skipName(); // FamilyName
  p += 2;     // Padding2
  skipName(); // StyleName
  p += 2;     // Padding3
  skipName(); // VersionName
  p += 2;     // Padding4
  skipName(); // FullName
  p += 2;     // Padding5
  if (version >= 0x00020001) {
    skipName(); // RootString
    p += 4;     // RootStringCheckSum
    p += 4;     // EUDCCodePage
    p += 2;     // Padding6
  }
  if (version >= 0x00020002) {
    p += 4;     // Flags2
    p += 4;     // EUDCFontSize
  }
  return { eotSize, fontDataSize, version, flags, dataOff: p, data: d.subarray(p, p + fontDataSize) };
}
for (const f of ["font1","font2","font3","font4","font5","font6","font7","font8"]) {
  const d = new Uint8Array(readFileSync(`dev/_tmp/note/ppt/fonts/${f}.fntdata`));
  const r = parseEot(d);
  const sig = [...r.data.subarray(0,4)].map(b=>b.toString(16).padStart(2,"0")).join(" ");
  console.log(`${f}: flags=0x${r.flags.toString(16)} dataOff=${r.dataOff} fontDataSize=${r.fontDataSize} avail=${d.length-r.dataOff} sig=${sig}`);
}
