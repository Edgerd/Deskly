/**
 * widgets/center.js —— 小组件中心（F-18 / 重构 W6 / W7）
 *
 * macOS「编辑小组件」浮层的等价物。本版对齐原版 gallery 的几个细节：
 * - 按来源分组（内置 / 各插件），顶部搜索框（原版 sidebar + 搜索的轻量版）；
 * - 每个类型带「真实 render 出来的」实时预览（不是静态假图），尺寸切换即时换预览；
 * - hover 才显现的绿色 ＋ 按钮（原版 green +），点击直接加入桌面；
 * - 当前布局清单可移除；桌面实例另支持右键菜单移除 / 换尺寸（见 host.js）。
 *
 * 预览复用类型定义自身的 render() 契约，并在切换 / 关闭时调用其 cleanup，
 * 避免时钟定时器、月历面板等实例残留（G9：不留假数据、不漏真实资源）。
 *
 * 入口：通知中心底部「编辑小组件…」按钮（F-17）。
 */

import { i18n } from "../i18n.js";
import { Z } from "../zindex.js";
import { SIZE_LABEL, REGISTRY_EVENT, listTypes, typeLabel } from "./registry.js";
import { host } from "./host.js";

let overlayEl = null;
let galleryEl = null;
let searchQuery = "";
const previewCleanups = new Map();

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** 销毁所有预览实例（时钟定时器 / 月历面板 / iframe 都靠 render 返回的 cleanup） */
function clearPreviews() {
    previewCleanups.forEach((fn) => { try { if (typeof fn === "function") fn(); } catch (_) { /* 忽略 */ } });
    previewCleanups.clear();
}

function typeMatches(def, query) {
    if (!query) return true;
    const name = String(typeLabel(def.id)).toLowerCase();
    const owner = String(def.owner || "").toLowerCase();
    return name.includes(query) || owner.includes(query);
}

/** 用类型自身的 render 造一个实时预览帧；返回已挂载预览的外框 */
function makePreview(def, size) {
    const box = el("div", "wc-type__preview");
    const scaler = el("div", "wc-preview-scale");
    const frame = el("div", `widget-frame widget-frame--${size} wc-preview-frame`);
    const content = el("div", "widget-frame__content");
    frame.appendChild(content);
    scaler.appendChild(frame);
    box.appendChild(scaler);

    // 先清掉该类型上一条预览
    const prev = previewCleanups.get(def.id);
    if (typeof prev === "function") { try { prev(); } catch (_) { /* 忽略 */ } }
    let cleanup = null;
    try { cleanup = def.render(content, size) || null; } catch (_) { /* 预览失败留空框 */ }
    if (typeof cleanup === "function") previewCleanups.set(def.id, cleanup);
    else previewCleanups.delete(def.id);
    return box;
}

function sizeChips(def, current, onPick) {
    const wrap = el("div", "wc-sizes");
    def.sizes.forEach((s) => {
        const pair = SIZE_LABEL[s] || [null, s];
        const chip = el("button", `wc-size${s === current ? " is-active" : ""}`, pair[1]);
        chip.type = "button";
        chip.addEventListener("click", () => onPick(s, wrap));
        wrap.appendChild(chip);
    });
    return wrap;
}

function buildTypeRow(def) {
    const row = el("div", "wc-type");
    let picked = def.sizes[0];

    const previewSlot = el("div", "wc-type__preview-slot");
    previewSlot.appendChild(makePreview(def, picked));
    row.appendChild(previewSlot);

    const main = el("div", "wc-type__main");
    const head = el("div", "wc-type__head");
    head.appendChild(el("p", "wc-type__name", typeLabel(def.id)));
    const chips = sizeChips(def, picked, (s, wrap) => {
        picked = s;
        [...wrap.children].forEach((c, i) => c.classList.toggle("is-active", def.sizes[i] === s));
        previewSlot.replaceChildren(makePreview(def, picked));
    });
    head.appendChild(chips);
    main.appendChild(head);

    const actions = el("div", "wc-type__actions");
    // 绿色 ＋（原版：加入桌面；hover 才显现，键盘聚焦时也可见）
    const addDesktop = el("button", "wc-add wc-add--primary", "+");
    addDesktop.type = "button";
    addDesktop.title = i18n.t("widgets.addToDesktop", "加入桌面");
    addDesktop.setAttribute("aria-label", i18n.t("widgets.addToDesktop", "加入桌面"));
    addDesktop.addEventListener("click", () => host.addWidget({ type: def.id, size: picked, container: "desktop" }));
    const addCenter = el("button", "wc-add", i18n.t("widgets.addToCenter", "加入通知中心"));
    addCenter.type = "button";
    addCenter.addEventListener("click", () => host.addWidget({ type: def.id, size: picked, container: "center" }));
    actions.append(addDesktop, addCenter);
    main.appendChild(actions);
    row.appendChild(main);
    return row;
}

