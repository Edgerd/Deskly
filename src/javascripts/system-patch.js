/**
 * system-patch.js — 系统组件补丁的可逆登记处（window.Deskly.system.patch 的落点）
 *
 * 不做直接 DOM 注入：MV3 的 CSP 禁止内联脚本、直接改 DOM 既不可审计又难回滚。
 * 这里只把补丁登记到仓库已经存在的两张注册表上，且每张补丁都带 owner 与 dispose，
 * apply/remove 成对、重复 apply 幂等报错，卸载插件时可精确回滚。
 *
 * v1 只开放两个有现成注册表支撑的目标：
 *   - finderbar → finderbar.js 的 registerFinderbarIcon / unregisterFinderbarIcon
 *   - menu      → window.__menuActions 菜单命令注册表（ui/menuCommands.js 按名分发）
 * dock / desktop / wallpaper 暂无安全方案，维持未开放（os-api 返回 UNIMPLEMENTED）。
 */

import { registerFinderbarIcon, unregisterFinderbarIcon } from "./finderbar.js";

/** 已开放的补丁目标。新增目标前必须有对应的可逆注册表，不许直接改 DOM。 */
const OPEN_TARGETS = new Set(["finderbar", "menu"]);

/** key -> { key, target, ownerId, id, dispose } */
const patches = new Map();

const keyOf = (ownerId, id) => `${ownerId}:${id}`;

/**
 * 登记一条补丁。返回信封，不抛错（由 os-api 的 guard 再包一层统一信封）。
 * @param {string} target 补丁目标（finderbar / menu）
 * @param {object} patch { id, ...目标特有字段 }
 * @param {string} ownerId 调用者插件 id（用于命名空间隔离与归属回滚）
 */
function apply(target, patch, ownerId) {
    if (!OPEN_TARGETS.has(target)) {
        return { ok: false, code: "UNIMPLEMENTED", reason: `系统补丁 ${target} 尚未开放` };
    }
    if (!patch || typeof patch !== "object" || typeof patch.id !== "string" || !patch.id) {
        return { ok: false, code: "INVALID_ARG", reason: "补丁需要非空 id" };
    }
    const key = keyOf(ownerId, patch.id);
    if (patches.has(key)) {
        return { ok: false, code: "INVALID_ARG", reason: "补丁 id 已存在（请先 remove）" };
    }

    if (target === "finderbar") {
        if (typeof patch.icon !== "string" || !patch.icon) {
            return { ok: false, code: "INVALID_ARG", reason: "顶栏图标补丁需要 icon（路径 / DataURL / <svg>）" };
        }
        const onClick = typeof patch.onClick === "function" ? patch.onClick : () => { };
        const ok = registerFinderbarIcon({
            id: key,
            icon: patch.icon,
            onClick,
            order: Number.isFinite(patch.order) ? patch.order : 0,
        });
        if (!ok) return { ok: false, code: "INVALID_ARG", reason: "顶栏图标补丁参数不合法" };
        patches.set(key, {
            key, target, ownerId, id: patch.id,
            dispose: () => unregisterFinderbarIcon(key),
        });
    } else {
        // menu：登记一个可被 ui/menuCommands.js 分发的命名命令。
        const handler = typeof patch.cmd === "function" ? patch.cmd
            : (typeof patch.action === "function" ? patch.action : null);
        if (!handler) return { ok: false, code: "INVALID_ARG", reason: "菜单补丁需要 cmd 函数" };
        if (!window.__menuActions) window.__menuActions = {};
        window.__menuActions[key] = handler;
        patches.set(key, {
            key, target, ownerId, id: patch.id,
            dispose: () => { if (window.__menuActions) delete window.__menuActions[key]; },
        });
    }
    return { ok: true, value: { key, target } };
}

/**
 * 回滚一条补丁。只允许 owner 回滚自己的补丁（归属校验在 os-api 再做一次，
 * 这里用 ownerId 比对作为第二道闸，防止拿到 key 猜到别人的补丁）。
 */
function remove(target, id, ownerId) {
    const key = keyOf(ownerId, String(id));
    const entry = patches.get(key);
    if (!entry) return { ok: false, code: "NOT_FOUND", reason: "补丁不存在" };
    if (entry.target !== target) {
        return { ok: false, code: "INVALID_ARG", reason: "补丁类型不匹配" };
    }
    if (entry.ownerId !== ownerId) {
        return { ok: false, code: "DENIED", reason: "只能回滚自己的补丁" };
    }
    entry.dispose();
    patches.delete(key);
    return { ok: true, value: { key, removed: true } };
}

/** 当前登记的补丁（不传 ownerId 返回全部，仅用于内核自省）。 */
function list(ownerId) {
    return [...patches.values()]
        .filter((p) => !ownerId || p.ownerId === ownerId)
        .map((p) => ({ id: p.id, key: p.key, target: p.target, ownerId: p.ownerId }));
}

export const SystemPatch = Object.freeze({ apply, remove, list, OPEN_TARGETS });
