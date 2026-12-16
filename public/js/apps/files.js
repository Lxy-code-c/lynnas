import { api } from '../api.js';
import {
  confirmDialog,
  esc,
  fileGlyph,
  formatDate,
  formatSize,
  icon,
  kindOf,
  modal,
  toast,
} from '../ui.js';

const VIEW_KEY = 'lynnas-files-view';
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss',
  '.html', '.htm', '.xml', '.yml', '.yaml', '.toml', '.ini', '.conf', '.sh', '.bash', '.py', '.go',
  '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.sql', '.log', '.csv', '.srt', '.ass', '.gitignore',
]);
const isTextFile = (name = '') => {
  const lower = String(name).toLowerCase();
  const dot = lower.lastIndexOf('.');
  return dot >= 0 && TEXT_EXT.has(lower.slice(dot));
};

export default function renderFiles(body, ctx) {
  const state = {
    path: '/',
    mode: 'browse',
    items: [],
    query: '',
    searchType: '',
    trash: [],
    favorites: new Set(),
    selected: new Set(),
    loading: false,
    alive: true,
    history: ['/'],
    cursor: 0,
    sort: { key: 'name', dir: 1 },
  };

  body.innerHTML = `
    <div class="files-app">
      <aside class="files-side">
        <p class="side-title">我的文件</p>
        <button type="button" class="side-item is-active" data-jump="/">
          <span class="glyph glyph-folder" style="--glyph-size:20px">${icon('disk', 12)}</span><span>存储空间</span>
        </button>
        <div class="side-tree" data-tree></div>
        <p class="side-title side-title-gap">其他</p>
        <button type="button" class="side-item" data-recent-files>${icon('clock', 15)}<span>最近</span></button>
        <button type="button" class="side-item" data-favorites>${icon('star', 15)}<span>收藏</span></button>
        <button type="button" class="side-item" data-snapshots>${icon('clock', 15)}<span>快照</span></button>
        <button type="button" class="side-item" data-sharelist>${icon('network', 15)}<span>分享</span></button>
        <button type="button" class="side-item" data-trash>${icon('trash', 15)}<span>回收站</span></button>
        <div class="side-usage" data-usage>
          <p class="side-title">存储空间</p>
          <div class="meter"><span style="width:0%"></span></div>
          <p class="side-note">读取中…</p>
        </div>
      </aside>
      <div class="files-main">
        <div class="files-mobile-nav">
        <button type="button" class="is-active" data-mnav="browse">我的文件</button>
        <button type="button" data-mnav="recent">最近</button>
        <button type="button" data-mnav="fav">收藏</button>
        <button type="button" data-mnav="snap">快照</button>
        <button type="button" data-mnav="share">分享</button>
        <button type="button" data-mnav="trash">回收站</button>
      </div>
      <div class="files-toolbar">
          <button type="button" class="icon-btn" data-back title="后退">${icon('chevronLeft', 16)}</button>
          <button type="button" class="icon-btn" data-forward title="前进">${icon('chevronRight', 16)}</button>
          <button type="button" class="icon-btn" data-refresh title="刷新">${icon('refresh', 16)}</button>
          <div class="crumb-pill" data-crumb></div>
          <label class="files-search">
            ${icon('search', 14)}
            <input data-search placeholder="搜索当前文件夹，回车搜索全盘" />
          </label>
          <select class="files-search-type" data-search-type title="按类型筛选">
            <option value="">全部类型</option>
            <option value="folder">文件夹</option>
            <option value="image">图片</option>
            <option value="video">视频</option>
            <option value="audio">音频</option>
            <option value="doc">文档</option>
            <option value="archive">压缩包</option>
            <option value="other">其他</option>
          </select>
          <button type="button" class="btn btn-ghost" data-new-folder>${icon('folderPlus', 15)}新建文件夹</button>
          <button type="button" class="icon-btn" data-upload-folder title="上传文件夹">${icon('folderPlus', 16)}</button>
          <button type="button" class="btn btn-primary" data-upload>${icon('upload', 15)}上传</button>
          <input type="file" multiple hidden data-file-input />
          <input type="file" multiple webkitdirectory hidden data-folder-input />
        </div>
        <div class="files-selection" data-selection hidden>
          <span data-selected-count>已选 0 项</span>
          <button type="button" class="btn btn-ghost" data-download-selected>${icon('download', 14)}打包下载</button>
          <button type="button" class="btn btn-ghost" data-move-selected>${icon('folder', 14)}移动</button>
          <button type="button" class="btn btn-ghost is-danger" data-delete-selected>${icon('trash', 14)}删除</button>
          <button type="button" class="btn btn-ghost" data-clear-selected>取消选择</button>
        </div>
        <div class="files-body" data-body>
          <div class="empty"><p>读取中…</p></div>
        </div>
      </div>
    </div>`;

  const $ = (selector) => body.querySelector(selector);
  const content = $('[data-body]');
  const fileInput = $('[data-file-input]');
  const folderInput = $('[data-folder-input]');
  const searchInput = $('[data-search]');
  const selectionBar = $('[data-selection]');

  paintSide();
  refreshFavorites();
  load('/');

  async function paintSide() {
    try {
      const data = await api.get('/api/system/storage');
      const v = data.volume;
      const usage = $('[data-usage] .meter span');
      if (usage) usage.style.width = `${Math.min(100, v.usage)}%`;
      const note = $('[data-usage] .side-note');
      if (note) note.textContent = `已用 ${formatSize(v.used)} / 共 ${formatSize(v.total)}`;
    } catch {
      const note = $('[data-usage] .side-note');
      if (note) note.textContent = '容量读取失败';
    }
    try {
      const root = await api.get('/api/files?path=/');
      const folders = root.items.filter((item) => item.kind === 'folder');
      $('[data-tree]').innerHTML = folders
        .map(
          (folder) => `<button type="button" class="side-item side-sub" data-jump="${esc(folder.path)}">
            ${icon('folder', 14)}<span>${esc(folder.name)}</span></button>`
        )
        .join('');
      bindJumps();
    } catch {
      /* 树只是快捷入口 */
    }
  }

  function bindJumps() {
    body.querySelectorAll('[data-jump]').forEach((button) => {
      if (button.dataset.bound) return;
      button.dataset.bound = '1';
      button.addEventListener('click', () => {
        state.mode = 'browse';
        pushHistory(button.dataset.jump);
        load(button.dataset.jump);
      });
    });
  }
  bindJumps();

  function markSide() {
    body.querySelectorAll('[data-jump]').forEach((button) => {
      button.classList.toggle('is-active', state.mode === 'browse' && button.dataset.jump === state.path);
    });
    $('[data-trash]').classList.toggle('is-active', state.mode === 'trash');
    $('[data-snapshots]').classList.toggle('is-active', state.mode === 'snap');
    $('[data-favorites]').classList.toggle('is-active', state.mode === 'fav');
    $('[data-recent-files]').classList.toggle('is-active', state.mode === 'recent');
    $('[data-sharelist]').classList.toggle('is-active', state.mode === 'share');
    body.querySelector('.files-app').classList.toggle('is-special', !['browse', 'search'].includes(state.mode));
    body.querySelector('.files-app').classList.toggle('is-search', state.mode === 'search');
    const typeSelect = $('[data-search-type]');
    if (typeSelect) typeSelect.classList.toggle('is-hidden', state.mode !== 'search');
    body.querySelectorAll('[data-mnav]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.mnav === state.mode || (state.mode === 'browse' && button.dataset.mnav === 'browse'));
    });
  }

  function pushHistory(path) {
    if (state.history[state.cursor] === path) return;
    state.history = state.history.slice(0, state.cursor + 1).concat(path);
    state.cursor = state.history.length - 1;
  }

  function paintCrumb() {
    if (state.mode === 'trash') {
      $('[data-crumb]').innerHTML = `<button type="button" class="crumb-current">${icon('trash', 13)}回收站</button>`;
      return;
    }
    if (state.mode === 'snap') {
      $('[data-crumb]').innerHTML = `<button type="button" class="crumb-current">${icon('clock', 13)}快照</button>`;
      return;
    }
    if (state.mode === 'share') {
      $('[data-crumb]').innerHTML = `<button type="button" class="crumb-current">${icon('network', 13)}分享</button>`;
      return;
    }
    if (state.mode === 'fav') {
      $('[data-crumb]').innerHTML = `<button type="button" class="crumb-current">${icon('star', 13)}收藏</button>`;
      return;
    }
    if (state.mode === 'recent') {
      $('[data-crumb]').innerHTML = `<button type="button" class="crumb-current">${icon('clock', 13)}最近</button>`;
      return;
    }
    if (state.mode === 'search') {
      $('[data-crumb]').innerHTML = `<button type="button" class="crumb-current">${icon('search', 13)}搜索：${esc(state.query || '')}</button>`;
      return;
    }
    const parts = state.path.split('/').filter(Boolean);
    const nodes = [{ name: '存储空间', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc += `/${part}`;
      nodes.push({ name: part, path: acc });
    }
    $('[data-crumb]').innerHTML = nodes
      .map(
        (node, index) => `
        ${index ? `<span class="sep">${icon('chevronRight', 12)}</span>` : ''}
        <button type="button" data-path="${esc(node.path)}" class="${index === nodes.length - 1 ? 'crumb-current' : ''}">${esc(node.name)}</button>`
      )
      .join('');
    $('[data-crumb]').querySelectorAll('[data-path]').forEach((button) => {
      button.addEventListener('click', () => {
        pushHistory(button.dataset.path);
        load(button.dataset.path);
      });
    });
  }

  function paintSelection() {
    const count = state.selected.size;
    selectionBar.hidden = count === 0;
    $('[data-selected-count]').textContent = `已选 ${count} 项`;
  }

  function clearSelection() {
    state.selected.clear();
    content.querySelectorAll('input[data-check]').forEach((box) => {
      box.checked = false;
    });
    paintSelection();
  }

  function openMenu(anchor, item) {
    document.querySelector('.menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'menu';
    const favorite = state.favorites.has(item.path);
    menu.innerHTML = `
      ${item.kind === 'file' ? `<button type="button" data-act="download">${icon('download', 15)}下载</button>` : ''}
      ${item.kind === 'file' ? `<button type="button" data-act="checksum">${icon('shield', 15)}校验和</button>` : ''}
      ${item.kind === 'file' && kindOf(item.ext) === 'image' ? `<button type="button" data-act="preview">${icon('eye', 15)}预览</button>` : ''}
      ${item.kind === 'file' && isTextFile(item.name) ? `<button type="button" data-act="text">${icon('fileText', 15)}文本预览</button>` : ''}
      <button type="button" data-act="favorite">${icon('star', 15)}${favorite ? '取消收藏' : '收藏'}</button>
      <button type="button" data-act="sharelink">${icon('network', 15)}创建分享</button>
      <button type="button" data-act="snapshot">${icon('clock', 15)}创建快照</button>
      <button type="button" data-act="share">${icon('lock', 15)}复制路径</button>
      <button type="button" data-act="rename">${icon('edit', 15)}重命名</button>
      <button type="button" data-act="move">${icon('folder', 15)}移动到…</button>
      <button type="button" data-act="delete" class="is-danger">${icon('trash', 15)}移入回收站</button>`;
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    const menuHeight = menu.offsetHeight || 260;
    menu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menuHeight - 12))}px`;
    menu.style.left = `${Math.min(rect.left - 110, window.innerWidth - 200)}px`;
    const dismiss = (event) => {
      if (!menu.contains(event.target)) {
        menu.remove();
        document.removeEventListener('pointerdown', dismiss);
      }
    };
    setTimeout(() => document.addEventListener('pointerdown', dismiss), 0);
    menu.addEventListener('click', async (event) => {
      const action = event.target.closest('[data-act]')?.dataset.act;
      if (!action) return;
      menu.remove();
      if (action === 'download') download(item);
      if (action === 'preview') preview(item);
      if (action === 'text') previewText(item);
      if (action === 'checksum') checksum(item);
      if (action === 'favorite') toggleFavorite(item);
      if (action === 'move') movePaths([item.path]);
      if (action === 'share') {
        try {
          await navigator.clipboard.writeText(item.path);
          toast(`路径已复制：${item.path}`);
        } catch {
          toast(item.path);
        }
      }
      if (action === 'sharelink') openShareDialog(item);
      if (action === 'snapshot') snapshot(item);
      if (action === 'rename') rename(item);
      if (action === 'delete') remove(item);
    });
  }

  function bindRows() {
    content.querySelectorAll('[data-open]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = state.items.find((entry) => entry.path === el.dataset.open);
        if (!item) return;
        if (item.kind === 'folder') {
          pushHistory(item.path);
          load(item.path);
        } else if (kindOf(item.ext) === 'image') preview(item);
        else download(item);
      });
    });
    content.querySelectorAll('[data-more]').forEach((el) => {
      el.addEventListener('click', (event) => {
        event.stopPropagation();
        const item = state.items.find((entry) => entry.path === el.dataset.more);
        if (item) openMenu(el, item);
      });
    });
    content.querySelectorAll('input[data-check]').forEach((box) => {
      box.addEventListener('change', () => {
        const path = box.dataset.check;
        if (box.checked) state.selected.add(path);
        else state.selected.delete(path);
        paintSelection();
      });
    });
    content.querySelectorAll('tr[data-row-path]').forEach((row) => {
      row.addEventListener('contextmenu', (event) => {
        const item = state.items.find((entry) => entry.path === row.dataset.rowPath);
        if (!item) return;
        event.preventDefault();
        openMenu(event.target, item);
      });
    });
  }

  function sortedItems(list) {
    const { key, dir } = state.sort;
    // 最近列表默认保留服务端的时间顺序，点表头才改排序
    if (state.mode === 'recent' && key === 'name' && dir === 1) return [...list];
    return [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      let diff = 0;
      if (key === 'size') diff = (a.size || 0) - (b.size || 0);
      else if (key === 'time') diff = String(a.mtime).localeCompare(String(b.mtime));
      else diff = a.name.localeCompare(b.name, 'zh-Hans-CN');
      return diff * dir;
    });
  }

  function sortArrow(key) {
    if (state.sort.key !== key) return '';
    return `<span class="sort-arrow">${state.sort.dir === 1 ? '↑' : '↓'}</span>`;
  }

  function visibleItems() {
    const keyword = searchInput.value.trim().toLowerCase();
    const base = keyword ? state.items.filter((item) => item.name.toLowerCase().includes(keyword)) : state.items;
    return sortedItems(base);
  }

  function render(list) {
    paintCrumb();
    if (!list.length) {
      const message = state.mode === 'search'
        ? `没有找到与「${state.query || ''}」匹配的文件`
        : searchInput.value
        ? '没有匹配的文件'
        : state.mode === 'fav'
          ? '还没有收藏。在文件右键菜单里点「收藏」，常用的东西就会出现在这里。'
          : '这个文件夹是空的，把文件拖进来就会开始上传';
      content.innerHTML = `
        <div class="drop-hint">
          ${icon(state.mode === 'fav' ? 'star' : 'upload', 22)}
          <div style="margin-top:8px">${esc(message)}</div>
        </div>`;
      return;
    }
    const rows = list
      .map(
        (item) => `
        <tr data-row-path="${esc(item.path)}">
          <td class="col-check"><input type="checkbox" data-check="${esc(item.path)}" aria-label="选择 ${esc(item.name)}" /></td>
          <td>
            <div class="cell-name" data-open="${esc(item.path)}">
              ${item.kind === 'folder'
                ? `<span class="glyph glyph-folder" style="--glyph-size:26px">${icon('folder', 14)}</span>`
                : fileGlyph(item.ext, 26)}
              <span title="${esc(item.name)}">${esc(item.name)}</span>
            </div>
          </td>
          <td class="col-size">${item.kind === 'folder' ? '—' : formatSize(item.size)}</td>
          <td class="col-time">${formatDate(item.mtime)}</td>
          <td class="col-more"><button type="button" class="icon-btn" style="width:28px;height:28px" data-more="${esc(item.path)}">${icon('more', 14)}</button></td>
        </tr>`
      )
      .join('');
    content.innerHTML = `
      <table class="file-table">
        <thead>
          <tr>
            <th class="col-check"><input type="checkbox" data-check-all aria-label="全选" /></th>
            <th><button type="button" class="th-sort" data-sort="name">文件名${sortArrow('name')}</button></th>
            <th class="col-size"><button type="button" class="th-sort" data-sort="size">大小${sortArrow('size')}</button></th>
            <th class="col-time"><button type="button" class="th-sort" data-sort="time">修改时间${sortArrow('time')}</button></th>
            <th class="col-more"></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>`;
    bindRows();
    content.querySelectorAll('[data-sort]').forEach((button) => {
      button.addEventListener('click', () => {
        const key = button.dataset.sort;
        state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : 1 };
        render(visibleItems());
      });
    });
    // 重新排序/刷新后保留原来勾选的项
    content.querySelectorAll('input[data-check]').forEach((box) => {
      box.checked = state.selected.has(box.dataset.check);
    });
    const checkAll = content.querySelector('[data-check-all]');
    checkAll.addEventListener('change', () => {
      state.selected.clear();
      content.querySelectorAll('input[data-check]').forEach((box) => {
        box.checked = checkAll.checked;
        if (checkAll.checked) state.selected.add(box.dataset.check);
      });
      paintSelection();
    });
  }

  async function load(path, { silent = false } = {}) {
    if (state.loading) return;
    state.mode = 'browse';
    state.loading = true;
    clearSelection();
    if (!silent) content.innerHTML = '<div class="empty"><p>打开文件夹…</p></div>';
    try {
      const data = await api.get(`/api/files?path=${encodeURIComponent(path)}`);
      if (!state.alive) return;
      state.path = data.path;
      state.items = data.items;
      if (!state.history.includes(state.path)) pushHistory(state.path);
      markSide();
      render(visibleItems());
    } catch (error) {
      paintCrumb();
      content.innerHTML = `<div class="empty"><strong>打不开这个文件夹</strong><p>${esc(error.message)}</p></div>`;
    } finally {
      state.loading = false;
    }
  }

  async function snapshot(item) {
    try {
      toast('正在创建快照…');
      await api.post('/api/snapshots', { path: item.path, label: '' });
      toast('快照已创建，可在左侧「快照」里还原');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function openShareDialog(item) {
    const { overlay, close } = modal({
      title: '创建分享链接',
      body: `
        <p class="confirm-text">把「${esc(item.name)}」生成一个公开链接，拿到链接的人不用登录也能打开。</p>
        <div class="field">
          <label>有效期</label>
          <select class="input" data-days>
            <option value="7" selected>7 天</option>
            <option value="1">1 天</option>
            <option value="30">30 天</option>
            <option value="0">永久有效</option>
          </select>
        </div>
        <div class="field">
          <label>提取码（可选，4–32 位）</label>
          <input class="input" data-password placeholder="留空则任何人拿到链接都能看" maxlength="32" />
        </div>`,
      footer: '<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" data-create>生成链接</button>',
      size: 'sm',
    });
    const button = overlay.querySelector('[data-create]');
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '生成中…';
      try {
        const password = overlay.querySelector('[data-password]').value.trim();
        const days = Number(overlay.querySelector('[data-days]').value);
        const share = await api.post('/api/shares', { path: item.path, days, password });
        const link = `${location.origin}${share.url}`;
        overlay.querySelector('.modal-body').innerHTML = `
          <div class="field">
            <label>分享链接</label>
            <input class="input" data-link readonly value="${esc(link)}" />
          </div>
          <p class="confirm-text">${share.hasPassword ? '已设置提取码，记得一并告诉对方。' : '未设提取码，拿到链接即可打开。'} 有效期：${share.expiresAt ? '到 ' + formatDate(share.expiresAt) : '永久'}。</p>`;
        overlay.querySelector('[data-create]').remove();
        overlay.querySelector('[data-link]').addEventListener('focus', (event) => event.target.select());
        try {
          await navigator.clipboard.writeText(link);
          toast('分享链接已复制');
        } catch {
          overlay.querySelector('[data-link]').select();
          toast('请手动复制链接');
        }
        overlay.querySelector('[data-link]').focus();
        paintSide();
        if (state.mode === 'share') loadShares();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
        button.textContent = '生成链接';
      }
    });
    return { overlay, close };
  }

  async function loadShares() {
    state.mode = 'share';
    clearSelection();
    markSide();
    paintCrumb();
    content.innerHTML = '<div class="empty"><p>读取分享…</p></div>';
    try {
      const data = await api.get('/api/shares');
      if (!state.alive) return;
      if (!data.items.length) {
        content.innerHTML =
          '<div class="drop-hint">' +
          icon('network', 22) +
          '<div style="margin-top:8px">还没有分享链接。在文件上点右键，选「创建分享」即可</div></div>';
        return;
      }
      content.innerHTML = `
        <div class="trash-head"><span>共 ${data.items.length} 个分享 · 取消后链接立即失效</span></div>
        <table class="file-table">
          <thead><tr><th>名称</th><th class="col-share-path">原位置</th><th class="col-time">有效期</th><th class="col-share-visits">访问</th><th class="col-actions">操作</th></tr></thead>
          <tbody>
            ${data.items
              .map(
                (item) => `
              <tr>
                <td><div class="cell-name">${item.kind === 'folder' ? `<span class="glyph glyph-folder" style="--glyph-size:26px">${icon('folder', 14)}</span>` : fileGlyph('', 26)}<span>${esc(item.name)}${item.hasPassword ? ' 🔒' : ''}</span></div></td>
                <td class="col-path col-share-path">${esc(item.path)}</td>
                <td class="col-time">${item.expiresAt ? formatDate(item.expiresAt) : '永久'}</td>
                <td class="col-share-visits">${item.visits}</td>
                <td class="col-actions">
                  <button type="button" class="link-btn" data-share-copy="${esc(item.url)}">复制链接</button>
                  <button type="button" class="link-btn is-danger" data-share-del="${esc(item.id)}">取消</button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
      content.querySelectorAll('[data-share-copy]').forEach((button) => {
        button.addEventListener('click', async () => {
          const link = `${location.origin}${button.dataset.shareCopy}`;
          try {
            await navigator.clipboard.writeText(link);
            toast('链接已复制');
          } catch {
            toast(link);
          }
        });
      });
      content.querySelectorAll('[data-share-del]').forEach((button) => {
        button.addEventListener('click', () => {
          confirmDialog({
            title: '取消这个分享？',
            message: '链接会立即失效，已经发出去的地址也打不开。',
            confirmText: '取消分享',
            onConfirm: async () => {
              try {
                await api.del(`/api/shares?id=${encodeURIComponent(button.dataset.shareDel)}`);
                toast('分享已取消');
                loadShares();
              } catch (error) {
                toast(error.message, 'error');
              }
            },
          });
        });
      });
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>分享读取失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }

  async function loadSnapshots() {
    state.mode = 'snap';
    clearSelection();
    markSide();
    paintCrumb();
    content.innerHTML = '<div class="empty"><p>读取快照…</p></div>';
    try {
      const data = await api.get('/api/snapshots');
      if (!state.alive) return;
      if (!data.items.length) {
        content.innerHTML =
          '<div class="drop-hint">' +
          icon('clock', 22) +
          '<div style="margin-top:8px">还没有快照。在文件上点右键，选「创建快照」即可</div></div>';
        return;
      }
      content.innerHTML = `
        <div class="trash-head">
          <span>共 ${data.items.length} 个快照 · 同盘硬链接，几乎不占额外空间</span>
        </div>
        <table class="file-table">
          <thead><tr><th>名称</th><th>原位置</th><th class="col-time">创建时间</th><th class="col-actions">操作</th></tr></thead>
          <tbody>
            ${data.items
              .map(
                (item) => `
              <tr>
                <td><div class="cell-name">${item.kind === 'folder' ? `<span class="glyph glyph-folder" style="--glyph-size:26px">${icon('folder', 14)}</span>` : fileGlyph('', 26)}<span>${esc(item.name)}</span></div></td>
                <td class="col-path">${esc(item.original)}</td>
                <td class="col-time">${formatDate(item.createdAt)}</td>
                <td class="col-actions">
                  <button type="button" class="link-btn" data-snap-restore="${esc(item.id)}">还原副本</button>
                  <button type="button" class="link-btn is-danger" data-snap-delete="${esc(item.id)}">删除</button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
      content.querySelectorAll('[data-snap-restore]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            const res = await api.post('/api/snapshots/restore', { id: button.dataset.snapRestore });
            toast(`已还原到 ${res.path}`);
            loadSnapshots();
            paintSide();
          } catch (error) {
            toast(error.message, 'error');
          }
        });
      });
      content.querySelectorAll('[data-snap-delete]').forEach((button) => {
        button.addEventListener('click', () => {
          confirmDialog({
            title: '删除这个快照？',
            message: '只删除快照副本，原文件不受影响。',
            confirmText: '删除',
            onConfirm: async () => {
              try {
                await api.del(`/api/snapshots?id=${encodeURIComponent(button.dataset.snapDelete)}`);
                toast('快照已删除');
                loadSnapshots();
              } catch (error) {
                toast(error.message, 'error');
              }
            },
          });
        });
      });
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>快照读取失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }

  async function loadTrash() {
    state.mode = 'trash';
    clearSelection();
    markSide();
    paintCrumb();
    content.innerHTML = '<div class="empty"><p>读取回收站…</p></div>';
    try {
      const data = await api.get('/api/trash');
      if (!state.alive) return;
      state.trash = data.items;
      if (!data.items.length) {
        content.innerHTML = '<div class="drop-hint">' + icon('trash', 22) + '<div style="margin-top:8px">回收站是空的，删除的文件会先放到这里</div></div>';
        return;
      }
      content.innerHTML = `
        <div class="trash-head">
          <span>共 ${data.items.length} 项${data.retentionDays ? ` · ${data.retentionDays} 天后自动清理` : ' · 不自动清理'}</span>
          <button type="button" class="btn btn-ghost is-danger" data-empty-trash>${icon('trash', 14)}清空回收站</button>
        </div>
        <table class="file-table">
          <thead><tr><th>文件名</th><th>原位置</th><th class="col-time">删除时间</th><th class="col-actions">操作</th></tr></thead>
          <tbody>
            ${data.items
              .map(
                (item) => `
              <tr>
                <td><div class="cell-name">${item.kind === 'folder' ? `<span class="glyph glyph-folder" style="--glyph-size:26px">${icon('folder', 14)}</span>` : fileGlyph('', 26)}<span>${esc(item.name)}</span></div></td>
                <td class="col-path">${esc(item.original)}</td>
                <td class="col-time">${formatDate(item.deletedAt)}</td>
                <td class="col-actions">
                  <button type="button" class="link-btn" data-restore="${esc(item.id)}">还原</button>
                  <button type="button" class="link-btn is-danger" data-purge="${esc(item.id)}">彻底删除</button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
      content.querySelectorAll('[data-restore]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            const res = await api.post('/api/trash/restore', { id: button.dataset.restore });
            toast(`已还原到 ${res.path}`);
            loadTrash();
            paintSide();
          } catch (error) {
            toast(error.message, 'error');
          }
        });
      });
      content.querySelectorAll('[data-purge]').forEach((button) => {
        button.addEventListener('click', () => {
          confirmDialog({
            title: '彻底删除',
            message: '这个文件将从磁盘上删掉，无法恢复。',
            onConfirm: async () => {
              try {
                await api.del(`/api/trash?id=${encodeURIComponent(button.dataset.purge)}`);
                toast('已彻底删除');
                loadTrash();
              } catch (error) {
                toast(error.message, 'error');
              }
            },
          });
        });
      });
      content.querySelector('[data-empty-trash]').addEventListener('click', () => {
        confirmDialog({
          title: '清空回收站',
          message: '回收站里的所有内容都会被永久删除。',
          onConfirm: async () => {
            try {
              await api.del('/api/trash');
              toast('回收站已清空');
              loadTrash();
            } catch (error) {
              toast(error.message, 'error');
            }
          },
        });
      });
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>回收站读取失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }

  function download(item) {
    const link = document.createElement('a');
    link.href = `/api/files/raw?download=1&path=${encodeURIComponent(item.path)}`;
    link.download = item.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  // 表单 POST 下载：路径多时不会把 URL 撑爆，由隐藏 iframe 承接响应
  function downloadZip(paths) {
    let frame = document.querySelector('iframe[name="lynnas-zip-frame"]');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.name = 'lynnas-zip-frame';
      frame.style.display = 'none';
      frame.title = '打包下载';
      document.body.appendChild(frame);
    }
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/api/files/zip';
    form.target = frame.name;
    form.style.display = 'none';
    for (const path of paths) {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'path';
      input.value = path;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    window.setTimeout(() => form.remove(), 30_000);
  }

  function preview(item) {
    const list = state.items.filter((entry) => entry.kind === 'file' && kindOf(entry.ext) === 'image');
    let index = list.findIndex((entry) => entry.path === item.path);
    if (index < 0) index = 0;
    const { overlay, close } = modal({
      title: `${item.name} · ${formatSize(item.size)}`,
      body: `<div style="text-align:center"><img data-photo style="max-width:100%;max-height:64vh;border-radius:10px" src="/api/files/raw?path=${encodeURIComponent(item.path)}" alt="" /></div>`,
      footer: `
        <button type="button" class="btn btn-ghost" data-prev>${icon('chevronLeft', 15)}上一张</button>
        <button type="button" class="btn btn-ghost" data-next>下一张${icon('chevronRight', 15)}</button>
        <button type="button" class="btn btn-primary" data-download>${icon('download', 15)}下载</button>`,
      size: 'lg',
    });
    const img = overlay.querySelector('[data-photo]');
    const show = (nextIndex) => {
      const next = list[nextIndex];
      img.src = `/api/files/raw?path=${encodeURIComponent(next.path)}`;
      overlay.querySelector('[data-download]').onclick = () => download(next);
    };
    overlay.querySelector('[data-prev]').addEventListener('click', () => {
      index = (index - 1 + list.length) % list.length;
      show(index);
    });
    overlay.querySelector('[data-next]').addEventListener('click', () => {
      index = (index + 1) % list.length;
      show(index);
    });
    overlay.querySelector('[data-download]').addEventListener('click', () => download(list[index]));
    show(index);
    void close;
  }


  async function refreshFavorites() {
    try {
      const data = await api.get('/api/favorites');
      state.favorites = new Set((data.items || []).filter((item) => !item.missing).map((item) => item.path));
    } catch {
      /* 收藏失败不影响文件浏览 */
    }
  }

  async function loadFavorites() {
    state.mode = 'fav';
    searchInput.value = '';
    clearSelection();
    markSide();
    paintCrumb();
    content.innerHTML = '<div class="empty"><p>读取收藏…</p></div>';
    try {
      const data = await api.get('/api/favorites');
      state.items = (data.items || []).filter((item) => !item.missing);
      state.favorites = new Set(state.items.map((item) => item.path));
      state.path = '/';
      render(visibleItems());
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>收藏读取失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }


  async function loadRecent() {
    state.mode = 'recent';
    searchInput.value = '';
    clearSelection();
    markSide();
    paintCrumb();
    content.innerHTML = '<div class="empty"><p>读取最近文件…</p></div>';
    try {
      const data = await api.get('/api/system/activity?limit=50');
      state.items = (data.recent || []).map((item) => ({
        ...item,
        kind: 'file',
        mime: item.mime || '',
        ext: item.ext || '',
      }));
      state.path = '/';
      render(visibleItems());
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>读取失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }

  async function loadSearch(keyword, type = '') {
    const query = String(keyword || '').trim();
    if (!query) return;
    state.mode = 'search';
    state.query = query;
    state.searchType = String(type || '');
    const typeSelect = $('[data-search-type]');
    if (typeSelect) typeSelect.value = state.searchType;
    clearSelection();
    markSide();
    paintCrumb();
    content.innerHTML = '<div class="empty"><p>全盘搜索中…</p></div>';
    try {
      const suffix = state.searchType ? `&type=${encodeURIComponent(state.searchType)}` : '';
      const data = await api.get(`/api/files/search?q=${encodeURIComponent(query)}&limit=200${suffix}`);
      state.items = data.items || [];
      state.path = '/';
      render(visibleItems());
      if (data.truncated) toast('结果较多，只显示前 200 条', 'error');
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>搜索失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }

  async function toggleFavorite(item) {
    const favorite = state.favorites.has(item.path);
    try {
      if (favorite) await api.del(`/api/favorites?path=${encodeURIComponent(item.path)}`);
      else await api.post('/api/favorites', { path: item.path });
      if (favorite) state.favorites.delete(item.path);
      else state.favorites.add(item.path);
      toast(favorite ? '已取消收藏' : '已加入收藏');
      if (state.mode === 'fav') {
        state.items = state.items.filter((entry) => state.favorites.has(entry.path));
        render(visibleItems());
      }
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function previewText(item) {
    const { overlay, close } = modal({
      title: `${item.name} · ${formatSize(item.size)}`,
      body: '<div class="text-preview-loading">读取中…</div>',
      footer: `<button type="button" class="btn btn-ghost" data-copy>${icon('fileText', 15)}复制内容</button><button type="button" class="btn btn-primary" data-download>${icon('download', 15)}下载</button>`,
      size: 'lg',
    });
    overlay.querySelector('[data-download]').addEventListener('click', () => download(item));
    api
      .get(`/api/files/text?path=${encodeURIComponent(item.path)}`)
      .then((data) => {
        overlay.querySelector('.modal-body').innerHTML = `
          ${data.truncated ? '<p class="hint">文件较大，只显示前 200 KB。</p>' : ''}
          <pre class="text-preview" data-text>${esc(data.content)}</pre>`;
        overlay.querySelector('[data-copy]').addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(data.content);
            toast('内容已复制');
          } catch {
            toast('浏览器不允许自动复制，请手动选择', 'error');
          }
        });
      })
      .catch((error) => {
        overlay.querySelector('.modal-body').innerHTML = `<p class="empty">${esc(error.message)}</p>`;
        overlay.querySelector('[data-copy]').disabled = true;
      });
    void close;
  }


  function checksum(item) {
    const { overlay } = modal({
      title: `校验和 · ${item.name}`,
      body: '<div class="text-preview-loading">正在计算 SHA-256…</div>',
      footer: '<button class="btn btn-ghost" data-copy disabled>复制校验值</button>',
      size: 'sm',
    });
    api
      .get(`/api/files/checksum?path=${encodeURIComponent(item.path)}`)
      .then((data) => {
        overlay.querySelector('.modal-body').innerHTML = `
          <p class="hint">备份或传输完成后，对比两边的 SHA-256 就能确认文件完全一致。</p>
          <div class="checksum-box" data-hash>${esc(data.sha256)}</div>
          <p class="hint">大小 ${formatSize(data.size)}</p>`;
        const button = overlay.querySelector('[data-copy]');
        button.disabled = false;
        button.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(data.sha256);
            toast('校验值已复制');
          } catch {
            toast('浏览器不允许自动复制，请手动选择', 'error');
          }
        });
      })
      .catch((error) => {
        overlay.querySelector('.modal-body').innerHTML = `<p class="empty">${esc(error.message)}</p>`;
      });
  }

  function movePaths(paths) {
    if (!paths.length) return;
    const parent = paths[0].split('/').slice(0, -1).join('/') || '/';
    const { overlay } = modal({
      title: paths.length > 1 ? `移动 ${paths.length} 项` : '移动到',
      body: `
        <p class="confirm-text">目标文件夹的路径，例如 <code>/文档</code> 或 <code>/照片/2026</code>。</p>
        <div class="field"><label>目标文件夹</label><input class="input" data-target value="${esc(state.mode === 'browse' ? state.path : parent)}" /></div>`,
      footer: '<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" data-move>移动</button>',
      size: 'sm',
    });
    const button = overlay.querySelector('[data-move]');
    button.addEventListener('click', async () => {
      const target = overlay.querySelector('[data-target]').value.trim() || '/';
      button.disabled = true;
      button.textContent = '移动中…';
      try {
        const result = await api.post('/api/files/batch', { action: 'move', target, paths });
        if (!result.ok) {
          const failed = result.results.find((item) => !item.ok);
          toast(failed ? `${failed.path}：${failed.error}` : '部分文件移动失败', 'error');
        } else {
          toast(`已移动 ${result.done} 项到 ${target}`);
        }
        overlay.remove();
        clearSelection();
        if (state.mode === 'fav') loadFavorites();
        else load(state.path, { silent: true });
        paintSide();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
        button.textContent = '移动';
      }
    });
  }

  function newFolder() {
    const { overlay, close } = modal({
      title: '新建文件夹',
      body: `
        <div class="field">
          <label>文件夹名</label>
          <input class="input" data-name placeholder="例如：家庭照片" maxlength="80" />
        </div>`,
      footer: '<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" data-ok>创建</button>',
      size: 'sm',
    });
    const input = overlay.querySelector('[data-name]');
    input.focus();
    const submit = async () => {
      const name = input.value.trim();
      if (!name) return;
      try {
        await api.post('/api/files/folder', { path: state.path, name });
        toast('文件夹已创建');
        close();
        load(state.path, { silent: true });
        paintSide();
      } catch (error) {
        toast(error.message, 'error');
      }
    };
    overlay.querySelector('[data-ok]').addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
  }

  function rename(item) {
    const { overlay, close } = modal({
      title: '重命名',
      body: `
        <div class="field">
          <label>新名称</label>
          <input class="input" data-name value="${esc(item.name)}" />
        </div>`,
      footer: '<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" data-ok>保存</button>',
      size: 'sm',
    });
    const input = overlay.querySelector('[data-name]');
    input.focus();
    input.select();
    overlay.querySelector('[data-ok]').addEventListener('click', async () => {
      const name = input.value.trim();
      if (!name || name === item.name) {
        close();
        return;
      }
      try {
        await api.patch('/api/files/rename', { path: item.path, name });
        toast('已重命名');
        close();
        if (state.mode === 'fav') loadFavorites();
        else load(state.path, { silent: true });
        paintSide();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  function remove(item) {
    const message = `「${item.name}」会移入回收站，${item.kind === 'folder' ? '文件夹里的内容一起移入' : '随时可以还原'}。`;
    confirmDialog({
      title: '删除确认',
      message,
      onConfirm: async () => {
        try {
          await api.del(`/api/files?path=${encodeURIComponent(item.path)}`);
          toast('已移入回收站');
          if (state.mode === 'fav') loadFavorites();
          else load(state.path, { silent: true });
          paintSide();
        } catch (error) {
          toast(error.message, 'error');
        }
      },
    });
  }

  async function uploadFiles(files) {
    const list = Array.from(files);
    if (!list.length) return;
    const { overlay, close } = modal({
      title: `上传到 ${state.path}`,
      body: `<div class="upload-list">${list
        .map(
          (file, index) => `
          <div class="upload-row" data-row="${index}">
            <div class="top"><span>${esc(file.name)}</span><span data-pct>0%</span></div>
            <div class="bar"><i style="width:0%"></i></div>
          </div>`
        )
        .join('')}</div>`,
      footer: '<button class="btn btn-ghost" data-close>收起</button>',
      dismissible: false,
    });
    let failed = 0;
    for (let index = 0; index < list.length; index += 1) {
      const row = overlay.querySelector(`[data-row="${index}"]`);
      const pct = row.querySelector('[data-pct]');
      const bar = row.querySelector('.bar > i');
      try {
        await api.upload(`/api/files/upload?path=${encodeURIComponent(state.path)}&name=${encodeURIComponent(list[index].name)}`, list[index], {
          onProgress: (value) => {
            pct.textContent = `${value}%`;
            bar.style.width = `${value}%`;
          },
        });
        pct.textContent = '完成';
      } catch (error) {
        failed += 1;
        pct.textContent = '失败';
        pct.style.color = 'var(--danger)';
        console.error(error);
      }
    }
    if (failed) toast(`${failed} 个文件上传失败`, 'error');
    else toast(`已上传 ${list.length} 个文件`);
    close();
    load(state.path, { silent: true });
  }


  async function uploadFolder(files) {
    const list = Array.from(files);
    if (!list.length) return;
    const joinRel = (base, rel) => {
      const out = `${base}/${rel}`.replace(/\/+/g, '/').replace(/\/$/, '');
      return out || '/';
    };
    const ensured = new Set([state.path]);
    const ensurePath = async (relDir) => {
      if (!relDir) return state.path;
      let current = state.path;
      for (const part of relDir.split('/').filter(Boolean)) {
        const next = joinRel(current, part);
        if (!ensured.has(next)) {
          try {
            await api.post('/api/files/folder', { path: current, name: part });
          } catch (error) {
            if (!/已存在/.test(error.message)) throw error;
          }
          ensured.add(next);
        }
        current = next;
      }
      return current;
    };
    const { overlay, close } = modal({
      title: `上传文件夹到 ${state.path}`,
      body: `<div class="upload-list">${list
        .map(
          (file, index) => `
          <div class="upload-row" data-row="${index}">
            <div class="top"><span>${esc(file.webkitRelativePath || file.name)}</span><span data-pct>等待</span></div>
            <div class="bar"><i style="width:0%"></i></div>
          </div>`
        )
        .join('')}</div>`,
      footer: '<button class="btn btn-ghost" data-close>收起</button>',
      dismissible: false,
    });
    let failed = 0;
    for (let index = 0; index < list.length; index += 1) {
      const file = list[index];
      const row = overlay.querySelector(`[data-row="${index}"]`);
      const pct = row.querySelector('[data-pct]');
      const bar = row.querySelector('.bar > i');
      try {
        const rel = file.webkitRelativePath || file.name;
        const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        const target = await ensurePath(dir);
        pct.textContent = '上传中';
        await api.upload(`/api/files/upload?path=${encodeURIComponent(target)}&name=${encodeURIComponent(file.name)}`, file, {
          onProgress: (value) => {
            pct.textContent = `${value}%`;
            bar.style.width = `${value}%`;
          },
        });
        pct.textContent = '完成';
        bar.style.width = '100%';
      } catch (error) {
        failed += 1;
        pct.textContent = '失败';
        bar.style.background = 'var(--danger)';
      }
    }
    if (failed) toast(`${failed} 个文件上传失败`, 'error');
    else toast(`已上传文件夹里的 ${list.length} 个文件`);
    close();
    load(state.path, { silent: true });
    paintSide();
  }

  $('[data-back]').addEventListener('click', () => {
    if (state.cursor > 0) {
      state.cursor -= 1;
      load(state.history[state.cursor]);
    }
  });
  $('[data-forward]').addEventListener('click', () => {
    if (state.cursor < state.history.length - 1) {
      state.cursor += 1;
      load(state.history[state.cursor]);
    }
  });
  $('[data-refresh]').addEventListener('click', () => {
    if (state.mode === 'trash') loadTrash();
    else if (state.mode === 'snap') loadSnapshots();
    else if (state.mode === 'share') loadShares();
    else if (state.mode === 'fav') loadFavorites();
    else if (state.mode === 'recent') loadRecent();
    else if (state.mode === 'search') loadSearch(state.query, state.searchType);
    else load(state.path);
  });
  $('[data-new-folder]').addEventListener('click', newFolder);
  $('[data-upload]').addEventListener('click', () => fileInput.click());
  $('[data-upload-folder]').addEventListener('click', () => folderInput.click());
  body.querySelectorAll('[data-mnav]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.mnav === 'browse') load('/');
      if (button.dataset.mnav === 'fav') loadFavorites();
      if (button.dataset.mnav === 'recent') loadRecent();
      if (button.dataset.mnav === 'snap') loadSnapshots();
      if (button.dataset.mnav === 'share') loadShares();
      if (button.dataset.mnav === 'trash') loadTrash();
    });
  });
  $('[data-favorites]').addEventListener('click', loadFavorites);
  $('[data-recent-files]').addEventListener('click', loadRecent);
  $('[data-snapshots]').addEventListener('click', loadSnapshots);
  $('[data-sharelist]').addEventListener('click', loadShares);
  $('[data-trash]').addEventListener('click', loadTrash);
  fileInput.addEventListener('change', () => {
    uploadFiles(fileInput.files);
    fileInput.value = '';
  });
  folderInput.addEventListener('change', () => {
    uploadFolder(folderInput.files);
    folderInput.value = '';
  });

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      loadSearch(searchInput.value, $('[data-search-type]').value);
    }
  });
  $('[data-search-type]').addEventListener('change', (event) => {
    if (state.mode === 'search' && state.query) loadSearch(state.query, event.target.value);
  });

  let searchTimer = 0;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.mode === 'trash') return;
      state.selected.clear();
      paintSelection();
      render(visibleItems());
    }, 120);
  });

  $('[data-clear-selected]').addEventListener('click', clearSelection);
  $('[data-download-selected]').addEventListener('click', () => {
    const paths = [...state.selected];
    if (!paths.length) return;
    downloadZip(paths);
    toast(`正在打包 ${paths.length} 项`);
  });
  $('[data-move-selected]').addEventListener('click', () => {
    movePaths([...state.selected]);
  });
  $('[data-delete-selected]').addEventListener('click', () => {
    const targets = [...state.selected].map((path) => state.items.find((entry) => entry.path === path)).filter(Boolean);
    if (!targets.length) return;
    confirmDialog({
      title: '批量删除',
      message: `选中的 ${targets.length} 项都会移入回收站。`,
      onConfirm: async () => {
        try {
          const result = await api.post('/api/files/batch', { action: 'trash', paths: targets.map((item) => item.path) });
          if (!result.ok) toast(`${result.total - result.done} 项删除失败`, 'error');
          else toast(`已把 ${result.done} 项移入回收站`);
        } catch (error) {
          toast(error.message, 'error');
        }
        clearSelection();
        if (state.mode === 'fav') loadFavorites();
        else load(state.path, { silent: true });
        paintSide();
      },
    });
  });

  content.addEventListener('dragover', (event) => {
    event.preventDefault();
    content.style.outline = '2px dashed var(--accent-line)';
    content.style.outlineOffset = '-8px';
  });
  content.addEventListener('dragleave', () => {
    content.style.outline = 'none';
  });
  content.addEventListener('drop', (event) => {
    event.preventDefault();
    content.style.outline = 'none';
    if (state.mode === 'trash') return;
    if (event.dataTransfer?.files?.length) uploadFiles(event.dataTransfer.files);
  });

  const gotoHandler = (event) => {
    const target = event.detail?.path;
    if (!target) return;
    const parent = target.split('/').slice(0, -1).join('/') || '/';
    load(parent, { silent: true }).then(() => {
      const item = state.items.find((entry) => entry.path === target);
      if (item && item.kind === 'file' && kindOf(item.ext) === 'image') preview(item);
    });
  };
  window.addEventListener('files:goto', gotoHandler);

  paintCrumb();
  paintSelection();
  void VIEW_KEY;
  void ctx;

  return () => {
    state.alive = false;
    window.removeEventListener('files:goto', gotoHandler);
  };
}
