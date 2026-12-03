/**
 * mobile-landscape.js — 移动端方向处理（特调版：不再强制横屏）。
 * 历史版本会把竖屏 body 旋转 90° 强行横屏，触摸坐标与视觉坐标错位，
 * 现按移动端兼容方案移除旋转：竖屏就按竖屏布局渲染，由移动端特调模块
 * （mobile.js / dock/mobile-touch.js / launchpad/mobile-touch.js）接管触控。
 * 仍导出 isMobileDevice() 供其他模块复用。
 */

export function isMobileDevice() {
    const ua = navigator.userAgent || navigator.vendor || window.opera || "";
    return /android|iphone|ipod|blackberry|iemobile|opera mini|mobile|windows phone|phone|webos|kindle|tablet/i.test(ua.toLowerCase());
}

// 兼容旧引用方式（若有非模块脚本按全局函数调用）
if (typeof window !== "undefined") window.isMobileDevice = isMobileDevice;
