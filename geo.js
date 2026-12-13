'use strict';
/**
 * IP 归属地离线查询（ip2region xdb 格式，零依赖）。
 * 数据文件 ip2region_v4.xdb 来自 https://github.com/lionsoul2014/ip2region
 * 只支持 IPv4；内网/保留地址直接返回「内网」，查不到返回「未知」。
 */
const fs = require('fs');
const path = require('path');

const HEADER_LEN = 256;
const VECTOR_INDEX_LEN = 256 * 256 * 8;
const SEGMENT_INDEX_LEN = 14;

let cachedFile = null;
let cachedBuffer = null;

function loadBuffer(file) {
  if (cachedFile === file && cachedBuffer) return cachedBuffer;
  cachedBuffer = fs.readFileSync(file);
  cachedFile = file;
  return cachedBuffer;
}

function ipToLong(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function isPrivate(ip) {
  const n = ipToLong(ip);
  if (n === null) {
    return ip === '::1' || ip.toLowerCase().startsWith('fe80:') || ip.toLowerCase().startsWith('fc') || ip.toLowerCase().startsWith('fd');
  }
  const a = Math.floor(n / 16777216);
  const b = Math.floor(n / 65536) % 256;
  return a === 10 || a === 127 || a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127);
}

function formatRegion(raw) {
  const parts = raw.split('|').map((s) => s.trim()).filter((s) => s && s !== '0');
  if (parts.length > 1 && /^[A-Z]{2}$/.test(parts[parts.length - 1])) parts.pop(); // 去掉末尾国家代码
  const deduped = parts.filter((s, i) => s !== parts[i - 1]);
  return deduped.length ? deduped.join(' ') : '未知';
}

/**
 * 返回 lookup(ip) => 归属地字符串；数据文件不存在时返回 null（调用方降级为只记 IP）。
 */
function createGeoLookup(file) {
  const xdbFile = file || path.join(__dirname, 'ip2region_v4.xdb');
  let buffer;
  try {
    buffer = loadBuffer(xdbFile);
  } catch {
    return null;
  }
  if (buffer.length < HEADER_LEN + VECTOR_INDEX_LEN) return null;

  const cache = new Map();
  return function lookup(ip) {
    if (!ip) return '未知';
    if (isPrivate(ip)) return '内网';
    if (cache.has(ip)) return cache.get(ip);

    let result = '未知';
    const ipLong = ipToLong(ip);
    if (ipLong !== null) {
      const first = Math.floor(ipLong / 16777216);
      const second = Math.floor(ipLong / 65536) % 256;
      const vectorOffset = HEADER_LEN + ((first << 8) + second) * 8;
      let sPtr = buffer.readUInt32LE(vectorOffset);
      let ePtr = buffer.readUInt32LE(vectorOffset + 4);
      while (sPtr <= ePtr) {
        const mid = sPtr + Math.floor((ePtr - sPtr) / SEGMENT_INDEX_LEN / 2) * SEGMENT_INDEX_LEN;
        const sip = buffer.readUInt32LE(mid);
        const eip = buffer.readUInt32LE(mid + 4);
        if (ipLong < sip) {
          ePtr = mid - SEGMENT_INDEX_LEN;
        } else if (ipLong > eip) {
          sPtr = mid + SEGMENT_INDEX_LEN;
        } else {
          const dataLen = buffer.readUInt16LE(mid + 8);
          const dataPtr = buffer.readUInt32LE(mid + 10);
          result = formatRegion(buffer.toString('utf8', dataPtr, dataPtr + dataLen));
          break;
        }
      }
    }
    if (cache.size > 10000) cache.clear();
    cache.set(ip, result);
    return result;
  };
}

module.exports = { createGeoLookup, formatRegion, isPrivate };
