import { readFileSync, readdirSync } from "node:fs";
const dir = "dev/_tmp/note/ppt/fonts";
for (const f of readdirSync(dir).sort()) {
  const d = new Uint8Array(readFileSync(`${dir}/${f}`));
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const eotSize = dv.getUint32(0, true);
  const fontDataSize = dv.getUint32(4, true);
  const version = dv.getUint32(8, true);
  const flags = dv.getUint32(12, true);
  let p = 82;
  const familyNameSize = dv.getUint16(p, true); p += 2;
  const family = new TextDecoder("utf-16le").decode(d.subarray(p, p + familyNameSize)); p += familyNameSize;
  p += 2; // padding2
  const styleNameSize = dv.getUint16(p, true); p += 2;
  const style = new TextDecoder("utf-16le").decode(d.subarray(p, p + styleNameSize)); p += styleNameSize;
  p += 2;
  const versionNameSize = dv.getUint16(p, true); p += 2;
  const verName = new TextDecoder("utf-16le").decode(d.subarray(p, p + versionNameSize)); p += versionNameSize;
  p += 2;
  const fullNameSize = dv.getUint16(p, true); p += 2;
  const fullName = new TextDecoder("utf-16le").decode(d.subarray(p, p + fullNameSize)); p += fullNameSize;
  let extra = "";
  if (version >= 0x00020001) {
    const rootSize = dv.getUint16(p, true); p += 2;
    const root = new TextDecoder("utf-16le").decode(d.subarray(p, p + rootSize)); p += rootSize;
    extra = ` root=${JSON.stringify(root)}`;
    p += 4; // RootStringCheckSum
    p += 4; // EUDCCodePage
    p += 2; // Padding5
    if (version >= 0x00020002) { p += 4; /* Flags2 */ }
  }
  const sig = String.fromCharCode(...d.subarray(p, p + 4));
  const sigHex = [...d.subarray(p, p + 4)].map(b => b.toString(16).padStart(2, "0")).join(" ");
  console.log(`${f}: size=${d.length} eotSize=${eotSize} fontDataSize=${fontDataSize} ver=0x${version.toString(16)} flags=0x${flags.toString(16)} family=${JSON.stringify(family)} style=${JSON.stringify(style)}${extra} dataOff=${p} sig=${JSON.stringify(sig)} (${sigHex})`);
}
