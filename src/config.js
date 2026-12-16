import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.TZ) process.env.TZ = 'Asia/Shanghai';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

// 轻量 .env：不覆盖已有环境变量，不引第三方依赖
const envFile = join(root, '.env');
try {
  const raw = readFileSync(envFile, 'utf8');
  for (const line of raw.split('\n')) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const index = text.indexOf('=');
    if (index < 0) continue;
    const key = text.slice(0, index).trim();
    const value = text.slice(index + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) process.env[key] = value;
  }
} catch {
  /* 没有 .env 就用默认值 */
}

const env = process.env;
const dataDir = resolve(root, env.DATA_DIR || 'data');

export const config = {
  root,
  appName: env.APP_NAME || 'LynNAS',
  version: '2.5.0',
  port: Number(env.PORT || 3200),
  host: env.HOST || '127.0.0.1',
  dataDir,
  dbPath: env.DB_PATH ? resolve(env.DB_PATH) : join(dataDir, 'nas.db'),
  volumeDir: env.VOLUME_DIR ? resolve(env.VOLUME_DIR) : join(dataDir, 'volume'),
  trashDir: env.TRASH_DIR ? resolve(env.TRASH_DIR) : join(dataDir, 'trash'),
  webdavPort: Number(env.WEBDAV_PORT || 0),
  webdavHost: env.WEBDAV_HOST || '127.0.0.1',
  snapshotsDir: env.SNAPSHOTS_DIR ? resolve(env.SNAPSHOTS_DIR) : join(dataDir, 'snapshots'),
  trashRetentionDays: Number(env.TRASH_RETENTION_DAYS ?? 30),
  maxUploadBytes: Number(env.MAX_UPLOAD_MB || 1024) * 1024 * 1024,
  sessionDays: Number(env.SESSION_DAYS || 7),
  adminEmail: env.ADMIN_EMAIL || 'admin@nas.local',
  adminPassword: env.ADMIN_PASSWORD || 'Nas@12345',
  adminName: env.ADMIN_NAME || '林晓',
  deviceName: env.DEVICE_NAME || 'LynNAS 家庭存储',
  allowDefaultAdminRemote: env.ALLOW_DEFAULT_ADMIN_REMOTE === 'true',
};
