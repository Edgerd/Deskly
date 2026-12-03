/**
 * fntdata.js — Embedded PPTX font decoder.
 *
 * PowerPoint embeds fonts as .fntdata files inside ppt/fonts/.
 * These are standard TrueType/OpenType fonts XOR-obfuscated with a key
 * derived from the relationship ID, as specified in ECMA-376 §15.2.12.
 *
 * The 32-byte XOR key is constructed from the relationship GUID and applied
 * to the first 32 bytes of the font data. The rest of the file is plain TTF.
 *
 * After decoding, the font is loaded via the FontFace API so it becomes
 * available for canvas text rendering automatically.
 *
 * Usage:
 *   await loadEmbeddedFonts(renderer._files, renderer._allRels);
 *   // fonts are now available — renderer will use them automatically
 *
 * Or via the renderer instance:
 *   await renderer.loadEmbeddedFonts();
 */

// ── XOR key derivation (ECMA-376 §15.2.12) ────────────────────────────────────

/**
 * Derive the 32-byte obfuscation key from a relationship ID string.
 *
 * The relationship ID is a GUID in the form:
 *   {XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}
 *
 * The key is constructed by parsing the GUID into its binary representation
 * and XOR-interleaving according to the spec.
 *
 * @param {string} rId — relationship GUID (from fontRef in presentation.xml)
 * @returns {Uint8Array} 32-byte key
 */
function deriveObfuscationKey(rId) {
  // Extract hex digits from GUID, stripping braces and dashes
  const hex = rId.replace(/[{}\-]/g, '');
  if (hex.length < 32) {
    // Pad or repeat if too short (non-standard GUID)
    const padded = hex.padEnd(32, '0');
    return hexToBytes(padded.slice(0, 32));
  }

  // ECMA-376 specifies the key as the GUID bytes in a specific byte order:
  // Data1 (4 bytes, little-endian), Data2 (2 bytes, little-endian),
  // Data3 (2 bytes, little-endian), Data4 (8 bytes, big-endian)
  const data1 = hex.slice(0, 8);    // 4 bytes
  const data2 = hex.slice(8, 12);   // 2 bytes
  const data3 = hex.slice(12, 16);  // 2 bytes
  const data4 = hex.slice(16, 32);  // 8 bytes

  const key = new Uint8Array(16);
  // Data1: little-endian
  key[0] = parseInt(data1.slice(6, 8), 16);
  key[1] = parseInt(data1.slice(4, 6), 16);
  key[2] = parseInt(data1.slice(2, 4), 16);
  key[3] = parseInt(data1.slice(0, 2), 16);
  // Data2: little-endian
  key[4] = parseInt(data2.slice(2, 4), 16);
  key[5] = parseInt(data2.slice(0, 2), 16);
  // Data3: little-endian
  key[6] = parseInt(data3.slice(2, 4), 16);
  key[7] = parseInt(data3.slice(0, 2), 16);
  // Data4: big-endian
  for (let i = 0; i < 8; i++) {
    key[8 + i] = parseInt(data4.slice(i * 2, i * 2 + 2), 16);
  }

  // The spec says the 32-byte key is formed by repeating the 16-byte GUID key twice
  const key32 = new Uint8Array(32);
  key32.set(key);
  key32.set(key, 16);
  return key32;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// ── Decode font data ──────────────────────────────────────────────────────────

/**
 * Decode an .fntdata buffer by XOR-ing the first 32 bytes with the key.
 * Returns a Uint8Array containing valid TTF/OTF font data.
 *
 * @param {Uint8Array} data — raw .fntdata file contents
 * @param {Uint8Array} key  — 32-byte XOR key from deriveObfuscationKey()
 * @returns {Uint8Array}    — decoded font bytes
 */
function decodeFontData(data, key) {
  const decoded = new Uint8Array(data);
  // XOR only the first 32 bytes
  for (let i = 0; i < Math.min(32, decoded.length); i++) {
    decoded[i] ^= key[i];
  }
  return decoded;
}

// ── EOT container (真正的 .fntdata 格式) ──────────────────────────────────────
//
// ECMA-376 说的「XOR 前 32 字节」只覆盖一种情况：老版本 PowerPoint 把裸 TTF
// 混淆后直接塞进 fntdata。现实中大量文件（含 WPS 导出的）装的是 Microsoft 的
// EOT 容器：一个变长头部 + 字体负载。
//
// 头部布局（小端）：
//   0x00 EOTSize(u32) 0x04 FontDataSize(u32) 0x08 Version(u32) 0x0C Flags(u32)
//   0x10 PANOSE(10) 0x1A Charset(1) 0x1B Italic(1) 0x1C Weight(u32) 0x20 fsType(u16)
//   0x22 Magic(u16=0x504C) 0x24 UnicodeRange(16) 0x34 CheckSumAdjustment(u32)
//   0x38 Reserved(16) 0x48 Padding1(u16) 0x4A FamilyNameSize(u16) FamilyName(UTF-16LE)
//   … 依次 StyleName / VersionName / FullName，每段前 2 字节长度、后 2 字节 padding
//   再 RootString（版本 ≥0x20001）+ CheckSum(4) + EUDCCodePage(4) + Padding6(2)
//   版本 ≥0x20002 追加 Flags2(4) + EUDCFontSize(4)
//
// Flags 位 0x00000004 = TTEMBED_SUBSET（压缩子集，微软私有 MTX 编码，浏览器无法
// 直接使用）；没有该位时，负载就是原样 TTF/OTF，可能前补 2 字节 0x0000。

const EOT_MAGIC = 0x504C;
const EOT_SUBSET = 0x00000004;

/**
 * 从字节流里找字体签名（TTF / OTF / true / wOFF / wOF2）的位置。
 * @param {Uint8Array} bytes
 * @param {number} from 起点
 * @param {number} span 往后找多少字节
 * @returns {number} 偏移，找不到返回 -1
 */
function findFontSignature(bytes, from, span) {
  const limit = Math.min(bytes.length - 4, from + span);
  for (let i = Math.max(0, from); i <= limit; i++) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2], b3 = bytes[i + 3];
    if (b0 === 0x4F && b1 === 0x54 && b2 === 0x54 && b3 === 0x4F) return i;        // OTTO
    if (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65) return i;        // true
    if (b0 === 0x77 && b1 === 0x4F && b2 === 0x46 && b3 === 0x46) return i;        // wOFF
    if (b0 === 0x77 && b1 === 0x4F && b2 === 0x46 && b3 === 0x32) return i;        // wOF2
    if (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) return i;        // TTF 1.0
  }
  return -1;
}

