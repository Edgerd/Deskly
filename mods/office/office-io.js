/**
 * office-io.js — 文件通道（打开 / 读取 / 保存 / 下载 / 最近使用）。
 * 打开两条来路：系统选择器给的真实 File；访达「打开方式」递来的内核路径经 Deskly.fs.at 取回。
 * 保存统一落 Deskly.fs.paths.documents（根目录 /文档），原子写同时吃 string 与 Uint8Array/Blob/ArrayBuffer；
 * 权限未批时信封回 EREAUTH，如实返回「需要重新授权」，不假装成功。
 * `download` 是显式的「导出到根目录之外」（浏览器下载）。
 *
 * Q6 收口：只走 window.Deskly 公开 API，不直接 import 内核模块。
 */

import { t } from './t.js';

/** Deskly 信封 → 值/异常：ok:false 抛带 code 的错误（EREAUTH 等可编程识别）。 */
function unwrap(env) {
    if (!env || !env.ok) {
        const err = new Error((env && env.reason) || "Deskly 调用失败");
        err.code = (env && env.code) || "EIO";
        // 与旧 NeedsReauthError 判别路径兼容（调用方按 name 判）
        if (err.code === "EREAUTH" || err.code === "REAUTH") err.name = "NeedsReauthError";
        throw err;
    }
    return env.value;
}

const Deskly = () => {
    const api = window.Deskly;
    if (!api) throw new Error("Deskly 尚未就绪");
    return api;
};

/** 支持判定的格式种类 */
export const KIND = { DOCX: "docx", TXT: "txt", XLSX: "xlsx", CSV: "csv", PPTX: "pptx", UNKNOWN: "unknown" };

/** 扩展名 -> 种类 */
const EXT_KIND = {
    docx: KIND.DOCX,
    txt: KIND.TXT, md: KIND.TXT,
    xlsx: KIND.XLSX, xls: KIND.XLSX,
    csv: KIND.CSV, tsv: KIND.CSV,
    pptx: KIND.PPTX, ppt: KIND.PPTX,
};

const RECENT_KEY = "webstartos_office_recent";
const RECENT_LIMIT = 8;

/**
 * 取文件名的扩展名（小写、不带点）。
 * @param {string} name 文件名
 * @returns {string} 扩展名，无则空串
 */
export function extOf(name) {
    const s = String(name || "");
    const ix = s.lastIndexOf(".");
    return ix > 0 ? s.slice(ix + 1).toLowerCase() : "";
}

/**
 * 文件名 -> 格式种类。
 * @param {string} name 文件名
 * @returns {string} KIND 之一
 */
export function kindOf(name) {
    return EXT_KIND[extOf(name)] || KIND.UNKNOWN;
}

/**
 * 去掉扩展名的主干。
 * @param {string} name 文件名
 * @returns {string} 主干
 */
export function baseOf(name) {
    const s = String(name || "");
    const ix = s.lastIndexOf(".");
    return ix > 0 ? s.slice(0, ix) : s;
}

/** 种类 -> 默认扩展名（新建时用） */
const KIND_EXT = { [KIND.DOCX]: "docx", [KIND.TXT]: "txt", [KIND.XLSX]: "xlsx", [KIND.CSV]: "csv", [KIND.PPTX]: "pptx" };

/** 各写出格式可原地回写的来源扩展名（同一份正文语义一致才允许覆盖原文件） */
const INPLACE_EXTS = {
    [KIND.DOCX]: ["docx"],
    [KIND.TXT]: ["txt", "md"],
    [KIND.XLSX]: ["xlsx"],
    [KIND.CSV]: ["csv", "tsv"],
    [KIND.PPTX]: ["pptx"],
};

/**
 * 生成合法文件名：去掉路径分隔与控制字符。
 * @param {string} stem 主干
 * @param {string} kind 格式种类
 * @returns {string} 带扩展名的文件名
 */
