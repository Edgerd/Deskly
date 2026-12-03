import { iconEl, ICON_SIZE } from '../../../src/javascripts/ui/phosphor-icons.js';

/** 工具条图标：类名 -> 图标名 */
const TOOLBAR_ICONS = [
    ['.btn-menu', 'list'],
    ['.btn-sidebar-toggle', 'sidebar-simple'],
    ['.btn-search', 'magnifying-glass'],
    ['.tab-new', 'plus'],
    ['.btn-search-prev', 'caret-up'],
    ['.btn-search-next', 'caret-down'],
    ['.btn-search-close', 'x'],
    ['.np-sidebtn__icon', 'note-pencil'],
];

/** 视图切换：data-view -> 图标名 */
const VIEW_ICONS = {
    wysiwyg: 'note',
    split: 'columns',
    source: 'code',
};

/** 格式按钮：类名 -> 图标名 */
const FORMAT_ICONS = [
    ['.btn-heading[data-level="1"]', 'text-h-one'],
    ['.btn-heading[data-level="2"]', 'text-h-two'],
    ['.btn-heading[data-level="3"]', 'text-h-three'],
    ['.btn-bold', 'text-b'],
    ['.btn-italic', 'text-italic'],
    ['.btn-strike', 'text-strikethrough'],
    ['.btn-code', 'code'],
    ['.btn-quote', 'quotes'],
    ['.btn-ul', 'list-bullets'],
    ['.btn-ol', 'list-numbers'],
    ['.btn-link', 'link'],
    ['.btn-image', 'image'],
    ['.btn-hr', 'minus'],
    ['.btn-table', 'table'],
];

/** 把图标塞进按钮：已有子节点就跳过，避免重复注入 */
function fill(btn, name, size) {
    if (!btn || btn.childElementCount > 0) return;
    const el = iconEl(name, { size });
    if (el) btn.appendChild(el);
}

/**
 * 一次性给所有空图标按钮注入图标。
 * @param {HTMLElement} root 窗口根
 * @returns {void}
 */
export function injectIcons(root) {
    TOOLBAR_ICONS.forEach(([sel, name]) => {
        root.querySelectorAll(sel).forEach((btn) => fill(btn, name, ICON_SIZE.toolbar));
    });
    root.querySelectorAll('.btn-view').forEach((btn) => {
        const name = VIEW_ICONS[btn.dataset.view];
        if (name) fill(btn, name, ICON_SIZE.inline);
    });
    FORMAT_ICONS.forEach(([sel, name]) => {
        root.querySelectorAll(sel).forEach((btn) => fill(btn, name, ICON_SIZE.inline));
    });
}
