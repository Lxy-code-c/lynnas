import { api } from './api.js';
import { esc, icon, initials, toast } from './ui.js';
import renderOverview from './apps/overview.js';
import renderFiles from './apps/files.js';
import renderStorage from './apps/storage.js';
import renderMonitor from './apps/monitor.js';
import renderGallery from './apps/gallery.js';
import renderSettings from './apps/settings.js';

export const APPS = [
  { id: 'overview', name: '概览', icon: 'home', tone: 'tone-green', width: 1120, height: 780, render: renderOverview },
  { id: 'files', name: '文件管理', icon: 'folder', tone: 'tone-blue', width: 1140, height: 760, render: renderFiles },
  { id: 'gallery', name: '相册', icon: 'gallery', tone: 'tone-pink', width: 1000, height: 720, render: renderGallery },
  { id: 'storage', name: '存储管理', icon: 'disk', tone: 'tone-cyan', width: 900, height: 660, render: renderStorage },
  { id: 'monitor', name: '资源监控', icon: 'activity', tone: 'tone-orange', width: 940, height: 700, render: renderMonitor },
  { id: 'settings', name: '系统设置', icon: 'settings', tone: 'tone-slate', width: 1000, height: 720, render: renderSettings },
];

const windows = new Map();
let layer = null;
let zTop = 30;
let cascade = 0;
let state = null;

export function currentUser() {
  return state?.user || null;
}

export function desktopState() {
  return state;
}

export function openApp(id) {
  const app = APPS.find((item) => item.id === id);
  if (!app || !layer) return;
  const existing = windows.get(id);
  if (existing) {
    existing.el.classList.remove('is-min');
    focusWin(existing);
    existing.body?.dispatchEvent(new CustomEvent('win:show'));
    syncDock();
    return;
  }

  const mobile = window.innerWidth <= 860;
  const sceneW = layer?.clientWidth || window.innerWidth;
  const sceneH = layer?.clientHeight || window.innerHeight;
  const width = Math.min(app.width, sceneW - 72);
  const height = Math.min(app.height, sceneH - 56);
  const offset = (cascade % 6) * 24;
  cascade += 1;
  if (!windows.size) cascade = 0;
  const left = mobile ? 4 : Math.max(10, Math.min(Math.round((sceneW - width) / 2) + offset, sceneW - width - 12));
  const top = mobile ? 4 : Math.max(10, Math.min(Math.round((sceneH - height) / 2) + offset, sceneH - height - 14));

  const el = document.createElement('div');
  el.className = `win${mobile ? ' is-mobile' : ''}`;
  el.dataset.app = id;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.width = `${mobile ? window.innerWidth - 8 : width}px`;
  el.style.height = `${mobile ? window.innerHeight - 70 : height}px`;
  el.innerHTML = `
    <div class="win-bar">
      <span class="win-icon ${app.tone}">${icon(app.icon, 14)}</span>
      <h3>${esc(app.name)}</h3>
      <div class="win-controls">
        <button type="button" data-min aria-label="最小化">${icon('minimize', 16)}</button>
        <button type="button" data-max aria-label="最大化">${icon('maximize', 15)}</button>
        <button type="button" data-close aria-label="关闭">${icon('close', 16)}</button>
      </div>
    </div>
    <div class="win-body"></div>
    <div class="win-resize" aria-hidden="true"></div>`;

  layer.appendChild(el);
  const body = el.querySelector('.win-body');
  const record = { id, el, body, cleanup: null };
  windows.set(id, record);
  focusWin(record);
  syncDock();

  el.querySelector('[data-close]').addEventListener('click', () => closeApp(id));
  el.querySelector('[data-min]').addEventListener('click', () => minimizeApp(id));
  el.querySelector('[data-max]').addEventListener('click', toggleMax);
  el.addEventListener('pointerdown', () => focusWin(record), true);
  bindDrag(el, el.querySelector('.win-bar'));
  bindResize(el, el.querySelector('.win-resize'));

  try {
    const cleanup = app.render(body, { app, win: record, close: () => closeApp(id), openApp });
    if (typeof cleanup === 'function') record.cleanup = cleanup;
  } catch (error) {
    console.error(error);
    body.innerHTML = `<div class="empty"><strong>这个应用没能打开</strong><p>${esc(error.message || '未知错误')}</p></div>`;
  }
}