export function fileName(kind, stem) {
    const clean = String(stem || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
    return `${clean || t("unnamed", "未命名")}.${KIND_EXT[kind] || "dat"}`;
}

/**
 * 用系统文件选择器取一个文件。
 * @param {string[]} accepts 允许的后缀，如 [".docx", ".txt"]
 * @returns {Promise<File|null>} 用户取消时为 null
 */
export function pickFile(accepts = []) {
    return new Promise((resolve) => {
        // 没有可挂载的宿主 DOM（纯 Node 探针 / 非浏览器环境）时按「用户取消」返回，
        // 避免在桩环境里留下悬空的文件框与监听
        if (typeof document === "undefined" || !document.body) {
            resolve(null);
            return;
        }
        const input = document.createElement("input");
        input.type = "file";
        input.accept = accepts.join(",");
        input.style.display = "none";
        if (typeof input.click !== "function") {
            resolve(null);
            return;
        }
        let settled = false;
        let focusTimer = null;
        let timeoutTimer = null;
        const cleanup = () => {
            if (focusTimer != null && typeof window.clearTimeout === "function") window.clearTimeout(focusTimer);
            if (timeoutTimer != null && typeof window.clearTimeout === "function") window.clearTimeout(timeoutTimer);
            if (typeof window.removeEventListener === "function") window.removeEventListener("focus", onFocus);
        };
        const finish = (file) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (input.remove) input.remove();
            resolve(file || null);
        };
        // 部分浏览器/环境不触发 cancel：焦点回到窗口时若没有文件，按取消处理（带一帧延迟让 change 先到）
        const onFocus = () => {
            if (settled || typeof window.setTimeout !== "function") return;
            if (focusTimer != null && typeof window.clearTimeout === "function") window.clearTimeout(focusTimer);
            focusTimer = window.setTimeout(() => {
                if (settled) return;
                const file = input.files && input.files[0];
                finish(file || null);
            }, 300);
        };
        input.addEventListener("change", () => finish(input.files && input.files[0]));
        input.addEventListener("cancel", () => finish(null));
        if (typeof window.addEventListener === "function") window.addEventListener("focus", onFocus);
        document.body.appendChild(input);
        // 绝对兜底：弹窗被拦截 / 系统对话框失联时也不让 Promise 永久挂起（10 秒）
        if (typeof window.setTimeout === "function") timeoutTimer = window.setTimeout(() => finish(null), 10000);
        try {
            input.click();
        } catch {
            finish(null);
        }
    });
}

/** 插入图片允许的扩展名（svg 不支持，选择器也不接受） */
const IMAGE_ACCEPTS = [".png", ".jpg", ".jpeg", ".gif", ".webp"];
/** 图片自然尺寸取不到时的兜底（px），与三个视图/编码器的兜底一致 */
const IMAGE_FALLBACK_W = 200;
const IMAGE_FALLBACK_H = 150;

/**
 * File → data URL。
 * @param {File} file 图片文件
 * @returns {Promise<string>} data:image/…;base64,…
 */
export function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(String(reader.result || "")));
        reader.addEventListener("error", () => reject(reader.error || new Error("图片读取失败")));
        reader.readAsDataURL(file);
    });
}

/**
 * 取图片自然尺寸（`new Image()` 的 onload）。
 * @param {string} src data URL
 * @returns {Promise<{width: number, height: number}>} px；加载失败给 200×150 兜底
 */
export function measureImage(src) {
    return new Promise((resolve) => {
        const img = new Image();
        img.addEventListener("load", () => {
            const w = img.naturalWidth;
            const h = img.naturalHeight;
            resolve({
                width: Number.isFinite(w) && w > 0 ? w : IMAGE_FALLBACK_W,
                height: Number.isFinite(h) && h > 0 ? h : IMAGE_FALLBACK_H,
            });
        });
        img.addEventListener("error", () => resolve({ width: IMAGE_FALLBACK_W, height: IMAGE_FALLBACK_H }));
        img.src = src;
    });
}

/**
 * 选一张图片并转成模型可用的 `{src,width,height}`（取消返回 null）。
 * @returns {Promise<{src: string, width: number, height: number}|null>}
 */
export async function pickImage() {
    const file = await pickFile(IMAGE_ACCEPTS);
    if (!file) return null;
    const src = await readAsDataUrl(file);
    if (!src || !/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(src)) return null;
    const size = await measureImage(src);
    return { src, width: size.width, height: size.height };
}

/**
 * 读内核路径下的文件（访达「打开方式」送来的路径）。
 * @param {string} path 内核路径，如 `/文档/x.docx`
 * @returns {Promise<File|null>} 不存在 / 已删除为 null；挂载未授权时抛 NeedsReauthError
 */
export async function readVfsFile(path) {
    return unwrap(await Deskly().fs.at(path));
}

/** 读取 VFS 文件的原始字节；不存在 / 失败时返回 null（不打断保存流程）。 */
export async function readVfsBytes(path) {
    try {
        const file = await readVfsFile(path);
        return file && typeof file.arrayBuffer === "function" ? new Uint8Array(await file.arrayBuffer()) : null;
    } catch {
        return null;
    }
}

