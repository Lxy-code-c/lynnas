import { api } from '../api.js';
import { esc, formatRate, formatSize, icon, uptimeText } from '../ui.js';

const HISTORY = 40;

function sparkline(values, color) {
  if (!values.length) return '';
  const max = Math.max(1, ...values);
  const width = 240;
  const height = 46;
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values
    .map((value, index) => `${(index * step).toFixed(1)},${(height - (value / max) * (height - 6) - 3).toFixed(1)}`)
    .join(' ');
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
  </svg>`;
}

export default function renderMonitor(body) {
  const history = { cpu: [], rx: [], tx: [] };
  let alive = true;
  let timer = null;

  body.innerHTML = `
    <div class="app-pad">
      <div class="grid-2" style="margin-bottom:12px">
        <div class="card stat-card">
          <div class="ring" data-cpu-ring style="--value:0;--ring-size:104px">
            <div class="ring-center"><strong data-cpu-val>--</strong><span>CPU 占用</span></div>
          </div>
          <div class="stat-text">
            <h5>处理器</h5>
            <div class="stat-main" data-cpu-name style="font-size:13px">—</div>
            <div class="stat-sub" data-cpu-sub>—</div>
          </div>
        </div>
        <div class="card app-pad">
          <div class="section-title"><h4>网络吞吐</h4><span data-net-now>—</span></div>
          <div data-net-spark></div>
          <div class="disk-foot" style="margin-top:4px"><span data-rx>下行 —</span><span data-tx>上行 —</span></div>
        </div>
      </div>

      <div class="section-title"><h4>每个核心</h4><span data-core-note></span></div>
      <div class="core-grid" data-cores style="margin-bottom:14px"></div>

      <div class="grid-2">
        <div class="card app-pad">
          <div class="section-title"><h4>内存</h4><span data-mem-pct></span></div>
          <div class="bar" data-mem-bar><i style="width:0%"></i></div>
          <dl class="kv" style="margin-top:12px" data-mem-detail></dl>
        </div>
        <div class="card app-pad">
          <div class="section-title"><h4>系统负载</h4><span data-uptime></span></div>
          <dl class="kv" data-load></dl>
        </div>
      </div>
    </div>`;

  const $ = (selector) => body.querySelector(selector);

  function paint(data) {
    const { cpu, mem, load, net, device } = data;
    history.cpu.push(cpu.usage);
    history.rx.push(net.rxRate);
    history.tx.push(net.txRate);
    Object.values(history).forEach((list) => {
      if (list.length > HISTORY) list.shift();
    });

    $('[data-cpu-ring]').style.setProperty('--value', cpu.usage);
    $('[data-cpu-val]').textContent = `${cpu.usage}%`;
    $('[data-cpu-name]').textContent = device.cpuModel;
    $('[data-cpu-sub]').textContent = `${device.cpus} 核 · ${esc(device.platform)}`;
    $('[data-core-note]').textContent = `${cpu.count} 个逻辑核心`;

    $('[data-cores]').innerHTML = cpu.cores
      .map(
        (value, index) => `
        <div class="core">
          <div class="core-head"><span>CPU ${index}</span><strong>${value}%</strong></div>
          <div class="bar"><i style="width:${Math.max(1.5, value)}%"></i></div>
        </div>`
      )
      .join('');

    $('[data-net-spark]').innerHTML = `
      <div class="stat-sub" style="margin-bottom:2px">下行</div>
      ${sparkline(history.rx, 'var(--accent)')}
      <div class="stat-sub" style="margin:4px 0 2px">上行</div>
      ${sparkline(history.tx, 'var(--info)')}`;
    $('[data-net-now]').textContent = `${formatRate(net.rxRate)} ↓ / ${formatRate(net.txRate)} ↑`;
    $('[data-rx]').textContent = `累计收 ${formatSize(net.rx)}`;
    $('[data-tx]').textContent = `累计发 ${formatSize(net.tx)}`;

    $('[data-mem-pct]').textContent = `${mem.usage}%`;
    $('[data-mem-bar]').innerHTML = `<i style="width:${Math.max(1.5, mem.usage)}%"></i>`;
    $('[data-mem-detail]').innerHTML = `
      <dt>已用</dt><dd>${formatSize(mem.used)}</dd>
      <dt>可用</dt><dd>${formatSize(mem.available)}</dd>
      <dt>缓存 / 缓冲</dt><dd>${formatSize(mem.cached)} / ${formatSize(mem.buffers)}</dd>
      <dt>交换分区</dt><dd>${mem.swapTotal ? `${formatSize(mem.swapUsed)} / ${formatSize(mem.swapTotal)}` : '未启用'}</dd>
      <dt>总量</dt><dd>${formatSize(mem.total)}</dd>`;

    $('[data-load]').innerHTML = `
      <dt>1 分钟</dt><dd>${load[0].toFixed(2)}</dd>
      <dt>5 分钟</dt><dd>${load[1].toFixed(2)}</dd>
      <dt>15 分钟</dt><dd>${load[2].toFixed(2)}</dd>
      <dt>已运行</dt><dd>${uptimeText(device.uptime)}</dd>`;
    $('[data-uptime]').textContent = `每 2 秒刷新`;
  }

  async function tick() {
    try {
      const data = await api.get('/api/system/overview');
      if (!alive) return;
      paint(data);
    } catch (error) {
      const note = $('[data-net-now]');
      if (note) note.textContent = '刷新失败';
      console.error(error);
    }
  }

  tick();
  timer = setInterval(tick, 2000);

  return () => {
    alive = false;
    clearInterval(timer);
  };
}
