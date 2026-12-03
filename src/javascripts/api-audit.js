/**
 * api-audit.js — Deskly API 越权拦截的集中审计面（内核专用）
 *
 * 为什么需要这一层：os-api.js 的 guard() 本来就会把「未声明权限 / 认不出调用者」
 * 的调用拒绝并写一行 warn，但 warn 散落在 console 里，既没有聚合视图，也不会让用户
 * 看见；system.patch 的动态权限分支同样各记各的。结果就是 calculator 那种
 * 「manifest.permissions 写 []，却调 windows.configure（需 window-style:self）」
 * 的漂移能长期潜伏 —— 运行时只是静静失败，没人汇总、没人升级。
 *
 * 这一层做三件事，且不重新实现任何能力：
 *  1. record()   把四条拒绝路径（no-caller / undeclared / denied / unimplemented）
 *                汇成一条环形账，同插件同权限 1 秒去重（避免 guard 与 ensurePermission
 *                各报一次），并派发内核事件 deskly-api-violation；
 *  2. checkGate() 在 guard 调 ensurePermission 之前先过一道系统级门禁：某插件在
 *                60 秒内累计 10 次「manifest 未声明」的调用，视为越权试探，
 *                本会话临时隔离 3 分钟（只挡 Deskly 门面，不碰插件自己的 DOM/存储）；
 *  3. 只读诊断面 globalThis.__apiAudit（与 __grants 同一条边界）：写入口只有模块导出，
 *    插件 import 本模块也拿不到 clear()/record()……它们不在导出面之外的全局上。
 *
 * 边界仍然要讲清楚：插件与内核同处一个 document，能直接 import 内核模块、碰
 * localStorage。这一层是「拦截 + 记账 + 升级提醒」，不是安全沙箱；真正的硬边界
 * 还是 MV3 的 script-src 'self'。与 dev/static-check.mjs 的 §7c 静态门禁合起来，
 * 才覆盖「运行时拦得住」与「提交前查得出」两侧。
 *
 * 模块顶层保持纯净（不碰 document / indexedDB），dev/static-check.mjs 在 Node 里
 * 会 import 依赖本模块的 api-grants.js。
 */

const CAP = 200;                 // 环形账上限：够看一次会话的越权轨迹，不无限吃内存
const UNDECLARED_LIMIT = 10;     // 60 秒内这么多次「未声明」调用 = 越权试探
const WINDOW_MS = 60_000;
const QUARANTINE_MS = 180_000;   // 临时隔离 3 分钟后自动恢复，避免一次误会永久封死
const DEDUPE_MS = 1_000;

const records = [];
const undeclaredHits = new Map(); // pluginId -> 时间戳数组
const quarantined = new Map();    // pluginId -> 隔离到期时刻（ms）

let lastKey = "";
let lastAt = 0;
let lastNotifiedAt = 0;

function clock() {
    return Date.now();
}

/** 通知走全局门面，不 import notification.js（避免把 DOM 依赖带进本模块）。 */
function notify(title, text, appId) {
    if (clock() - lastNotifiedAt < WINDOW_MS) return; // 全局节流：越权刷屏时别淹没用户
    lastNotifiedAt = clock();
    try {
        globalThis.__notify?.show({ appId: appId || "system", title, text, duration: 6000 });
    } catch {
        /* 通知模块未就绪 / 通知被系统设置关掉：账本照记，不阻断 */
    }
}

/**
 * 记一条拦截。返回落账的记录（被去重时返回上一条），便于调用方复用。
 * @param {{kind:string, pluginId?:string|null, permission?:string|null, reason?:string}} entry
 */