/* ── 保存前防线（B1-a）：未建模部件检测 + 原文件备份 ─────────────────────────────
 * 尽量只依赖 OOXML 包内的部件清单与 document.xml 片段名，不把整包字节当字符串硬解析。
 * JSZip 未就绪 / 小探针没有 document 时，探测失败按「无告警、不备份」处理，
 * 不改变正常保存路径的行为；只有明确命中已知未建模部件才拦一道确认。 */

/** 未建模部件探测命中后给用户的可读标签 */
const UNMODELED_TAG = {
    table: "表格", footnote: "脚注", endnote: "尾注", comment: "批注",
    field: "域代码", textbox: "文本框", headerfooter: "页眉页脚", section: "分节符",
};

/**
 * 探测 OOXML 包中的未建模部件（docx/xlsx/pptx 同为 zip 包）。
 * @param {string|Uint8Array|ArrayBuffer|Blob} data 已构建好的待保存字节
 * @param {string} kind 格式种类（KIND.DOCX 等）
 * @returns {Promise<string[]>} 命中的部件标签（如 ['表格','脚注']），空数组表示未发现
 */
export async function detectUnmodeledParts(data, kind) {
    if (kind !== KIND.DOCX) return []; // 目前只有 docx codec 明确列出未建模降级
    try {
        const { unzipXmlParts } = await import("./codecs/zip.js");
        const bytes = data instanceof Uint8Array ? data
            : data instanceof ArrayBuffer ? new Uint8Array(data)
                : data && typeof data.arrayBuffer === "function" ? new Uint8Array(await data.arrayBuffer())
                    : null;
        if (!bytes) return [];
        const parts = await unzipXmlParts(bytes);
        const hits = new Set();
        const has = (tag) => { if (tag) hits.add(tag); };
        parts.forEach((text, path) => {
            if (typeof text !== "string") return;
            // Word 生成的空 footnotes/endnotes.xml 只有 separator 占位，不算真实内容
            if (/^word\/footnotes\.xml$/i.test(path) && /<w:footnote(?![^>]*w:type="(?:separator|continuationSeparator)")[\s/>]/i.test(text)) has(UNMODELED_TAG.footnote);
            if (/^word\/endnotes\.xml$/i.test(path) && /<w:endnote(?![^>]*w:type="(?:separator|continuationSeparator)")[\s/>]/i.test(text)) has(UNMODELED_TAG.endnote);
            if (/^word\/comments\.xml$/i.test(path) && /<w:comment[\s/>]/i.test(text)) has(UNMODELED_TAG.comment);
            // 页眉/页脚只有真有文字、表格或图形时才会丢内容
            if (/^word\/(?:header|footer)\d*\.xml$/i.test(path) && /<w:(?:t|tbl|drawing)[\s>]/i.test(text)) has(UNMODELED_TAG.headerfooter);
            if (/^word\/document\.xml$/i.test(path)) {
                if (/<w:tbl[\s>]/i.test(text)) has(UNMODELED_TAG.table);
                if (/<w:(?:fldChar|instrText|fldSimple)[\s>]/i.test(text)) has(UNMODELED_TAG.field);
                if (text.includes("w:txbxContent") || /<v:textbox[\s>]/i.test(text)) has(UNMODELED_TAG.textbox);
                // 文末单个 sectPr 是普通页面设置（codec 已建模）；出现多个才是真正的分节符
                if ((text.match(/<w:sectPr[\s/>]/gi) || []).length > 1) has(UNMODELED_TAG.section);
                if (/<w:footnoteReference[\s/>]/i.test(text)) has(UNMODELED_TAG.footnote);
                if (/<w:endnoteReference[\s/>]/i.test(text)) has(UNMODELED_TAG.endnote);
                if (/<w:commentReference[\s/>]/i.test(text)) has(UNMODELED_TAG.comment);
            }
        });
        return [...hits];
    } catch {
        return [];
    }
}

/**
 * 真正写盘前把来源路径的原始字节备份到同目录（不覆盖、不改动原文件）。
 * @param {string} currentPath 来源 VFS 路径
 * @returns {Promise<string>} 备份路径；无可备份来源 / 读失败 / 写失败时返回空串
 */
