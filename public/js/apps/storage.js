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
      <div class="section-title"><h4>磁盘阵列（软 RAID）</h4><span>只读状态</span></div>
      <div data-raid></div>
      <div class="section-title"><h4>共享协议</h4><span>WebDAV 内置 · SMB / NFS 系统层</span></div>
      <div data-shares></div>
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

  async function paintHardware() {
    try {
      const data = await api.get('/api/system/hardware');
      if (!alive) return;
      const { raid, shares, filesystem, webdav } = data;
      const arrays = raid.arrays || [];
      const raidRows = arrays
        .map(
          (array) => `
        <div class="disk-card">
          <div class="disk-head">
            <span class="disk-icon">${icon('disk', 17)}</span>
            <div><h5>${esc(array.name)} · ${esc(array.level)}</h5><small>${array.devices} 块成员盘：${esc(array.members.join(' '))}</small></div>
            <span class="tag ${array.degraded ? 'is-warn' : ''}">${array.degraded ? '降级' : esc(array.status)}</span>
          </div>
        </div>`
        )
        .join('');
      const raidHint = raid.supported
        ? arrays.length
          ? ''
          : `<div class="empty" style="padding:18px"><p>内核支持软 RAID，但还没有阵列。可在服务器上执行 <code class="cmd">sudo bash deploy/raid.sh create raid1 /dev/sdb /dev/sdc</code> 建阵列。</p></div>`
        : `<div class="empty" style="padding:18px"><strong>${esc(raid.note)}</strong><p>真实阵列由 <code class="cmd">mdadm</code> 在内核层创建，网页只读取 <code class="cmd">/proc/mdstat</code> 做展示。脚本已备：<code class="cmd">deploy/raid.sh status</code>。</p></div>`;
      $('[data-raid]').innerHTML =
        raidRows +
        raidHint +
        (filesystem ? `<p class="card-hint">${icon('shield', 13)} 数据卷文件系统：${esc(filesystem)}（btrfs 可在系统层开启子卷快照）</p>` : '');

      const shareCard = (title, proto, info, hint) => `
        <div class="disk-card">
          <div class="disk-head">
            <span class="disk-icon">${icon('network', 17)}</span>
            <div><h5>${title}</h5><small>${hint}</small></div>
            <span class="tag ${info.active ? 'is-ok' : ''}">${info.active ? '运行中' : info.installed ? '已安装未启动' : '未安装'}</span>
          </div>
        </div>`;
      const dav = webdav || { enabled: false };
      $('[data-shares]').innerHTML = `
        ${shareCard('WebDAV（内置，无需装 Samba）', 'webdav', { installed: true, active: dav.enabled }, dav.enabled ? `http://<本机IP>:${dav.port}` : 'WEBDAV_PORT 未开启')}
        ${shareCard('SMB / Samba（Windows 映射网络驱动器）', 'samba', shares.samba, 'sudo bash deploy/share.sh samba')}
        ${shareCard('NFS（Linux / macOS 原生挂载）', 'nfs', shares.nfs, 'sudo bash deploy/share.sh nfs')}
        <p class="card-hint">${icon('shield', 13)} WebDAV 由 Node 直接提供，账号密码与网页登录一致，支持 GET/PUT/PROPFIND/MOVE 等常用方法；SMB/NFS 仍需系统层脚本。</p>
        ${dav.enabled ? `<p class="card-hint">${icon('network', 13)} Windows：映射网络驱动器填 <code class="cmd">http://<本机IP>:${dav.port}</code>；macOS Finder：前往 → 连接服务器填同一地址。</p>` : ''}`;
    } catch (error) {
      $('[data-raid]').innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
    }
  }

  paint();
  paintHardware();

  return () => {
    alive = false;
  };
}
