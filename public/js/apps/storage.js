import { api } from '../api.js';
import { esc, formatSize, icon } from '../ui.js';

export default function renderStorage(body) {
  let alive = true;
  body.innerHTML = `
    <div class="app-pad">
      <section class="hero" style="margin-bottom:14px">
        <div>
          <h2 data-total>读取中…</h2>
          <p>卷容量来自文件系统本身，不是写死的数字。</p>
        </div>
        <div class="hero-chips" data-chips></div>
      </section>
      <div class="card app-pad" style="margin-bottom:14px" data-volume></div>
      <div class="section-title"><h4>物理磁盘</h4><span data-disk-note></span></div>
      <div data-disks></div>
    </div>`;

  const $ = (selector) => body.querySelector(selector);

  async function paint() {
    try {
      const data = await api.get('/api/system/storage');
      if (!alive) return;
      const { volume, disks, totalCapacity } = data;
      $('[data-total]').textContent = `${formatSize(totalCapacity)} 数据卷容量`;
      $('[data-chips]').innerHTML = `
        <span class="chip">${icon('disk', 14)}<strong>${disks.length}</strong> 块磁盘</span>
        <span class="chip">${icon('folder', 14)}<strong>${volume.counts.files}</strong> 个文件</span>
        <span class="chip">${icon('image', 14)}<strong>${volume.photos}</strong> 张照片</span>`;

      const warn = volume.usage >= 85 ? ' is-danger' : volume.usage >= 70 ? ' is-warn' : '';
      $('[data-volume]').innerHTML = `
        <div class="disk-head">
          <span class="disk-icon">${icon('server', 17)}</span>
          <div>
            <h5>${esc(volume.label)}</h5>
            <small>${esc(volume.note)}</small>
          </div>
          <span class="tag">数据卷</span>
        </div>
        <div class="bar${warn}"><i style="width:${Math.max(1.5, volume.usage)}%"></i></div>
        <div class="disk-foot">
          <span>已用 ${formatSize(volume.used)} · 可用 ${formatSize(volume.free)}</span>
          <span>${volume.usage}% / ${formatSize(volume.total)}</span>
        </div>
        <div class="kv" style="margin-top:12px">
          <dt>挂载路径</dt><dd title="${esc(volume.path)}">${esc(volume.path)}</dd>
          <dt>目录统计</dt><dd>${volume.counts.folders} 个文件夹 · ${volume.counts.files} 个文件</dd>
        </div>`;

      $('[data-disk-note]').textContent = `${disks.length} 块`;
      $('[data-disks]').innerHTML = disks.length
        ? disks
            .map((disk) => {
              const cls = disk.usage >= 85 ? ' is-danger' : disk.usage >= 70 ? ' is-warn' : '';
              return `
              <div class="disk-card">
                <div class="disk-head">
                  <span class="disk-icon">${icon('disk', 17)}</span>
                  <div>
                    <h5>${esc(disk.device)}</h5>
                    <small>${esc(disk.mount)} · ${esc(disk.fsType)}</small>
                  </div>
                  <span class="tag">${disk.isVolume ? '数据卷' : disk.isSystem ? '系统盘' : '存储'}</span>
                </div>
                <div class="bar${cls}"><i style="width:${Math.max(1.5, disk.usage)}%"></i></div>
                <div class="disk-foot">
                  <span>已用 ${formatSize(disk.used)} · 可用 ${formatSize(disk.free)}</span>
                  <span>${disk.usage}% / ${formatSize(disk.total)}</span>
                </div>
              </div>`;
            })
            .join('')
        : '<div class="empty"><strong>没有识别到独立磁盘</strong><p>当前是容器或虚拟文件系统，容量以数据卷为准。</p></div>';
    } catch (error) {
      $('[data-total]').textContent = '读取失败';
      $('[data-disks]').innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
    }
  }

  paint();

  return () => {
    alive = false;
  };
}