export async function backupBeforeSave(currentPath) {
    if (!currentPath) return "";
    try {
        const bytes = await readVfsBytes(currentPath);
        if (!bytes) return "";
        const slash = String(currentPath).lastIndexOf("/");
        const dir = slash >= 0 ? currentPath.slice(0, slash) : "";
        const name = slash >= 0 ? currentPath.slice(slash + 1) : currentPath;
        const backup = `${dir}${dir ? "/" : ""}${name}.bak-${Date.now()}`;
        unwrap(await Deskly().fs.writeAt(backup, bytes));
        return backup;
    } catch (err) {
        console.warn("[office] 保存前备份失败（继续保存）：", currentPath, err);
        return "";
    }
}

/**
 * File → Uint8Array。
 * @param {File} file 文件
 * @returns {Promise<Uint8Array>} 字节
 */
export async function toBytes(file) {
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
}

/**
 * 字节或文本 → 浏览器下载（导出到根目录之外的显式通道）。
 * @param {string} name 落盘文件名
 * @param {Uint8Array|string} data 内容
 * @param {string} mime 类型
 * @returns {void}
 */
export function download(name, data, mime) {
    const blob = data instanceof Uint8Array ? new Blob([data], { type: mime }) : new Blob([data], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 下载已开始后才能回收对象 URL；留足时间给浏览器取数据
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * 计算保存落点：来源是 VFS 路径、且其扩展名与本次写出的格式语义一致时原地回写；
 * 其余情况（本地选择器来的 File 没有可写回句柄、格式转换）落 /文档，
 * 绝不把新字节写进另一种格式的文件。
 * @param {string} currentPath 当前文档的来源 VFS 路径（无则空串）
 * @param {string} kind 本次写出的格式种类
 * @param {string} name 当前文件名
 * @param {string} documents /文档 的绝对路径
 * @returns {string} 绝对落点
 */
export function saveTargetPath(currentPath, kind, name, documents) {
    const fallback = `${String(documents || "").replace(/\/+$/, "")}/${fileName(kind, baseOf(name))}`;
    if (!currentPath) return fallback;
    const allowed = INPLACE_EXTS[kind] || [];
    return allowed.includes(extOf(currentPath)) ? currentPath : fallback;
}

/**
 * 保存当前文档：能原地回写就写回来源文件，否则写到 /文档；文本传 string，
 * OOXML 传 Uint8Array/Blob/ArrayBuffer，内核 write 都吃。
 * @param {string} name 文件名
 * @param {string|Uint8Array|ArrayBuffer|Blob} data 内容
 * @param {string} kind 本次写出的格式种类
 * @param {string} currentPath 当前文档的来源 VFS 路径（无则空串）
 * @returns {Promise<{ok:boolean, path?:string, inPlace?:boolean, reauth?:boolean, error?:string}>}
 *   ok 时 path 为规范化落点，inPlace 表示是否写回了打开时的文件
 */
export async function saveDocumentFile(name, data, kind, currentPath) {
    const path = saveTargetPath(currentPath, kind, name, Deskly().fs.paths.documents);
    try {
        const written = unwrap(await Deskly().fs.writeAt(path, data));
        return { ok: true, path: written, inPlace: Boolean(currentPath) && path === currentPath && written === path };
    } catch (err) {
        if (err && err.name === "NeedsReauthError") return { ok: false, reauth: true, path };
        console.warn("[office] 保存失败：", name, err);
        return { ok: false, error: (err && err.message) || String(err) };
    }
}

/**
 * 记录最近打开（按 appId 分栏，localStorage 持久）。
 * @param {string} appId 应用 id
 * @param {object} item { name, path, kind }
 * @returns {void}
 */
export function rememberRecent(appId, item) {
    const list = listRecent(appId).filter((r) => r.name !== item.name);
    list.unshift({ ...item, at: Date.now() });
    try {
        localStorage.setItem(RECENT_KEY, JSON.stringify({ ...readAll(), [appId]: list.slice(0, RECENT_LIMIT) }));
    } catch (err) {
        console.warn("[office] 最近打开写入失败（配额？）", err);
    }
}

/**
 * 取某应用的最近打开列表。
 * @param {string} appId 应用 id
 * @returns {Array<object>} 列表（新在前）
 */
export function listRecent(appId) {
    return readAll()[appId] || [];
}

/** 读全量最近打开表（损坏时视为空表） */
function readAll() {
    try {
        return JSON.parse(localStorage.getItem(RECENT_KEY) || "{}") || {};
    } catch (err) {
        return {};
    }
}