export function closeApp(id) {
  const record = windows.get(id);
  if (!record) return;
  if (typeof record.cleanup === 'function') {
    try {
      record.cleanup();
    } catch {
      /* 清理失败不影响关闭 */
    }
  }
  record.el.remove();
  windows.delete(id);
  syncDock();
}

function minimizeApp(id) {
  const record = windows.get(id);
  if (!record) return;
  record.el.classList.add('is-min');
  syncDock();
}

function focusWin(record) {
  windows.forEach((item) => item.el.classList.remove('is-focused'));
  record.el.classList.add('is-focused');
  record.el.style.zIndex = String(++zTop);
}

function toggleMax(event) {
  const el = event.currentTarget.closest('.win');
  const button = event.currentTarget;
  const maxed = el.classList.toggle('is-max');
  button.innerHTML = icon(maxed ? 'restore' : 'maximize', 15);
  button.setAttribute('aria-label', maxed ? '还原' : '最大化');
}

function bindDrag(el, handle) {
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;
  let dragging = false;

  handle.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button') || el.classList.contains('is-max') || el.classList.contains('is-mobile')) return;
    dragging = true;
    startX = event.clientX;
    startY = event.clientY;
    originX = el.offsetLeft;
    originY = el.offsetTop;
    handle.setPointerCapture(event.pointerId);
  });

  handle.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const maxLeft = layer.clientWidth - 120;
    const maxTop = layer.clientHeight - 50;
    const left = Math.min(Math.max(-el.offsetWidth + 120, originX + event.clientX - startX), maxLeft);
    const top = Math.min(Math.max(0, originY + event.clientY - startY), maxTop);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  });

  const stop = () => {
    dragging = false;
  };
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
}

