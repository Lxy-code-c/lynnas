import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { once } from 'node:events';
import { HttpError, SECURITY_HEADERS } from './http.js';
import { safePath } from './files.js';

const MAX_ENTRIES = 5000;
const MAX_BYTES = 3.5 * 1024 ** 3; // ZIP32 上限之内留点余量

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer, seed = 0) {
  let crc = (seed ^ -1) >>> 0;
  for (let i = 0; i < buffer.length; i += 1) crc = (CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  return (crc ^ -1) >>> 0;
}

function dosStamp(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function localHeader(name, mtime) {
  const stamp = dosStamp(mtime);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0x0808, 6); // UTF-8 文件名 + 数据描述符
  head.writeUInt16LE(0, 8); // store，不压缩
  head.writeUInt16LE(stamp.time, 10);
  head.writeUInt16LE(stamp.date, 12);
  head.writeUInt32LE(0, 14);
  head.writeUInt32LE(0, 18);
  head.writeUInt32LE(0, 22);
  head.writeUInt16LE(name.length, 26);
  head.writeUInt16LE(0, 28);
  return Buffer.concat([head, name]);
}

function descriptor(crc, size) {
  const buf = Buffer.alloc(16);
  buf.writeUInt32LE(0x08074b50, 0);
  buf.writeUInt32LE(crc, 4);
  buf.writeUInt32LE(size, 8);
  buf.writeUInt32LE(size, 12);
  return buf;
}

function centralHeader(entry) {
  const stamp = dosStamp(entry.mtime);
  const head = Buffer.alloc(46);
  head.writeUInt32LE(0x02014b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(20, 6);
  head.writeUInt16LE(0x0808, 8);
  head.writeUInt16LE(0, 10);
  head.writeUInt16LE(stamp.time, 12);
  head.writeUInt16LE(stamp.date, 14);
  head.writeUInt32LE(entry.crc, 16);
  head.writeUInt32LE(entry.size, 20);
  head.writeUInt32LE(entry.size, 24);
  head.writeUInt16LE(entry.nameBuf.length, 28);
  head.writeUInt16LE(0, 30);
  head.writeUInt16LE(0, 32);
  head.writeUInt16LE(0, 34);
  head.writeUInt16LE(0, 36);
  head.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  head.writeUInt32LE(entry.offset, 42);
  return Buffer.concat([head, entry.nameBuf]);
}

async function write(res, buffer) {
  if (res.destroyed) throw new Error('client closed');
  if (!res.write(buffer)) await once(res, 'drain');
}

/**
 * 把一个目录（或多条路径）展开成 ZIP 条目。
 * 只读普通文件，跳过符号链接和隐藏文件，超过上限直接 413，别把内存/磁盘拖垮。
 */
export async function collectZipEntries(volumeDir, relPaths, { prefixRoot = true } = {}) {
  const entries = [];
  const usedNames = new Set();
  let total = 0;

  // 多个同名文件/目录放在一个包里时，自动加 (2)、(3)，否则解压会互相覆盖
  const uniqueName = (name) => {
    if (!usedNames.has(name)) return name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let i = 2;
    while (usedNames.has(`${stem} (${i})${ext}`)) i += 1;
    return `${stem} (${i})${ext}`;
  };

  const add = async (abs, name, info) => {
    if (entries.length >= MAX_ENTRIES) throw new HttpError(413, 'ZIP_TOO_MANY_FILES', `打包文件数超过 ${MAX_ENTRIES} 个`);
    total += info.size;
    if (total > MAX_BYTES) throw new HttpError(413, 'ZIP_TOO_LARGE', '打包内容超过 3.5 GB，请分批下载');
    const finalName = uniqueName(name);
    usedNames.add(finalName);
    entries.push({ abs, name: finalName, size: info.size, mtime: info.mtime });
  };

  const walk = async (abs, rel) => {
    const info = await lstat(abs);
    if (info.isSymbolicLink()) return;
    if (info.isFile()) {
      await add(abs, rel, info);
      return;
    }
    if (!info.isDirectory()) return;
    const children = await readdir(abs, { withFileTypes: true });
    children.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    for (const child of children) {
      if (child.name.startsWith('.')) continue;
      if (child.isSymbolicLink()) continue;
      await walk(join(abs, child.name), `${rel}/${child.name}`);
    }
  };

  for (const relPath of relPaths) {
    const abs = safePath(volumeDir, relPath);
    const info = await lstat(abs);
    if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不能打包符号链接');
    if (info.isFile()) {
      await add(abs, basename(abs), info);
    } else if (info.isDirectory()) {
      const rootName = prefixRoot ? basename(abs) || '存储空间' : '';
      const children = await readdir(abs, { withFileTypes: true });
      children.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
      for (const child of children) {
        if (child.name.startsWith('.')) continue;
        if (child.isSymbolicLink()) continue;
        await walk(join(abs, child.name), rootName ? `${rootName}/${child.name}` : child.name);
      }
    }
  }
  return entries;
}

/** 边读边写，不落地临时文件；store 模式，CPU 几乎为零。 */
export async function streamZip(res, entries, filename = 'lynnas.zip') {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });

  let offset = 0;
  for (const entry of entries) {
    entry.nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    entry.offset = offset;
    const head = localHeader(entry.nameBuf, entry.mtime);
    await write(res, head);
    offset += head.length;

    let crc = 0;
    let written = 0;
    for await (const chunk of createReadStream(entry.abs)) {
      crc = crc32(chunk, crc);
      written += chunk.length;
      await write(res, chunk);
      offset += chunk.length;
    }
    if (written !== entry.size) throw new HttpError(409, 'FILE_CHANGED', `${entry.name} 在打包过程中被修改了，请重试`);
    entry.crc = crc;
    const tail = descriptor(crc, written);
    await write(res, tail);
    offset += tail.length;
  }

  const centralStart = offset;
  for (const entry of entries) {
    const head = centralHeader(entry);
    await write(res, head);
    offset += head.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);
  await write(res, end);
  res.end();
}

export const ZIP_LIMITS = { MAX_ENTRIES, MAX_BYTES };
