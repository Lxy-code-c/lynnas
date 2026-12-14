import { api } from '../api.js';
import { desktopState, openApp } from '../desktop.js';
import { esc, fileGlyph, formatRate, formatSize, icon, relativeTime, uptimeText } from '../ui.js';

export default function renderOverview(body, ctx) {
  const user = desktopState()?.user;
  let timer = null;
  let alive = true;

  body.innerHTML = `
    <div class="app-pad">
      <section class="hero">
        <div>
          <h2>你好，${esc(user?.name || '管理员')}</h2>
          <p>这台设备正在运行，文件、相册和存储状态都是实时的。</p>
        </div>
        <div class="hero-chips" data-hero-chips></div>
      </section>

      <div class="grid-3" style="margin-bottom:12px">
        <div class="card stat-card">
          <div class="ring" data-cpu-ring style="--value:0">
            <div class="ring-center"><strong data-cpu-val>--</strong><span>CPU</span></div>
          </div>
          <div class="stat-text">
            <h5>处理器</h5>
            <div class="stat-main" data-cpu-model>—</div>
            <div class="stat-sub" data-cpu-sub>—</div>
          </div>
        </div>
        <div class="card stat-card">
          <div class="ring" data-mem-ring style="--value:0">
            <div class="ring-center"><strong data-mem-val>--</strong><span>内存</span></div>
          </div>
          <div class="stat-text">
            <h5>内存</h5>
            <div class="stat-main" data-mem-used>—</div>
            <div class="stat-sub" data-mem-total>—</div>
          </div>
        </div>
        <div class="card stat-card">
          <div class="ring" data-vol-ring style="--value:0">
            <div class="ring-center"><strong data-vol-val>--</strong><span>存储</span></div>
          </div>
          <div class="stat-text">
            <h5>存储空间</h5>
            <div class="stat-main" data-vol-used>—</div>
            <div class="stat-sub" data-vol-total>—</div>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card app-pad">
          <div class="section-title"><h4>网络与负载</h4><span data-net-note>实时</span></div>
          <div data-net></div>
        </div>
        <div class="card app-pad">
          <div class="section-title"><h4>系统信息</h4><span data-uptime></span></div>
          <dl class="kv" data-system></dl>
        </div>
      </div>

      <div class="card app-pad" style="margin-top:12px">
        <div class="section-title">
          <h4>最近改动</h4>
          <span data-recent-note>按修改时间</span>
        </div>
        <div class="recent-list" data-recent><div class="empty"><p>读取中…</p></div></div>
      </div>
    </div>`;

  const $ = (selector) => body.querySelector(selector);

  function ring(el, value) {
    el.style.setProperty('--value', value);
    el.style.background = value >= 85
      ? `conic-gradient(var(--danger) ${value}%, var(--surface-3) 0)`
      : `conic-gradient(var(--accent) ${value}%, var(--surface-3) 0)`;
  }

  async function paint() {
    try {
      const data = await api.get('/api/system/overview');
      if (!alive) return;
      const { cpu, mem, volume, net, device, load } = data;

      $('[data-hero-chips]').innerHTML = `
        <span class="chip">${icon('clock', 14)}已运行 <strong>${uptimeText(device.uptime)}</strong></span>
        <span class="chip">${icon('cpu', 14)}<strong>${device.cpus}</strong> 核</span>
        <span class="chip chip-host" title="${esc(device.hostname)}">${icon('network', 14)}<span class="chip-text">${esc(device.hostname.length > 22 ? `${device.hostname.slice(0, 22)}…` : device.hostname)}</span></span>`;

      ring($('[data-cpu-ring]'), cpu.usage);
      $('[data-cpu-val]').textContent = `${cpu.usage}%`;
      $('[data-cpu-model]').textContent = device.cpuModel.split('@')[0].trim();
      $('[data-cpu-model]').title = device.cpuModel;
      $('[data-cpu-sub]').textContent = `${device.cpus} 核 · 负载 ${load.map((n) => n.toFixed(2)).join(' / ')}`;

      const memPct = mem.usage;
      ring($('[data-mem-ring]'), memPct);
      $('[data-mem-val]').textContent = `${memPct}%`;
      $('[data-mem-used]').textContent = `${formatSize(mem.used)} 已用`;
      $('[data-mem-total]').textContent = `共 ${formatSize(mem.total)}`;

      ring($('[data-vol-ring]'), volume.usage);
      $('[data-vol-val]').textContent = `${volume.usage}%`;
      $('[data-vol-used]').textContent = `${formatSize(volume.used)} 已用`;
      $('[data-vol-total]').textContent = `共 ${formatSize(volume.total)} · 剩余 ${formatSize(volume.free)}`;

      $('[data-net]').innerHTML = `
        <div class="grid-2" style="margin-bottom:10px">
          <div class="card-soft" style="padding:10px 12px">
            <div class="stat-sub">下行</div>
            <div class="stat-main" style="font-size:15px;margin:3px 0 0">${formatRate(net.rxRate)}</div>
          </div>
          <div class="card-soft" style="padding:10px 12px">
            <div class="stat-sub">上行</div>
            <div class="stat-main" style="font-size:15px;margin:3px 0 0">${formatRate(net.txRate)}</div>
          </div>
        </div>
        <div class="bar"><i style="width:${Math.max(2, Math.min(100, cpu.usage))}%"></i></div>
        <div class="disk-foot"><span>CPU ${cpu.usage}%</span><span>内存 ${mem.usage}%</span><span>存储 ${volume.usage}%</span></div>`;

      $('[data-uptime]').textContent = `连续运行 ${uptimeText(device.uptime)}`;
      $('[data-system]').innerHTML = `
        <dt>设备名称</dt><dd>${esc(device.name)}</dd>
        <dt>主机名</dt><dd>${esc(device.hostname)}</dd>
        <dt>系统</dt><dd>${esc(device.platform)}</dd>
        <dt>架构</dt><dd>${esc(device.arch)} · Node ${esc(device.node)}</dd>
        <dt>时区</dt><dd>${esc(data.timezone)}</dd>`;
    } catch (error) {
      $('[data-net-note]').textContent = '读取失败';
      console.error(error);
    }
  }

  async function paintRecent() {
    try {
      const { recent } = await api.get('/api/system/activity');
      if (!alive) return;
      const slot = $('[data-recent]');
      if (!recent.length) {
        slot.innerHTML = '<div class="empty"><strong>还没有文件</strong><p>打开文件管理上传第一个文件。</p></div>';
        return;
      }
      $('[data-recent-note]').textContent = `${recent.length} 个文件`;
      slot.innerHTML = recent
        .map(
          (file) => `
          <button type="button" class="recent-row" data-file="${esc(file.path)}">
            ${fileGlyph(file.ext, 30)}
            <span class="name">${esc(file.name)}</span>
            <span class="meta">${formatSize(file.size)} · ${relativeTime(file.mtime)}</span>
          </button>`
        )
        .join('');
      slot.querySelectorAll('[data-file]').forEach((row) => {
        row.addEventListener('click', () => {
          openApp('files');
          setTimeout(() => window.dispatchEvent(new CustomEvent('files:goto', { detail: { path: row.dataset.file } })), 260);
        });
      });
    } catch {
      /* 最近列表失败不打断概览 */
    }
  }

  paint();
  paintRecent();
  timer = setInterval(paint, 3000);

  return () => {
    alive = false;
    clearInterval(timer);
  };
}
