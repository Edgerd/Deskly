/**
 * ppt-play.js — 动画播放层（P2）
 *
 * 目标：「动画能正常显示和播放」。
 *
 * 现状与难点：
 *   - vendored pptx-browser 能把 <p:timing> 解析成步骤表（parseAnimations），
 *     也能算出每个形状在某时刻的变换状态（computeShapeState）与合成方式
 *     （compositeShape）；但它自己的 PptxPlayer 明确承认逐形状合成没实现
 *     （"_composite" 里写着 "production renderer would need shape bboxes"）。
 *   - 所以形状矩形必须由我们提供——这正是 ppt-geometry.js 的 extractShapeBoxes
 *     的用处。
 *
 * 这一层做的事：
 *   ① 备场：把一页渲染成「底图 + 可动形状」两份；
 *      底图 = 整页渲染但**跳过所有参与动画的形状**（它们稍后单独合成）；
 *      可动形状 = 每个动画目标单独渲染并裁到自己的矩形。
 *   ② 放帧：按时间轴算出每个形状此刻的状态，用 compositeShape 贴回底图。
 *
 * 罕见效果按用户的选择（保留为主 + 常见效果可播放）静默降级成淡入，不报错。
 */

import { buildTimeline, normalizeEffect, animatedShapeIds } from "./ppt-anim.js";

/** 建一块离屏画布（有 OffscreenCanvas 用它，否则退回普通 canvas 元素） */
function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
}

// vendored 动画计算函数（按需加载）
let _computeShapeState = null;
let _compositeShape = null;

/**
 * 确保 vendored 的动画计算函数已加载。
 * @returns {Promise<void>}
 */
export async function ensureAnimFns() {
    if (_computeShapeState && _compositeShape) return;
    const mod = await import("./vendor/pptx-browser/src/animation.js");
    _computeShapeState = mod.computeShapeState;
    _compositeShape = mod.compositeShape;
}

/**
 * 算出一个形状在某一时刻该是什么状态。
 *
 * @param {object} step 动画步骤
 * @param {number} progress 0..1
 * @param {number} w 形状宽（像素）
 * @param {number} h 形状高（像素）
 * @returns {object} computeShapeState 的返回值
 */
export function stateAt(step, progress, w, h) {
    if (!_computeShapeState) {
        // 同步兜底：极端情况下（未 await ensureAnimFns）给一个保守的淡入
        return {
            opacity: Math.max(0, Math.min(1, progress)),
            tx: 0, ty: 0, scaleX: 1, scaleY: 1,
            clipProgress: 1, clipDir: "none", spin: 0,
        };
    }
    const step2 = { ...step, effect: normalizeEffect(step.effect) };
    return _computeShapeState(step2, progress, w, h);
}

/**
 * 把一页准备好成可播放的形式。
 *
 * @param {object} renderer pptx-browser 的 PptxRenderer 实例
 * @param {number} slideIndex 页序号（0 起）
 * @param {HTMLCanvasElement} canvas 主画布（放帧时写到这里）
 * @param {number} [width] 渲染宽度
 * @param {object} [opts]
 * @param {Set<string>|string[]} [opts.overlayIds] 由 DOM 接管的文字形状 id（不画进底图）
 * @returns {Promise<{timeline:object,hasAnimation:boolean,base:HTMLCanvasElement,shapes:Map<string,object>,width:number,height:number,steps:Array}>}
 */