/**
 * 解析 EOT 容器，返回 { data, subset, family, version } 或 null。
 * @param {Uint8Array} raw .fntdata 原始字节
 */
export function parseEot(raw) {
  if (!raw || raw.length < 82) return null;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const eotSize = dv.getUint32(0, true);
  const fontDataSize = dv.getUint32(4, true);
  const version = dv.getUint32(8, true);
  const flags = dv.getUint32(12, true);
  const magic = dv.getUint16(0x22, true);
  // 双保险：头部大小合理 + Magic 正确
  if (magic !== EOT_MAGIC) return null;
  if (eotSize < 82 || eotSize > raw.length + 4) return null;

  let p = 0x4A;
  // 名字区起点在不同实现里差 0~4 字节（MS 规范与 WPS/PowerPoint 导出的填充不一致），
  // 所以不硬编码：在固定头部之后找一个「长度合法 + 内容是 UTF-16 可见字符」的位置当起点。
  for (let probe = 0; probe < 5 && p < raw.length; probe++, p += 2) {
    if (p + 4 > raw.length) return null;
    const n = dv.getUint16(p, true);
    if (n === 0 || n % 2 !== 0 || n > 128) continue;
    if (p + 2 + n > raw.length) continue;
    let printable = 0;
    const chars = n / 2;
    for (let i = 0; i < chars; i++) {
      const c = dv.getUint16(p + 2 + i * 2, true);
      if (c >= 0x20 && c !== 0x7F) printable++;
    }
    if (chars > 0 && printable / chars >= 0.8) break;
  }
  const readName = () => {
    if (p + 2 > raw.length) return '';
    const n = dv.getUint16(p, true);
    p += 2;
    if (n === 0) return '';
    const end = Math.min(p + n, raw.length);
    let s = '';
    for (let i = p; i + 1 < end; i += 2) s += String.fromCharCode(dv.getUint16(i, true));
    p += n + 2; // 名字后面跟 2 字节 padding
    return s;
  };
  const family = readName(); // FamilyName
  readName();                // StyleName
  readName();                // VersionName
  readName();                // FullName

  if (version >= 0x00020001) {
    readName();          // RootString
    p += 4;              // RootStringCheckSum
    p += 4;              // EUDCCodePage
    p += 2;              // Padding6
  }
  if (version >= 0x00020002) {
    p += 4;              // Flags2
    p += 4;              // EUDCFontSize
  }
  if (p >= raw.length) return null;

  const declaredEnd = Math.min(raw.length, p + fontDataSize);
  const start = findFontSignature(raw, p, 8);
  if (start < 0 || start >= declaredEnd) {
    // 压缩子集（TTEMBED_SUBSET）或未知编码：负载里没有明文表，无法交给浏览器
    return { data: null, subset: (flags & EOT_SUBSET) !== 0, family, version };
  }
  return { data: raw.subarray(start, declaredEnd), subset: false, family, version };
}

