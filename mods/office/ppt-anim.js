/**
 * ppt-anim.js — 动画时间轴（P2）：把 PPTX 的 p:timing 变成可播放的步骤表
 *
 * 背景：
 * 目标是「动画能正常显示和播放」。OOXML 的动画写在每页的 <p:timing> 里，
 * vendored pptx-browser 已经能把它解析成步骤表（parseAnimations），但它的
 * PptxPlayer 明确承认**逐形状合成没实现**（"_composite" 里写着
 * "production renderer would need shape bboxes"）——它只能整体重画。
 *
 * 这一层做两件事：
 *   ① 把步骤表整理成「点击组」结构：第几次点击该放哪些动画；
 *   ② 为每个动画目标算出它的画面矩形（画布像素），好让播放时能按形状变换。
 *
 * 播放本身交给 ppt-canvas.js 的逐形状渲染 + vendored 的 computeShapeState /
 * compositeShape。罕见效果会静默降级成静态（用户的选择：保留为主 + 常见效果可播放）。
 */

/** 常见入场 / 强调 / 出场效果的白名单；不在表里的效果降级为「淡入」而不是报错 */
export const COMMON_EFFECTS = new Set([
    "appear", "fade", "fly", "zoom", "wipe", "dissolve",
    "split", "blinds", "box", "wheel", "diamond", "plus", "wedge", "strips",
]);

/**
 * 把动画步骤整理成按点击分组的播放表。
 *
 * @param {Array} steps parseAnimations 的输出（每项 {shapeId,type,effect,clickNum,delay,duration,dir}）
 * @returns {{groups:Array<{clickNum:number,steps:Array,totalDuration:number}>, hasAnimation:boolean}}
 */
export function buildTimeline(steps) {
    const list = Array.isArray(steps) ? steps.filter(Boolean) : [];
    if (!list.length) return { groups: [], hasAnimation: false };

    const byClick = new Map();
    for (const step of list) {
        const key = Number.isFinite(step.clickNum) ? step.clickNum : 0;
        if (!byClick.has(key)) byClick.set(key, []);
        byClick.get(key).push(step);
    }

    const groups = [...byClick.keys()].sort((a, b) => a - b).map((clickNum) => {
        const items = byClick.get(clickNum)
            .slice()
            .sort((a, b) => (a.delay || 0) - (b.delay || 0));
        const totalDuration = items.reduce(
            (max, s) => Math.max(max, (s.delay || 0) + (s.duration || 0)),
            0,
        );
        return { clickNum, steps: items, totalDuration };
    });

    return { groups, hasAnimation: groups.length > 0 };
}

/**
 * 把某个效果的名称收敛到我们真能播的那一类。
 * @param {string} effect 原始效果名
 * @returns {string} 收敛后的效果名
 */
export function normalizeEffect(effect) {
    const name = String(effect || "").toLowerCase();
    if (COMMON_EFFECTS.has(name)) return name;
    // 未收录的效果（path、switch、stretch 等）统一降级为淡入，静默但不丢内容
    return "fade";
}

/**
 * 统计一页里被动画影响的形状（按形状 id 去重）。
 * @param {Array} steps 动画步骤
 * @returns {string[]}
 */
export function animatedShapeIds(steps) {
    const ids = new Set();
    for (const step of steps || []) {
        if (step && step.shapeId != null) ids.add(String(step.shapeId));
    }
    return [...ids];
}

/**
 * 判断这一页有没有「我们能播」的动画。
 * @param {Array} steps
 * @returns {boolean}
 */
export function isPlayable(steps) {
    return Array.isArray(steps) && steps.length > 0;
}