export async function prepareSlide(renderer, slideIndex, canvas, width, opts = {}) {
    const empty = {
        timeline: { groups: [], hasAnimation: false },
        hasAnimation: false,
        base: null,
        shapes: new Map(),
        width: canvas ? canvas.width : 0,
        height: canvas ? canvas.height : 0,
        steps: [],
    };
    if (!renderer || !canvas) return empty;

    const steps = renderer.getAnimations(slideIndex) || [];
    const timeline = buildTimeline(steps);
    const animIds = animatedShapeIds(steps);

    const { renderSlideCanvas, renderShapeCanvas } = await import("./ppt-canvas.js");

    const skip = new Set();
    for (const id of opts.overlayIds || []) skip.add(String(id));
    for (const id of animIds) skip.add(String(id));

    // 底图画到离屏画布上（不能画到主画布——主画布放帧时会被清空重画）
    const base = makeCanvas(canvas.width || width || 1280, canvas.height || 1);
    const info = await renderSlideCanvas(renderer, slideIndex, base, width, { skipShapeIds: skip });
    // 主画布的像素尺寸必须与底图一致，放帧时才能 1:1 贴回
    if (canvas.width !== info.width || canvas.height !== info.height) {
        canvas.width = info.width;
        canvas.height = info.height;
    }

    if (!animIds.length) {
        // 没有动画：把底图直接贴到主画布上（放映层据此显示完整画面）
        const ctx = canvas.getContext("2d");
        if (ctx) ctx.drawImage(base, 0, 0);
        return {
            timeline,
            hasAnimation: false,
            base,
            shapes: new Map(),
            width: info.width,
            height: info.height,
            steps,
        };
    }

    const { extractShapeBoxes } = await import("./ppt-geometry.js");

    // 有动画时也要先把底图贴上去（动画目标此时还没出现），
    // 否则第一次点击之前放映页是空白的。
    {
        const ctx = canvas.getContext("2d");
        if (ctx) ctx.drawImage(base, 0, 0);
    }

    // 形状矩形（EMU）
    const boxes = await extractShapeBoxes(renderer, slideIndex);
    const boxById = new Map();
    for (const b of boxes) boxById.set(String(b.id), b);

    // 逐个动画目标：单独渲染并裁到自己的矩形
    const shapes = new Map();
    const scale = info.width / (renderer.slideSize ? renderer.slideSize.cx : 9144000);
    for (const id of animIds) {
        const box = boxById.get(String(id));
        if (!box || box.x == null || box.w == null || box.w <= 0 || box.h == null || box.h <= 0) continue;
        const tmp = makeCanvas(info.width, info.height);
        try {
            await renderShapeCanvas(renderer, slideIndex, id, tmp, width);
        } catch (err) {
            console.warn("[ppt-play] 形状渲染失败：", id, err);
            continue;
        }
        const sx = Math.round(box.x * scale);
        const sy = Math.round(box.y * scale);
        const sw = Math.max(1, Math.round(box.w * scale));
        const sh = Math.max(1, Math.round(box.h * scale));
        const crop = makeCanvas(sw, sh);
        const cctx = crop.getContext("2d");
        if (!cctx) continue;
        try {
            cctx.drawImage(tmp, sx, sy, sw, sh, 0, 0, sw, sh);
        } catch (err) {
            console.warn("[ppt-play] 形状裁剪失败：", id, err);
            continue;
        }
        shapes.set(String(id), { canvas: crop, x: sx, y: sy, w: sw, h: sh });
    }

    return {
        timeline,
        hasAnimation: timeline.hasAnimation && shapes.size > 0,
        base,
        shapes,
        width: info.width,
        height: info.height,
        steps,
    };
}

/**
 * 放一帧：把当前时刻的画面合成到主画布上。
 *
 * @param {HTMLCanvasElement} canvas 主画布
 * @param {object} prep prepareSlide 的结果
 * @param {number} groupIndex 当前点击组序号
 * @param {number} elapsed 该组内已过的毫秒
 * @returns {boolean} 是否画出了内容
 */