/**
 * Detect if decoded bytes look like a valid font.
 * TTF starts with 0x00010000, OTF with 'OTTO', woff with 'wOFF'.
 */
function isValidFont(bytes) {
  if (bytes.length < 4) return false;
  const sig = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
  return sig === 0x00010000   // TTF
    || sig === 0x4F54544F     // 'OTTO' - OTF CFF
    || sig === 0x74727565     // 'true'
    || sig === 0x774F4646     // 'wOFF'
    || sig === 0x774F4632;    // 'wOF2'
}

// ── Font registry ─────────────────────────────────────────────────────────────

/** Tracks which embedded fonts have been loaded to avoid double-loading. */
const _loadedEmbedded = new Set();

// ── Main decoder ──────────────────────────────────────────────────────────────

/**
 * Parse presentation.xml's <p:embeddedFontLst> to find embedded fonts,
 * decode them, and load them via FontFace API.
 *
 * @param {Record<string,Uint8Array>} files  — ZIP file map
 * @param {object} presRels                  — rels for presentation.xml
 * @returns {Promise<EmbeddedFontResult[]>}
 */
export async function loadEmbeddedFonts(files, presRels) {
  const results = [];

  // Find presentation.xml
  const presXml = files['ppt/presentation.xml'];
  if (!presXml) return results;

  const parser = new DOMParser();
  const presDoc = parser.parseFromString(new TextDecoder().decode(presXml), 'application/xml');

  const embeddedFontLst = presDoc.querySelector('embeddedFontLst') ||
    [...presDoc.getElementsByTagName('*')].find(el => el.localName === 'embeddedFontLst');

  if (!embeddedFontLst) return results;

  // Each <p:embeddedFont> has a <p:font typeface="..."/> and <p:regular/bold/italic/boldItalic r:id="rId..."/>
  const embeddedFonts = [...embeddedFontLst.children].filter(el => el.localName === 'embeddedFont');

  for (const fontEl of embeddedFonts) {
    const fontDescEl = [...fontEl.children].find(el => el.localName === 'font');
    if (!fontDescEl) continue;

    const typeface = fontDescEl.getAttribute('typeface') || fontDescEl.getAttribute('t');
    if (!typeface) continue;

    const variants = [
      { el: [...fontEl.children].find(e => e.localName === 'regular'),   weight: '400', style: 'normal' },
      { el: [...fontEl.children].find(e => e.localName === 'bold'),      weight: '700', style: 'normal' },
      { el: [...fontEl.children].find(e => e.localName === 'italic'),    weight: '400', style: 'italic' },
      { el: [...fontEl.children].find(e => e.localName === 'boldItalic'),weight: '700', style: 'italic' },
    ];

    for (const { el, weight, style } of variants) {
      if (!el) continue;

      // Get rId — attribute may be r:id or just id
      const rId = el.getAttribute('r:id') || el.getAttribute('id') || el.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'
      );
      if (!rId) continue;

      const cacheKey = `${typeface}:${weight}:${style}`;
      if (_loadedEmbedded.has(cacheKey)) {
        results.push({ typeface, weight, style, status: 'already-loaded' });
        continue;
      }

      // Resolve relationship to file path
      const rel = presRels ? presRels[rId] : null;
      if (!rel) {
        results.push({ typeface, weight, style, status: 'rel-not-found', rId });
        continue;
      }

      const rawData = files[rel.fullPath];
      if (!rawData) {
        results.push({ typeface, weight, style, status: 'file-not-found', path: rel.fullPath });
        continue;
      }

      // 先认 EOT 容器（现实里最常见的 .fntdata 形态，见 parseEot 注释）
      const eot = parseEot(rawData);
      if (eot && eot.subset) {
        results.push({ typeface, weight, style, status: 'subset-compressed', path: rel.fullPath });
        continue;
      }
      if (eot && eot.data && isValidFont(eot.data)) {
        const ok = await applyFontFace(typeface, eot.data, weight, style, cacheKey, rel.fullPath, results);
        if (ok) continue;
      }

      // Derive decryption key from the rId
      // The rId used for key derivation is the GUID from the relationship target, not the Id
      // In practice many tools use the rId string directly; we try both approaches.
      let decoded = null;
      const key = deriveObfuscationKey(rId);
      const attempt1 = decodeFontData(rawData, key);

      if (isValidFont(attempt1)) {
        decoded = attempt1;
      } else {
        // Try with the full target path's basename as GUID
        const basename = rel.fullPath.split('/').pop().replace('.fntdata', '');
        const key2 = deriveObfuscationKey(basename);
        const attempt2 = decodeFontData(rawData, key2);
        if (isValidFont(attempt2)) {
          decoded = attempt2;
        } else {
          // Try raw (some .fntdata files aren't actually obfuscated)
          if (isValidFont(rawData)) {
            decoded = rawData;
          }
        }
      }

      if (!decoded) {
        results.push({ typeface, weight, style, status: 'decode-failed', path: rel.fullPath });
        continue;
      }

      // Load via FontFace API
      await applyFontFace(typeface, decoded, weight, style, cacheKey, rel.fullPath, results);
    }
  }

  return results;
}

