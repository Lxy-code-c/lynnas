import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';

const cache = { at: 0, data: null };

function run(cmd, args, timeout = 1200) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? out.trim() : null);
    });
  });
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** /proc/mdstat 里的软 RAID 阵列；没有 md 内核模块时为空。 */
async function readRaid() {
  let text = '';
  try {
    text = await readFile('/proc/mdstat', 'utf8');
  } catch {
    return { supported: false, arrays: [] };
  }
  const arrays = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^(md\d+)\s*:\s*(\S+)\s+(\S+)\s+(.*)$/);
    if (!match) continue;
    const [, name, status, level, rest] = match;
    const devices = rest.split(/\s+/).filter((token) => /\[[0-9]+\]/.test(token));
    arrays.push({
      name,
      level: level === 'raid0' ? 'RAID 0' : level.replace(/^raid/, 'RAID ').toUpperCase(),
      status: status === 'active' ? '正常' : status,
      degraded: /_/.test(rest),
      devices: devices.length,
      members: devices.map((token) => token.replace(/\[[0-9]+\]/g, '')),
    });
  }
  return { supported: true, arrays };
}

async function readShares() {
  const sambaInstalled = (await exists('/etc/samba/smb.conf')) || (await exists('/usr/sbin/smbd'));
  const nfsInstalled = (await exists('/etc/exports')) || (await exists('/usr/sbin/rpc.nfsd'));
  const [smbd, nfsd] = await Promise.all([
    sambaInstalled ? run('systemctl', ['is-active', 'smbd']) : null,
    nfsInstalled ? run('systemctl', ['is-active', 'nfs-server']) : null,
  ]);
  return {
    samba: { installed: sambaInstalled, active: smbd === 'active', state: smbd || 'unknown' },
    nfs: { installed: nfsInstalled, active: nfsd === 'active', state: nfsd || 'unknown' },
  };
}

export async function hardwareOverview() {
  if (cache.data && Date.now() - cache.at < 15_000) return cache.data;
  const [raid, shares, mdadm, btrfs] = await Promise.all([
    readRaid(),
    readShares(),
    (async () => (await exists('/sbin/mdadm')) || (await exists('/usr/sbin/mdadm')))(),
    run('btrfs', ['--version']),
  ]);
  const data = {
    raid: { ...raid, mdadm, note: raid.supported ? '' : '当前内核未启用 md 软 RAID（容器/虚拟机常见）' },
    shares: { ...shares, note: shares.samba.installed || shares.nfs.installed ? '' : '尚未安装 Samba / NFS 服务' },
    filesystem: btrfs ? btrfs.split('\n')[0] : null,
  };
  cache.at = Date.now();
  cache.data = data;
  return data;
}
