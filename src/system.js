import { readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';

const prev = { cpu: null, cores: null, net: null, at: 0 };
const last = { usage: 0, cores: [], at: 0 };

function readCpuTimes() {
  const lines = readFileSync('/proc/stat', 'utf8').split('\n');
  const parse = (line) => {
    const parts = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (parts[3] || 0) + (parts[4] || 0);
    const total = parts.reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);
    return { idle, total };
  };
  const overall = parse(lines[0]);
  const cores = lines.filter((l) => /^cpu\d+\s/.test(l)).map(parse);
  return { overall, cores };
}

function pct(cur, before) {
  if (!before) return 0;
  const total = cur.total - before.total;
  const idle = cur.idle - before.idle;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((1 - idle / total) * 100)));
}

function readMem() {
  const info = {};
  for (const line of readFileSync('/proc/meminfo', 'utf8').split('\n')) {
    const [key, rest] = line.split(':');
    if (!rest) continue;
    info[key] = Number(rest.trim().split(/\s+/)[0]) * 1024;
  }
  const total = info.MemTotal || os.totalmem();
  const available = info.MemAvailable ?? info.MemFree ?? os.freemem();
  const used = total - available;
  return {
    total,
    used,
    available,
    free: info.MemFree || 0,
    buffers: info.Buffers || 0,
    cached: info.Cached || 0,
    swapTotal: info.SwapTotal || 0,
    swapUsed: (info.SwapTotal || 0) - (info.SwapFree || 0),
    usage: total ? Math.round((used / total) * 100) : 0,
  };
}

function readNet() {
  let rx = 0;
  let tx = 0;
  for (const line of readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
    const index = line.indexOf(':');
    if (index < 0) continue;
    const name = line.slice(0, index).trim();
    if (name === 'lo') continue;
    const nums = line.slice(index + 1).trim().split(/\s+/).map(Number);
    rx += nums[0] || 0;
    tx += nums[8] || 0;
  }
  const now = Date.now();
  let rxRate = 0;
  let txRate = 0;
  if (prev.net && now > prev.at) {
    const seconds = (now - prev.at) / 1000;
    rxRate = Math.max(0, Math.round((rx - prev.net.rx) / seconds));
    txRate = Math.max(0, Math.round((tx - prev.net.tx) / seconds));
  }
  prev.net = { rx, tx };
  return { rx, tx, rxRate, txRate };
}

const REAL_FS = new Set(['ext4', 'ext3', 'xfs', 'btrfs', 'f2fs', 'zfs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk']);

function readDisks(volumeDir) {
  const seen = new Set();
  const disks = [];
  for (const line of readFileSync('/proc/mounts', 'utf8').split('\n')) {
    const [device, mount, fsType] = line.split(' ');
    if (!device || !mount || !REAL_FS.has(fsType)) continue;
    if (seen.has(device)) continue;
    try {
      const info = statfsSync(mount);
      const total = info.blocks * info.bsize;
      if (!total) continue;
      const free = info.bavail * info.bsize;
      const used = total - info.bsize * info.bfree;
      seen.add(device);
      disks.push({
        device,
        mount,
        fsType,
        total,
        used,
        free,
        usage: Math.round((used / total) * 100),
        isSystem: mount === '/',
        isVolume: volumeDir === mount || volumeDir.startsWith(`${mount.replace(/\/$/, '')}/`),
      });
    } catch {
      /* 权限不足或挂载点已卸载 */
    }
  }
  return disks.slice(0, 8);
}

function volumeInfo(volumeDir) {
  try {
    const info = statfsSync(volumeDir);
    const total = info.blocks * info.bsize;
    const free = info.bavail * info.bsize;
    const used = total - info.bsize * info.bfree;
    return { total, used, free, usage: total ? Math.round((used / total) * 100) : 0 };
  } catch {
    return { total: 0, used: 0, free: 0, usage: 0 };
  }
}

export function systemOverview({ volumeDir, deviceName }) {
  const now = Date.now();
  const cpu = readCpuTimes();
  // 两个页面可能同时请求，600ms 内复用上一次采样，避免把毫秒差算成 100%
  let cpuUsage = last.usage;
  let coreUsage = last.cores;
  if (!prev.cpu || now - prev.at >= 600) {
    cpuUsage = prev.cpu ? pct(cpu.overall, prev.cpu) : Math.round((1 - cpu.overall.idle / cpu.overall.total) * 100);
    coreUsage = cpu.cores.map((core, i) => (prev.cores?.[i] ? pct(core, prev.cores[i]) : 0));
    prev.cpu = cpu.overall;
    prev.cores = cpu.cores;
    prev.at = now;
    last.usage = cpuUsage;
    last.cores = coreUsage;
  }

  const mem = readMem();
  const net = readNet();
  const load = os.loadavg().map((n) => Math.round(n * 100) / 100);
  return {
    device: {
      name: deviceName,
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      node: process.version,
      uptime: Math.round(os.uptime()),
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model?.trim() || '未知处理器',
    },
    cpu: { usage: cpuUsage, cores: coreUsage, count: os.cpus().length },
    mem,
    load,
    net,
    disks: readDisks(volumeDir),
    volume: volumeInfo(volumeDir),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: new Date().toISOString(),
  };
}