export function drawFrame(canvas, prep, groupIndex, elapsed) {
    if (!canvas || !prep || !prep.hasAnimation) return false;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (prep.base) ctx.drawImage(prep.base, 0, 0);

    const groups = prep.timeline.groups || [];
    for (const [id, shape] of prep.shapes) {
        // 找这个形状对应的步骤与所在组
        let step = null;
        let inGroup = -1;
        for (let gi = 0; gi < groups.length; gi++) {
            const found = groups[gi].steps.find((s) => String(s.shapeId) === String(id));
            if (found) { step = found; inGroup = gi; break; }
        }
        if (!step) continue;

        let progress;
        if (inGroup < groupIndex) {
            // 已播完的组：入场停在最终态；出场已经消失
            progress = 1;
        } else if (inGroup > groupIndex) {
            // 还没播到：入场形状保持隐藏，其余保持常态
            progress = step.type === "entrance" ? 0 : 0;
        } else {
            const dur = Math.max(1, step.duration || 500);
            const delay = Math.max(0, step.delay || 0);
            progress = Math.max(0, Math.min(1, (elapsed - delay) / dur));
        }

        if (step.type === "exit") {
            // 出场 = 入场反向；progress 到 1 时形状完全消失
            const exitState = stateAt({ ...step, type: "entrance" }, 1 - progress, shape.w, shape.h);
            if (exitState.opacity <= 0.01) continue;
            if (_compositeShape) {
                _compositeShape(ctx, shape.canvas, exitState,
                    shape.x + shape.w / 2, shape.y + shape.h / 2, shape.w, shape.h);
            }
            continue;
        }

        const state = stateAt(step, progress, shape.w, shape.h);
        if (state.opacity <= 0.01) continue;
        if (_compositeShape) {
            _compositeShape(ctx, shape.canvas, state,
                shape.x + shape.w / 2, shape.y + shape.h / 2, shape.w, shape.h);
        }
    }
    return true;
}

/**
 * 播放一个点击组（放映时「一次点击放一段动画」用得上）。
 *
 * @param {HTMLCanvasElement} canvas 主画布
 * @param {object} prep prepareSlide 的结果
 * @param {number} groupIndex 点击组序号
 * @param {object} [opts]
 * @param {Function} [opts.onDone] 该组播完回调
 * @returns {{cancel:Function}|null}
 */
export function playGroup(canvas, prep, groupIndex, opts = {}) {
    if (!canvas || !prep || !prep.hasAnimation) return null;
    const groups = prep.timeline.groups || [];
    const group = groups[groupIndex];
    if (!group) return null;

    let raf = 0;
    let stopped = false;
    let elapsed = 0;
    let last = 0;

    const finish = () => {
        if (stopped) return;
        stopped = true;
        cancelAnimationFrame(raf);
        if (opts.onDone) opts.onDone();
    };

    const frame = (ts) => {
        if (stopped) return;
        if (!last) last = ts;
        elapsed += ts - last;
        last = ts;
        drawFrame(canvas, prep, groupIndex, elapsed);
        if (elapsed >= group.totalDuration) { finish(); return; }
        raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return {
        cancel: () => {
            stopped = true;
            cancelAnimationFrame(raf);
        },
    };
}

/**
 * 启动一次动画播放：按点击组依次播放，组内按时间推进。
 *
 * @param {HTMLCanvasElement} canvas 主画布
 * @param {object} prep prepareSlide 的结果
 * @param {number} [startGroup] 起始组序号
 * @param {object} [opts]
 * @param {Function} [opts.onDone] 播完回调
 * @param {Function} [opts.onGroupStart] 每组开始回调（参数：组序号）
 * @returns {{stop:Function,cancel:Function}|null}
 */
export function playTimeline(canvas, prep, startGroup = 0, opts = {}) {
    if (!canvas || !prep || !prep.hasAnimation) return null;
    const groups = prep.timeline.groups || [];
    if (!groups.length) return null;

    let groupIndex = Math.max(0, startGroup);
    let elapsed = 0;
    let last = 0;
    let raf = 0;
    let stopped = false;
    let announced = -1;

    const finish = () => {
        if (stopped) return;
        stopped = true;
        cancelAnimationFrame(raf);
        if (opts.onDone) opts.onDone();
    };

    const frame = (ts) => {
        if (stopped) return;
        if (!last) last = ts;
        const dt = ts - last;
        last = ts;
        elapsed += dt;
        const group = groups[groupIndex];
        if (!group) { finish(); return; }
        if (announced !== groupIndex) {
            announced = groupIndex;
            if (opts.onGroupStart) opts.onGroupStart(groupIndex);
        }
        drawFrame(canvas, prep, groupIndex, elapsed);
        if (elapsed >= group.totalDuration) {
            groupIndex++;
            elapsed = 0;
            if (groupIndex >= groups.length) { finish(); return; }
        }
        raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return {
        stop: finish,
        cancel: () => { stopped = true; cancelAnimationFrame(raf); },
    };
}