export function record(entry) {
    const t = clock();
    const kind = String(entry && entry.kind || "denied");
    const pluginId = typeof entry?.pluginId === "string" ? entry.pluginId : null;
    const permission = typeof entry?.permission === "string" ? entry.permission : null;
    const rec = Object.freeze({
        ts: t,
        kind,
        pluginId,
        permission,
        reason: typeof entry?.reason === "string" ? entry.reason : "",
    });

    // guard 与 ensurePermission 常会对同一次调用各记一笔；1 秒内同键合并。
    const key = `${kind}|${pluginId}|${permission}`;
    if (key === lastKey && t - lastAt < DEDUPE_MS) return rec;
    lastKey = key;
    lastAt = t;

    records.push(rec);
    if (records.length > CAP) records.shift();

    if (kind === "undeclared" && pluginId) {
        const hits = (undeclaredHits.get(pluginId) || []).filter((ts) => t - ts < WINDOW_MS);
        hits.push(t);
        undeclaredHits.set(pluginId, hits);
        if (hits.length >= UNDECLARED_LIMIT && !isQuarantined(pluginId)) {
            quarantined.set(pluginId, t + QUARANTINE_MS);
            notify("已临时拦截越权插件", `${pluginId} 短时间内反复调用未声明的能力，已暂停其系统能力 3 分钟。`, pluginId);
        } else if (hits.length === 1) {
            notify("插件越权已被拦截", `${pluginId} 调用了未在 manifest 声明的能力${permission ? `（${permission}）` : ""}。`, pluginId);
        }
    }

    try {
        if (typeof document !== "undefined") {
            document.dispatchEvent(new CustomEvent("deskly-api-violation", { detail: rec }));
        }
    } catch {
        /* 诊断事件失败不能反过来影响拦截本身 */
    }
    return rec;
}

/**
 * 系统级门禁：在 guard / system.patch 校验权限之前先问一句。
 * 只对「已判定越权试探」的插件返回 false；认不出调用者由 guard 自己处理（no-caller）。
 * @returns {{allowed:boolean, code?:string, reason?:string}}
 */
export function checkGate(pluginId) {
    if (typeof pluginId !== "string" || !pluginId) return { allowed: true };
    const until = quarantined.get(pluginId);
    if (!until) return { allowed: true };
    if (until <= clock()) {
        quarantined.delete(pluginId);
        undeclaredHits.delete(pluginId);
        return { allowed: true };
    }
    return {
        allowed: false,
        code: "QUARANTINED",
        reason: `因反复调用未声明的能力，${pluginId} 的系统能力已被临时拦截`,
    };
}

/** 供 guard / system.patch 记录动态权限分支的拒绝。 */
export function auditDeny(kind, caller, permission, reason) {
    return record({ kind, pluginId: caller || null, permission: permission || null, reason });
}

/** 只读快照（新→旧），诊断面板与系统设置都可取。 */
export function snapshot() {
    return records.slice().reverse();
}

/** 当前处于临时隔离的插件 [{pluginId, until}]。 */
export function quarantineSnapshot() {
    const t = clock();
    const out = [];
    for (const [pluginId, until] of quarantined) {
        if (until <= t) { quarantined.delete(pluginId); continue; }
        out.push({ pluginId, until });
    }
    return out;
}

/** 按插件聚合越权轨迹。 */
export function violationsByPlugin() {
    const out = {};
    for (const r of records) {
        const id = r.pluginId || "(unknown)";
        const row = out[id] || (out[id] = { total: 0, undeclared: 0, denied: 0, noCaller: 0, unimplemented: 0, quarantined: 0 });
        row.total++;
        const key = { undeclared: "undeclared", denied: "denied", "no-caller": "noCaller", unimplemented: "unimplemented", quarantined: "quarantined" }[r.kind];
        if (key) row[key]++;
    }
    return out;
}

/** 某插件是否正在隔离（诊断用）。 */
export function isQuarantined(pluginId) {
    const until = quarantined.get(pluginId);
    if (!until) return false;
    if (until <= clock()) { quarantined.delete(pluginId); return false; }
    return true;
}

/** 只由内核显式调用（模块导出，不放全局）。 */
export function clear() {
    records.length = 0;
    undeclaredHits.clear();
    quarantined.clear();
    lastKey = "";
    lastAt = 0;
}

// 全局只放只读诊断面：record / checkGate / clear 一旦全局可达，插件就能自己
// 消账或伪造门禁结果。与 __grants 保持同一条边界。
if (typeof window !== "undefined") {
    globalThis.__apiAudit = Object.freeze({
        snapshot, quarantineSnapshot, violationsByPlugin, isQuarantined,
    });
}
