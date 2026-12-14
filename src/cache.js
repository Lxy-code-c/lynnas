/**
 * 极简 TTL 缓存：给目录扫描这类昂贵操作用，避免轮询把整卷走一遍。
 * 只在本进程内有效，进程重启自动失效。
 */
const store = new Map();

export async function cached(key, ttlMs, producer) {
  const hit = store.get(key);
  const now = Date.now();
  if (hit && hit.expires > now) return hit.value;
  const value = await producer();
  store.set(key, { value, expires: now + ttlMs });
  return value;
}

export function invalidate(prefix = '') {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expires <= now) store.delete(key);
  }
}, 60 * 1000).unref();
