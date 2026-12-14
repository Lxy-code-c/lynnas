import { api } from '../api.js';
import { esc, formatSize, icon, relativeTime } from '../ui.js';

function rawUrl(path) {
  return `/api/files/raw?path=${encodeURIComponent(path)}`;
}

export default function renderGallery(body) {
  let alive = true;
  let photos = [];

  body.innerHTML = `
    <div class="app-pad">
      <div class="section-title">
        <h4>全部照片</h4>
        <span data-count>读取中…</span>
      </div>
      <div data-grid><div class="empty"><p>正在扫描存储卷里的图片…</p></div></div>
    </div>`;

  const $ = (selector) => body.querySelector(selector);

  function lightbox(index) {
    const overlay = document.createElement('div');
    overlay.className = 'lightbox';
    overlay.innerHTML = `
      <div class="lightbox-bar">
        <span data-title></span>
        <div class="actions">
          <button type="button" data-prev>上一张</button>
          <button type="button" data-next>下一张</button>
          <button type="button" data-download>下载</button>
          <button type="button" data-close>关闭</button>
        </div>
      </div>
      <img data-img alt="" />
      <div class="lightbox-bar"><span data-meta></span><span data-index></span></div>`;

    document.body.appendChild(overlay);
    const img = overlay.querySelector('[data-img]');
    const show = (next) => {
      const photo = photos[next];
      img.src = rawUrl(photo.path);
      overlay.querySelector('[data-title]').textContent = photo.name;
      overlay.querySelector('[data-meta]').textContent = `${formatSize(photo.size)} · ${relativeTime(photo.mtime)}`;
      overlay.querySelector('[data-index]').textContent = `${next + 1} / ${photos.length}`;
      index = next;
    };
    overlay.querySelector('[data-prev]').addEventListener('click', () => show((index - 1 + photos.length) % photos.length));
    overlay.querySelector('[data-next]').addEventListener('click', () => show((index + 1) % photos.length));
    overlay.querySelector('[data-download]').addEventListener('click', () => {
      const link = document.createElement('a');
      link.href = `/api/files/raw?download=1&path=${encodeURIComponent(photos[index].path)}`;
      link.download = photos[index].name;
      link.click();
    });
    overlay.querySelector('[data-close]').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) overlay.remove();
    });
    const onKey = (event) => {
      if (event.key === 'Escape') {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
      }
      if (event.key === 'ArrowLeft') show((index - 1 + photos.length) % photos.length);
      if (event.key === 'ArrowRight') show((index + 1) % photos.length);
    };
    document.addEventListener('keydown', onKey);
    show(index);
  }

  async function load() {
    try {
      const data = await api.get('/api/media/photos');
      if (!alive) return;
      photos = data.photos;
      $('[data-count]').textContent = `${photos.length} 张`;
      if (!photos.length) {
        $('[data-grid]').innerHTML = '<div class="empty"><strong>卷里还没有图片</strong><p>用文件管理把照片传进「照片」文件夹就能在这里看到。</p></div>';
        return;
      }
      $('[data-grid]').innerHTML = `<div class="photo-grid">${photos
        .map(
          (photo, index) => `
          <button type="button" class="photo" data-index="${index}" title="${esc(photo.name)}">
            <img src="${rawUrl(photo.path)}" alt="${esc(photo.name)}" loading="lazy" />
            <span class="cap">${esc(photo.name)}</span>
          </button>`
        )
        .join('')}</div>`;
      body.querySelectorAll('[data-index]').forEach((button) => {
        button.addEventListener('click', () => lightbox(Number(button.dataset.index)));
      });
    } catch (error) {
      $('[data-grid]').innerHTML = `<div class="empty"><strong>扫描失败</strong><p>${esc(error.message)}</p></div>`;
    }
  }

  load();

  return () => {
    alive = false;
  };
}
