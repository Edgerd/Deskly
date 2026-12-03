/**
 * folder-sidebar.js - 侧栏文件夹分组（第一栏）
 *
 * 持有筛选态：中间栏列表通过 getFilter() 读取当前筛选，筛选变化时回调 onFilterChange。
 * 图标统一走 src/javascripts/ui/phosphor-icons.js（16px、currentColor）。
 */

import { i18n } from '../../../src/javascripts/i18n.js';
import { iconEl } from '../../../src/javascripts/ui/phosphor-icons.js';

function t(key, fallback) {
    return i18n.t('notepad.' + key, fallback); // i18n-dynamic-ok: 前缀包装器，键恒以 notepad. 开头且调用点全为字面量
}

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** 四个分组：全部 / 最近编辑 / 未命名 / 已保存 */
const FOLDERS = [
    { key: 'all', label: 'foldersAll', fallback: '全部备忘录', icon: 'notebook' },
    { key: 'recent', label: 'foldersRecent', fallback: '最近编辑', icon: 'clock' },
    { key: 'untitled', label: 'foldersUntitled', fallback: '未命名', icon: 'file' },
    { key: 'saved', label: 'foldersSaved', fallback: '已保存', icon: 'floppy-disk' },
];

/** 每个分组里的条数 */
function countOf(store, key) {
    const now = Date.now();
    if (key === 'recent') {
        return store.notes.filter((n) => now - (n.updatedAt || 0) <= RECENT_MS).length;
    }
    if (key === 'untitled') {
        return store.notes.filter((n) => n.untitled || !n.title).length;
    }
    if (key === 'saved') {
        return store.notes.filter((n) => n.path).length;
    }
    return store.notes.length;
}

export function initFolderSidebar(el, { store, onFilterChange }) {
    const listEl = el && el.querySelector('.np-folder-list');
    let current = 'all';

    function render() {
        if (!listEl) return;
        listEl.innerHTML = '';
        FOLDERS.forEach((folder) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'np-folder' + (folder.key === current ? ' active' : '');
            btn.dataset.folder = folder.key;

            const icon = iconEl(folder.icon, { size: 16 });
            if (icon) btn.appendChild(icon);

            const label = document.createElement('span');
            label.className = 'np-folder__label';
            label.textContent = t(folder.label, folder.fallback);
            btn.appendChild(label);

            const count = document.createElement('span');
            count.className = 'np-folder__count';
            count.textContent = String(countOf(store, folder.key));
            btn.appendChild(count);

            listEl.appendChild(btn);
        });
    }

    function onClick(e) {
        const btn = e.target && e.target.closest ? e.target.closest('.np-folder') : null;
        if (!btn || !btn.dataset.folder) return;
        current = btn.dataset.folder;
        render();
        if (onFilterChange) onFilterChange(current);
    }

    if (listEl) listEl.addEventListener('click', onClick);

    const unsubscribes = [
        store.subscribe('notes-changed', render),
        store.subscribe('note-selected', render),
        store.subscribe('save-state-changed', render),
    ];

    render();

    return {
        getFilter: () => current,
        render,
        dispose: () => {
            if (listEl) listEl.removeEventListener('click', onClick);
            unsubscribes.forEach((off) => off());
        },
    };
}