function bindResize(el, handle) {
  let resizing = false;
  let startX = 0;
  let startY = 0;
  let startW = 0;
  let startH = 0;

  handle.addEventListener('pointerdown', (event) => {
    resizing = true;
    startX = event.clientX;
    startY = event.clientY;
    startW = el.offsetWidth;
    startH = el.offsetHeight;
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  handle.addEventListener('pointermove', (event) => {
    if (!resizing) return;
    el.style.width = `${Math.max(360, startW + event.clientX - startX)}px`;
    el.style.height = `${Math.max(260, startH + event.clientY - startY)}px`;
  });

  const stop = () => {
    resizing = false;
  };
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
}

function syncDock() {
  document.querySelectorAll('[data-dock]').forEach((button) => {
    const record = windows.get(button.dataset.dock);
    button.classList.toggle('is-open', Boolean(record));
  });
}

function railHtml() {
  return APPS.map(
    (app) => `
      <button type="button" class="rail-item" data-dock="${app.id}" title="${esc(app.name)}" aria-label="${esc(app.name)}">
        <span class="tile ${app.tone}">${icon(app.icon, 17)}</span>
        <i class="dot"></i>
      </button>`
  ).join('');
}

function dockHtml() {
  return APPS.map(
    (app) => `
      <button type="button" class="dock-item" data-dock="${app.id}" title="${esc(app.name)}" aria-label="${esc(app.name)}">
        <span class="tile ${app.tone}">${icon(app.icon, 18)}</span>
        <i class="dot"></i>
      </button>`
  ).join('');
}

function iconsHtml() {
  return APPS.map(
    (app) => `
      <button type="button" class="desk-icon" data-open="${app.id}">
        <span class="tile ${app.tone}">${icon(app.icon, 24)}</span>
        <span class="label">${esc(app.name)}</span>
      </button>`
  ).join('');
}

function clockText() {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
  return { time, date: `${now.getMonth() + 1}月${now.getDate()}日 ${week}` };
}

function paintClock() {
  const { time, date } = clockText();
  const clock = document.querySelector('[data-clock]');
  if (clock) clock.textContent = `${date} ${time}`;
}

function applyTheme(theme) {
  const resolved = theme === 'auto' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#070d17' : '#eef2f7');
  document.querySelectorAll('[data-theme-btn]').forEach((button) => {
    button.innerHTML = resolved === 'dark' ? icon('sun', 17) : icon('moon', 17);
  });
}

export function setTheme(theme) {
  localStorage.setItem('lynnas-theme', theme);
  applyTheme(theme);
}

export function getTheme() {
  return localStorage.getItem('lynnas-theme') || 'auto';
}

function openUserMenu(anchor) {
  document.querySelector('.menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = `
    <button type="button" data-act="settings">${icon('settings', 15)}设置</button>
    <button type="button" data-act="password">${icon('lock', 15)}修改密码</button>
    <button type="button" data-act="about">${icon('info', 15)}关于本机</button>
    <button type="button" data-act="logout" class="is-danger">${icon('logout', 15)}退出登录</button>`;
  document.body.appendChild(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.top = `${rect.bottom + 6}px`;
  menu.style.left = `${Math.min(rect.left - 70, window.innerWidth - 170)}px`;

  const close = (event) => {
    if (!menu.contains(event.target) && event.target !== anchor) {
      menu.remove();
      document.removeEventListener('pointerdown', close);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', close), 0);

  menu.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-act]')?.dataset.act;
    if (!action) return;
    menu.remove();
    if (action === 'settings') {
      openApp('settings');
    } else if (action === 'password') {
      openApp('settings');
      setTimeout(() => document.querySelector('.win[data-app="settings"] [data-nav="security"]')?.click(), 140);
    } else if (action === 'about') {
      openApp('settings');
      setTimeout(() => document.querySelector('.win[data-app="settings"] [data-nav="about"]')?.click(), 140);
    } else if (action === 'logout') {
      try {
        await api.post('/api/auth/logout', {});
      } catch {
        /* 退出失败也刷新 */
      }
      window.location.reload();
    }
  });
}

export function mountDesktop({ user, device }) {
  state = { user, device };
  const root = document.getElementById('desktop-root');
  root.innerHTML = `
    <div class="desktop">
      <div class="wallpaper" aria-hidden="true"></div>
      <header class="topbar">
        <span class="topbar-logo">${icon('cloud', 15)}</span>
        <span class="brand-name">${esc(device?.name || 'LynNAS')}</span>
        <div class="topbar-spacer"></div>
        <span class="topbar-clock" data-clock></span>
      </header>
      <aside class="rail">
        <div class="rail-apps">${railHtml()}</div>
        <div class="rail-bottom">
          <button type="button" class="rail-btn" data-bell title="通知" aria-label="通知">${icon('alert', 17)}<i class="rail-dot" hidden></i></button>
          <button type="button" class="rail-btn" data-theme-btn title="切换主题" aria-label="切换主题"></button>
          <button type="button" class="rail-avatar" data-user title="${esc(user.name)}">${esc(initials(user.name))}</button>
        </div>
      </aside>
      <div class="desk-icons">${iconsHtml()}</div>
      <div class="stat-cluster" data-stats>
        <button type="button" class="stat-cell" data-open="monitor"><span>CPU</span><strong data-stat-cpu>--</strong></button>
        <button type="button" class="stat-cell" data-open="monitor"><span>内存</span><strong data-stat-mem>--</strong></button>
        <button type="button" class="stat-cell" data-open="storage"><span>存储</span><strong data-stat-disk>--</strong></button>
        <div class="stat-net"><span class="up">↑ <b data-stat-up>0 B/s</b></span><span class="down">↓ <b data-stat-down>0 B/s</b></span></div>
      </div>
      <div class="dock">
        ${dockHtml()}
      </div>
      <div class="win-layer" data-layer></div>
    </div>`;

  layer = root.querySelector('[data-layer]');
  paintClock();
  applyTheme(getTheme());
  setInterval(paintClock, 15000);

  root.addEventListener('click', (event) => {
    const open = event.target.closest('[data-open]');
    if (open) openApp(open.dataset.open);
    const dock = event.target.closest('[data-dock]');
    if (dock) {
      const id = dock.dataset.dock;
      const record = windows.get(id);
      if (!record) openApp(id);
      else if (record.el.classList.contains('is-min')) {
        record.el.classList.remove('is-min');
        focusWin(record);
        syncDock();
      } else if (record.el.classList.contains('is-focused')) {
        minimizeApp(id);
      } else {
        focusWin(record);
      }
    }
    if (event.target.closest('[data-theme-btn]')) {
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    }
    if (event.target.closest('[data-bell]')) openBell(event.target.closest('[data-bell]'));
    if (event.target.closest('[data-user]')) openUserMenu(event.target.closest('[data-user]'));
  });

  window.addEventListener('resize', () => {
    const mobile = window.innerWidth <= 860;
    windows.forEach((record) => {
      record.el.classList.toggle('is-mobile', mobile);
      if (mobile) {
        record.el.classList.remove('is-max');
        record.el.style.left = '4px';
        record.el.style.top = '4px';
        record.el.style.width = `${window.innerWidth - 8}px`;
        record.el.style.height = `${window.innerHeight - 70}px`;
      }
    });
  });

  openApp('overview');
  refreshStatus();
  setInterval(refreshStatus, 20000);
}

function rateText(bytes) {
  if (!bytes) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

async function refreshStatus() {
  try {
    const data = await api.get('/api/system/overview');
    const set = (selector, text) => {
      const el = document.querySelector(selector);
      if (el) el.textContent = text;
    };
    set('[data-stat-cpu]', `${data.cpu.usage}%`);
    set('[data-stat-mem]', `${data.mem.usage}%`);
    set('[data-stat-disk]', `${data.volume.usage}%`);
    set('[data-stat-up]', rateText(data.net?.txRate || 0));
    set('[data-stat-down]', rateText(data.net?.rxRate || 0));
    const dot = document.querySelector('.rail-dot');
    if (dot) dot.hidden = data.cpu.usage < 85;
  } catch {
    /* 状态条只是辅助信息 */
  }
}

async function openBell(anchor) {
  document.querySelector('.bell-panel')?.remove();
  const panel = document.createElement('div');
  panel.className = 'bell-panel';
  panel.innerHTML = '<p class="bell-title">最近改动</p><div class="bell-list"><p class="muted">读取中…</p></div>';
  document.body.appendChild(panel);
  const rect = anchor.getBoundingClientRect();
  panel.style.left = `${Math.min(rect.right + 10, window.innerWidth - 330)}px`;
  panel.style.bottom = `${window.innerHeight - rect.bottom - 6}px`;
  try {
    const data = await api.get('/api/system/activity');
    const list = panel.querySelector('.bell-list');
    list.innerHTML = data.recent.length
      ? data.recent
          .map(
            (item) => `<button type="button" data-open="files" data-path="${esc(item.path)}">
              <span class="bell-name">${esc(item.name)}</span>
              <span class="bell-meta">${formatRelative(item.mtime)}</span>
            </button>`
          )
          .join('')
      : '<p class="muted">还没有改动记录</p>';
    list.querySelectorAll('[data-path]').forEach((button) => {
      button.addEventListener('click', () => {
        panel.remove();
        openApp('files');
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('files:goto', { detail: button.dataset.path }));
        }, 120);
      });
    });
  } catch {
    panel.querySelector('.bell-list').innerHTML = '<p class="muted">读取失败</p>';
  }
  const close = (event) => {
    if (!panel.contains(event.target) && !anchor.contains(event.target)) {
      panel.remove();
      document.removeEventListener('pointerdown', close);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', close), 0);
}

function formatRelative(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.floor(hour / 24)} 天前`;
}

export function requireLogin() {
  state = null;
  // 先走一遍 closeApp，让每个应用的定时器/监听器有机会停掉，避免登录页背后还在轮询
  [...windows.keys()].forEach((id) => {
    try {
      closeApp(id);
    } catch {
      /* 忽略单个应用的清理异常 */
    }
  });
  windows.clear();
  document.getElementById('desktop-root').innerHTML = '';
  layer = null;
}

export function notify(message, type = 'success') {
  toast(message, type);
}