/** 按 owner 分组渲染 gallery（内置一组，每个插件各一组） */
function renderGallery() {
    if (!galleryEl) return;
    clearPreviews();
    galleryEl.innerHTML = "";
    const q = searchQuery.trim().toLowerCase();
    const defs = listTypes().filter((d) => typeMatches(d, q));
    if (!defs.length) {
        galleryEl.appendChild(el("p", "wc-empty", i18n.t("widgets.galleryNoResults", "没有匹配的小组件")));
        return;
    }
    const groups = new Map();
    defs.forEach((d) => {
        const key = d.owner || "builtin";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(d);
    });
    groups.forEach((list, key) => {
        const group = el("div", "wc-group");
        const title = key === "builtin" ? i18n.t("widgets.builtinGroup", "内置") : key;
        group.appendChild(el("p", "wc-group__title", title));
        list.forEach((d) => group.appendChild(buildTypeRow(d)));
        galleryEl.appendChild(group);
    });
}

function buildLayoutSection(title, containerId) {
    const box = el("div", "wc-section");
    box.appendChild(el("p", "wc-section__title", title));
    const items = host.layoutItems ? host.layoutItems(containerId) : [];
    if (!items.length) {
        box.appendChild(el("p", "wc-empty", i18n.t("widgets.emptyContainer", "此容器还没有小组件")));
        return box;
    }
    items.forEach((it) => {
        const row = el("div", "wc-layout-row");
        row.appendChild(el("span", "wc-layout-row__name", typeLabel(it.type)));
        row.appendChild(el("span", "wc-layout-row__size", (SIZE_LABEL[it.size] || [null, it.size])[1]));
        const rm = el("button", "wc-remove", i18n.t("widgets.remove", "移除"));
        rm.type = "button";
        rm.addEventListener("click", () => host.removeWidget(it.id));
        row.appendChild(rm);
        box.appendChild(row);
    });
    return box;
}

function renderBody() {
    if (!overlayEl) return;
    clearPreviews();
    const card = overlayEl.querySelector(".wc-card");
    card.innerHTML = "";

    card.appendChild(el("p", "wc-title", i18n.t("widgets.centerTitle", "编辑小组件")));

    const gallery = el("div", "wc-section");
    gallery.appendChild(el("p", "wc-section__title", i18n.t("widgets.gallery", "可用小组件")));
    const search = el("input", "wc-search");
    search.type = "search";
    search.placeholder = i18n.t("widgets.search", "搜索小组件");
    search.value = searchQuery;
    search.addEventListener("input", () => { searchQuery = search.value; renderGallery(); });
    gallery.appendChild(search);
    galleryEl = el("div", "wc-gallery");
    gallery.appendChild(galleryEl);
    card.appendChild(gallery);
    renderGallery();

    card.appendChild(buildLayoutSection(i18n.t("widgets.sectionCenter", "通知中心"), "center"));
    card.appendChild(buildLayoutSection(i18n.t("widgets.sectionDesktop", "桌面"), "desktop"));

    const foot = el("div", "wc-foot");
    const editBtn = el("button", `wc-foot__edit${host.isEditMode() ? " is-active" : ""}`,
        i18n.t("widgets.editMode", "编辑桌面小组件"));
    editBtn.type = "button";
    editBtn.addEventListener("click", () => {
        const on = host.setEditMode(!host.isEditMode());
        editBtn.classList.toggle("is-active", on);
    });
    const done = el("button", "wc-done", i18n.t("widgets.close", "完成"));
    done.type = "button";
    done.addEventListener("click", () => close());
    foot.append(editBtn, done);
    card.appendChild(foot);
}

function buildOverlay() {
    overlayEl = el("div", "wc-overlay");
    overlayEl.setAttribute("role", "dialog");
    overlayEl.setAttribute("aria-label", i18n.t("widgets.centerTitle", "编辑小组件"));
    overlayEl.style.cssText = `position:fixed;inset:0;z-index:${Z.MODAL};display:flex;align-items:center;justify-content:center;`;
    const backdrop = el("div", "wc-backdrop");
    backdrop.style.cssText = "position:absolute;inset:0;background:rgba(0,0,0,0.25);";
    overlayEl.appendChild(backdrop);
    const card = el("div", "wc-card");
    overlayEl.appendChild(card);
    globalThis.__surface?.apply?.(card, { role: 3 });
    backdrop.addEventListener("click", () => close());
    document.body.appendChild(overlayEl);
    overlayEl.addEventListener("widgets-editmode-change", () => renderBody());
    renderBody();
}

export function open() {
    if (overlayEl) { renderBody(); overlayEl.style.display = "flex"; return; }
    buildOverlay();
}

export function close() {
    clearPreviews();
    host.setEditMode(false);
    if (overlayEl) overlayEl.style.display = "none";
}

export function isOpen() {
    return Boolean(overlayEl) && overlayEl.style.display !== "none";
}

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) close();
});
document.addEventListener(REGISTRY_EVENT, () => {
    if (overlayEl && isOpen()) renderBody();
});
