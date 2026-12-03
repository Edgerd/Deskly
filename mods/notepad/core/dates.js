/**
 * dates.js — 日期格式化（备忘录式列表日期与顶部日期戳）
 * 语言跟随当前界面语言（i18n.getLanguage()），「cat」无对应区域，回退英文。
 */

import { i18n } from '../../../src/javascripts/i18n.js';

/** 有效区域标签：萌猫语言没有 Intl 区域定义，回退英文 */
export function localeTag() {
    const lang = i18n.getLanguage();
    return lang === 'cat' ? 'en' : lang;
}

function fmt(ts, options) {
    try {
        return new Intl.DateTimeFormat(localeTag(), options).format(new Date(ts));
    } catch (err) {
        console.warn('[notepad] 日期格式化失败：', err);
        return '';
    }
}

function isSameDay(a, b) {
    return a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
}

/** 列表里的日期：今天显示时分，今年显示月日，更早显示年月日 */
export function formatListDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    if (isSameDay(d, now)) {
        return fmt(ts, { hour: '2-digit', minute: '2-digit' });
    }
    if (d.getFullYear() === now.getFullYear()) {
        return fmt(ts, { month: 'numeric', day: 'numeric' });
    }
    return fmt(ts, { year: 'numeric', month: 'numeric', day: 'numeric' });
}

/** 顶部日期戳：完整日期 + 时分 */
export function formatDateStamp(ts) {
    if (!ts) return '';
    return fmt(ts, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}
