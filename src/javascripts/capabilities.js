/**
 * capabilities.js —— 能力探测层（重构建议 §4.3）
 *
 * 单一事实来源：控制中心与组件中心据此判断「某功能在当前浏览器环境是否真实可用」。
 * 设计约束（用户明确要求 m00115）：能力不存在时，调用方应「不渲染」，
 * 而不是画一张灰色的不可用占位卡、更不是画一个点了没反应的死按钮。
 *
 * 本层只回答「能力是否存在」，不负责渲染、不持有状态、不产生副作用。
 * 各能力对应的真实实现模块写在注释里，便于审查时核对。
 */

/** 可用能力清单（仅用于文档与调试面板列举，不参与渲染判定） */
export const CAPABILITY_IDS = [
    "stageManager",
    "lockScreen",
    "screenMirroring",
    "inPageMedia",
    "microphoneIndicator",
];

/**
 * 台前调度：wm/stage-manager.js 为本仓库内置模块，能力始终存在。
 * @returns {boolean}
 */
function stageManager() {
    return true;
}

/**
 * 锁定屏幕：lock.js 为本仓库内置模块，能力始终存在。
 * @returns {boolean}
 */
function lockScreen() {
    return true;
}

/**
 * 屏幕镜像：浏览器环境没有系统级屏幕镜像/隔空播放能力。
 * 固定返回 false —— 控制中心因此永不渲染该磁贴（C1：不显示没有的功能）。
 * @returns {boolean}
 */
function screenMirroring() {
    return false;
}

/**
 * 页面内媒体：存在处于播放中的 <audio>/<video> 时能力才成立。
 * 控制中心「正在播放」卡按此判定，绝无假曲目（G9）。
 * @returns {boolean}
 */
function inPageMedia() {
    if (typeof document === "undefined") return false;
    return Array.from(document.querySelectorAll("audio, video"))
        .some((m) => !m.paused && !m.ended && m.readyState > 0);
}

/**
 * 麦克风指示：浏览器暴露 getUserMedia 时才有真实占用可侦测。
 * @returns {boolean}
 */
function microphoneIndicator() {
    return !!(typeof navigator !== "undefined"
        && navigator.mediaDevices
        && typeof navigator.mediaDevices.getUserMedia === "function");
}

export const capabilities = {
    stageManager,
    lockScreen,
    screenMirroring,
    inPageMedia,
    microphoneIndicator,
};