/**
 * 把解码好的字体字节注册进 document.fonts。
 * @param {string} typeface 字体族名
 * @param {Uint8Array} bytes 字体字节（TTF/OTF/WOFF）
 * @param {string} weight CSS font-weight
 * @param {string} style CSS font-style
 * @param {string} cacheKey 去重键
 * @param {string} path ZIP 内路径（仅用于报告）
 * @param {Array} results 结果收集数组
 * @returns {Promise<boolean>} 是否成功
 */
async function applyFontFace(typeface, bytes, weight, style, cacheKey, path, results) {
  try {
    const fontFace = new FontFace(typeface, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { weight, style });
    await fontFace.load();
    document.fonts.add(fontFace);
    _loadedEmbedded.add(cacheKey);
    results.push({ typeface, weight, style, status: 'loaded', path });
    return true;
  } catch (err) {
    results.push({ typeface, weight, style, status: 'load-failed', error: err.message, path });
    return false;
  }
}

/**
 * Get info about embedded fonts without loading them.
 * Useful for displaying what fonts are embedded in a PPTX.
 *
 * @param {Record<string,Uint8Array>} files
 * @returns {EmbeddedFontInfo[]}
 */
export function listEmbeddedFonts(files) {
  const presXml = files['ppt/presentation.xml'];
  if (!presXml) return [];

  const presDoc = new DOMParser().parseFromString(
    new TextDecoder().decode(presXml), 'application/xml'
  );

  const embeddedFonts = [...presDoc.getElementsByTagName('*')]
    .filter(el => el.localName === 'embeddedFont');

  return embeddedFonts.map(fontEl => {
    const fontDescEl = [...fontEl.children].find(el => el.localName === 'font');
    const typeface = fontDescEl ? (fontDescEl.getAttribute('typeface') || fontDescEl.getAttribute('t') || '') : '';
    const variants = ['regular', 'bold', 'italic', 'boldItalic']
      .filter(v => [...fontEl.children].some(el => el.localName === v));
    return { typeface, variants, loaded: variants.some(v => _loadedEmbedded.has(
      `${typeface}:${v === 'bold' || v === 'boldItalic' ? '700' : '400'}:${v.includes('talic') ? 'italic' : 'normal'}`
    ))};
  }).filter(f => f.typeface);
}
