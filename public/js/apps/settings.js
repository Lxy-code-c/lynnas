import { api } from '../api.js';
import { esc, icon, toast, uptimeText } from '../ui.js';

function applyTheme(theme) {
  const resolved = theme === 'auto' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  localStorage.setItem('lynnas-theme', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#070d17' : '#eef2f7');
}

function ring(value, label) {
  return `<div class="ring-wrap">
    <div class="ring" style="--value:${Math.max(0, Math.min(100, Number(value) || 0))};--ring-size:86px">
      <div class="ring-center"><strong>${Number(value) || 0}%</strong><span>${esc(label)}</span></div>
    </div>
  </div>`;
}

export default function renderSettings(body) {
  let alive = true;
  body.innerHTML = `
    <div class="settings-app">
      <aside class="settings-nav">
        <p class="settings-nav-title">系统设置</p>
        <button type="button" class="settings-tab is-active" data-nav="device">${icon('server', 15)}设备信息</button>
        <button type="button" class="settings-tab" data-nav="storage">${icon('disk', 15)}存储空间</button>
        <button type="button" class="settings-tab" data-nav="appearance">${icon('sun', 15)}外观主题</button>
        <button type="button" class="settings-tab" data-nav="security">${icon('lock', 15)}账号与安全</button>
        <button type="button" class="settings-tab" data-nav="about">${icon('info', 15)}关于本机</button>
      </aside>
      <div class="settings-main" data-panel>
        <section class="settings-panel is-active" data-pane="device">
          <h2>设备信息</h2>
          <div class="card">
            <div class="device-head">
              <div>
                <p class="device-name" data-device-name>LynNAS</p>
                <p class="device-sub" data-device-sub>读取中…</p>
              </div>
              <span class="badge-ok">运行中</span>
            </div>
            <div class="grid-2">
              <div class="form-row">
                <label>设备名称</label>
                <input class="input" data-device maxlength="40" placeholder="例如：客厅 NAS" />
              </div>
              <div class="form-row">
                <label>存储卷名称</label>
                <input class="input" data-volume-label maxlength="30" />
              </div>
            </div>
            <div class="form-row">
              <label>一句话说明</label>
              <input class="input" data-volume-note maxlength="80" />
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-primary" data-save>${icon('check', 15)}保存</button>
            </div>
          </div>
          <div class="grid-2">
            <div class="card">
              <p class="card-label">系统空间</p>
              <div class="ring-row">
                ${ring(12, '已用')}
                <dl class="kv compact" data-sys-space><dt>读取中</dt><dd>—</dd></dl>
              </div>
            </div>
            <div class="card">
              <p class="card-label">硬件信息</p>
              <dl class="kv compact" data-hardware><dt>读取中</dt><dd>—</dd></dl>
            </div>
          </div>
        </section>

        <section class="settings-panel" data-pane="storage">
          <h2>存储空间</h2>
          <div class="card">
            <div class="ring-row">
              ${ring(0, '已用')}
              <dl class="kv compact" data-storage-kv><dt>读取中</dt><dd>—</dd></dl>
            </div>
          </div>
          <div class="card">
            <p class="card-label">物理磁盘</p>
            <div data-disks class="disk-list"><p class="muted">读取中…</p></div>
          </div>
        </section>

        <section class="settings-panel" data-pane="appearance">
          <h2>外观主题</h2>
          <div class="card">
            <p class="card-label">主题</p>
            <div class="segmented" data-theme-group>
              <button type="button" data-theme="light">浅色</button>
              <button type="button" data-theme="dark">深色</button>
              <button type="button" data-theme="auto">跟随系统</button>
            </div>
            <p class="hint">深色主题下界面元素会整体压暗，适合夜间查看。</p>
          </div>
        </section>

        <section class="settings-panel" data-pane="security">
          <h2>账号与安全</h2>
          <div class="card">
            <p class="card-label">登录密码</p>
            <div class="form-row">
              <label>当前密码</label>
              <input class="input" type="password" data-current autocomplete="current-password" />
            </div>
            <div class="grid-2">
              <div class="form-row">
                <label>新密码（至少 8 位）</label>
                <input class="input" type="password" data-new autocomplete="new-password" />
              </div>
              <div class="form-row">
                <label>确认新密码</label>
                <input class="input" type="password" data-confirm autocomplete="new-password" />
              </div>
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-ghost" data-password>${icon('lock', 15)}更新密码</button>
            </div>
          </div>
          <div class="card">
            <p class="card-label">会话</p>
            <p class="hint">改密后其他设备上的登录会立即失效，需要重新登录。</p>
          </div>
        </section>

        <section class="settings-panel" data-pane="about">
          <h2>关于本机</h2>
          <div class="card">
            <dl class="kv" data-about><dt>读取中</dt><dd>—</dd></dl>
          </div>
          <div class="card">
            <p class="card-label">版本</p>
            <p class="hint" data-version>—</p>
          </div>
        </section>
      </div>
    </div>`;

  const $ = (selector) => body.querySelector(selector);

  function showPane(name) {
    body.querySelectorAll('[data-nav]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.nav === name);
    });
    body.querySelectorAll('[data-pane]').forEach((pane) => {
      pane.classList.toggle('is-active', pane.dataset.pane === name);
    });
  }
  body.querySelectorAll('[data-nav]').forEach((button) => {
    button.addEventListener('click', () => showPane(button.dataset.nav));
  });

  function markTheme() {
    const current = localStorage.getItem('lynnas-theme') || 'auto';
    body.querySelectorAll('[data-theme]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.theme === current);
    });
  }

  async function loadSettings() {
    try {
      const data = await api.get('/api/settings');
      $('[data-device]').value = data.deviceName || '';
      $('[data-volume-label]').value = data.volumeLabel || '';
      $('[data-volume-note]').value = data.volumeNote || '';
      $('[data-version]').textContent = `${data.appName} v${data.version}`;
      $('[data-device-name]').textContent = data.deviceName || data.appName;
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function loadOverview() {
    try {
      const data = await api.get('/api/system/overview');
      if (!alive) return;
      $('[data-device-sub]').innerHTML = `${esc(data.device.hostname)} · ${esc(data.device.platform)} · 已运行 ${esc(uptimeText(data.device.uptime))}`;
      $('[data-hardware]').innerHTML = `
        <dt>处理器</dt><dd>${esc(data.device.cpuModel)}</dd>
        <dt>核心 / 负载</dt><dd>${data.device.cpus} 核 · ${data.load[0].toFixed(2)}</dd>
        <dt>内存</dt><dd>${data.mem.usage}% 已用</dd>
        <dt>网络</dt><dd>↑ ${(data.net.txRate / 1024).toFixed(1)} KB/s · ↓ ${(data.net.rxRate / 1024).toFixed(1)} KB/s</dd>
        <dt>系统 / 架构</dt><dd>${esc(data.device.arch)} · Node ${esc(data.device.node)}</dd>
        <dt>时区</dt><dd>${esc(data.timezone)}</dd>`;
      const halo = body.querySelector('[data-pane="device"] .ring');
      if (halo) halo.style.setProperty('--value', data.volume.usage);
      const center = body.querySelector('[data-pane="device"] .ring-center strong');
      if (center) center.textContent = `${data.volume.usage}%`;
      $('[data-sys-space]').innerHTML = `
        <dt>存储卷</dt><dd>${data.volume.usage}% 已用</dd>
        <dt>已用 / 总量</dt><dd>${(data.volume.used / 1024 ** 4).toFixed(2)} TB / ${(data.volume.total / 1024 ** 4).toFixed(2)} TB</dd>
        <dt>CPU</dt><dd>${data.cpu.usage}%</dd>`;
    } catch {
      /* 关于信息失败不阻塞 */
    }
  }

  async function loadStorage() {
    try {
      const data = await api.get('/api/system/storage');
      if (!alive) return;
      const ringEl = body.querySelector('[data-pane="storage"] .ring');
      if (ringEl) ringEl.style.setProperty('--value', data.volume.usage);
      const center = body.querySelector('[data-pane="storage"] .ring-center strong');
      if (center) center.textContent = `${data.volume.usage}%`;
      $('[data-storage-kv]').innerHTML = `
        <dt>卷名称</dt><dd>${esc(data.volume.label)}</dd>
        <dt>说明</dt><dd>${esc(data.volume.note)}</dd>
        <dt>已用 / 可用</dt><dd>${(data.volume.used / 1024 ** 4).toFixed(2)} TB / ${(data.volume.free / 1024 ** 4).toFixed(2)} TB</dd>
        <dt>文件 / 文件夹</dt><dd>${data.volume.counts.files} / ${data.volume.counts.folders}</dd>
        <dt>照片</dt><dd>${data.volume.photos} 张</dd>`;
      $('[data-disks]').innerHTML = data.disks
        .map(
          (disk) => `<div class="disk-row">
            <div class="disk-head"><strong>${esc(disk.device)}</strong><span class="disk-tag">${disk.isVolume ? '数据卷所在' : disk.isSystem ? '系统盘' : '磁盘'}</span></div>
            <p class="disk-meta">${esc(disk.mount)} · ${esc(disk.fsType)} · ${(disk.total / 1024 ** 3).toFixed(1)} GB</p>
            <div class="bar"><i style="width:${disk.usage}%"></i></div>
            <p class="disk-meta">已用 ${(disk.used / 1024 ** 3).toFixed(1)} GB · ${disk.usage}%</p>
          </div>`
        )
        .join('') || '<p class="muted">没有读到磁盘信息</p>';
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function loadAbout() {
    try {
      const data = await api.get('/api/system/overview');
      if (!alive) return;
      $('[data-about]').innerHTML = `
        <dt>设备名称</dt><dd>${esc(data.device.name)}</dd>
        <dt>主机名</dt><dd>${esc(data.device.hostname)}</dd>
        <dt>操作系统</dt><dd>${esc(data.device.platform)}</dd>
        <dt>处理器</dt><dd>${esc(data.device.cpuModel)}</dd>
        <dt>架构 / 运行时</dt><dd>${esc(data.device.arch)} · Node ${esc(data.device.node)}</dd>
        <dt>已运行</dt><dd>${esc(uptimeText(data.device.uptime))}</dd>
        <dt>存储卷</dt><dd>${esc(data.device.name)} · ${data.volume.usage}% 已用</dd>`;
    } catch {
      /* 关于信息失败不阻塞 */
    }
  }

  $('[data-save]').addEventListener('click', async () => {
    try {
      await api.patch('/api/settings', {
        deviceName: $('[data-device]').value.trim(),
        volumeLabel: $('[data-volume-label]').value.trim(),
        volumeNote: $('[data-volume-note]').value.trim(),
      });
      toast('已保存');
      $('[data-device-name]').textContent = $('[data-device]').value.trim() || 'LynNAS';
      const brand = document.querySelector('.rail-name, .topbar .brand-name');
      if (brand) brand.textContent = $('[data-device]').value.trim() || 'LynNAS';
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  body.querySelectorAll('[data-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      applyTheme(button.dataset.theme);
      markTheme();
    });
  });

  $('[data-password]').addEventListener('click', async () => {
    const currentPassword = $('[data-current]').value;
    const newPassword = $('[data-new]').value;
    const confirm = $('[data-confirm]').value;
    if (newPassword !== confirm) {
      toast('两次输入的新密码不一致', 'error');
      return;
    }
    try {
      await api.post('/api/auth/password', { currentPassword, newPassword });
      toast('密码已更新');
      $('[data-current]').value = '';
      $('[data-new]').value = '';
      $('[data-confirm]').value = '';
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  markTheme();
  loadSettings();
  loadOverview();
  loadStorage();
  loadAbout();

  return () => {
    alive = false;
  };
}
