/**
 * sidebar.js - 笔记列表（中间栏）
 *
 * 数据在 store，界面只做「筛选 -> 排序 -> 渲染」。列表项的类名（.note-item /
 * .note-title / .note-meta）是外部接口，脚本与样式都按它取。
 */

import { i18n } from '../../../src/javascripts/i18n.js';
import { createContextMenu } from '../../../src/javascripts/ui/contextMenu.js';
import { confirmBox } from './dialog.js';
import { formatListDate } from './dates.js';

function t(key, fallback) {
    return i18n.t('notepad.' + key, fallback); // i18n-dynamic-ok: 前缀包装器，键恒以 notepad. 开头且调用点全为字面量
}

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** 摘要：去掉 Markdown 标记，截断到 40 字 */
function excerpt(text) {
    const fence = String.fromCharCode(96).repeat(3);
    const plain = String(text || '')
        .split(fence).join(' ')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/[*_~>]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return plain.length > 40 ? plain.slice(0, 40) + '…' : plain;
}

export function initSidebar(el, { store, onSelect, onDelete, getFilter, getQuery }) {
    const listEl = el.querySelector('.note-list');
    const emptyEl = el.querySelector('.note-empty');

    /** 当前筛选下的可见笔记 */
    function visibleNotes() {
        const filter = (getFilter && getFilter()) || 'all';
        const now = Date.now();
        let list = store.notes.slice();
        const query = ((getQuery && getQuery()) || '').trim().toLowerCase();
        if (query) {
            list = list.filter((n) => {
                const hay = ((n.title || '') + ' ' + (n.content || '')).toLowerCase();
                return hay.indexOf(query) !== -1;
            });
        }
        if (filter === 'recent') {
            list = list.filter((n) => now - (n.updatedAt || 0) <= RECENT_MS);
        } else if (filter === 'untitled') {
            list = list.filter((n) => n.untitled || !n.title);
        } else if (filter === 'saved') {
            list = list.filter((n) => n.path);
        }
        return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    function render() {
        if (!listEl) return;
        listEl.innerHTML = '';
        const notes = visibleNotes();
        notes.forEach((note) => {
            const item = document.createElement('div');
            item.className = 'note-item' + (note.id === store.currentId ? ' active' : '');
            item.dataset.id = note.id;
            item.title = note.path || note.title;

            const title = document.createElement('span');
            title.className = 'note-title';
            title.textContent = note.title || t('untitled', '未命名');
            item.appendChild(title);

            const meta = document.createElement('span');
            meta.className = 'note-meta';
            const date = formatListDate(note.updatedAt);
            const brief = excerpt(note.content);
            meta.textContent = brief ? date + ' · ' + brief : date;
            item.appendChild(meta);

            listEl.appendChild(item);
        });
        if (emptyEl) emptyEl.hidden = notes.length > 0;
    }

    function onClick(e) {
        const item = e.target && e.target.closest ? e.target.closest('.note-item') : null;
        if (!item || !item.dataset.id) return;
        onSelect(item.dataset.id);
    }

    function onContextMenu(e) {
        const item = e.target && e.target.closest ? e.target.closest('.note-item') : null;
        if (!item || !item.dataset.id) return;
        e.preventDefault();
        const note = store.notes.find((n) => n.id === item.dataset.id);
        if (!note) return;
        createContextMenu(e.clientX, e.clientY, [
            { type: 'header', label: note.title || t('untitled', '未命名') },
            { type: 'separator' },
            {
                label: t('deleteTitle', '删除笔记'),
                action: () => {
                    confirmBox(t('deleteTitle', '删除笔记'), t('deleteConfirm', '确定删除「{title}」？').replace('{title}', note.title || t('untitled', '未命名')))
                        .then((ok) => {
                            if (ok) onDelete(note.id);
                        })
                        .catch(() => {});
                },
            },
        ]);
    }

    listEl.addEventListener('click', onClick);
    listEl.addEventListener('contextmenu', onContextMenu);

    const unsubscribes = [
        store.subscribe('notes-changed', render),
        store.subscribe('note-selected', render),
        store.subscribe('save-state-changed', render),
    ];

    render();

    return {
        render,
        visibleNotes,
        dispose: () => {
            listEl.removeEventListener('click', onClick);
            listEl.removeEventListener('contextmenu', onContextMenu);
            unsubscribes.forEach((off) => off());
        },
    };
}
