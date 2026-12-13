'use strict';
/**
 * wecom-proxy: 企业微信应用通知反向代理（青龙 / 呆呆面板通用）
 * 零依赖，只用 Node 标准库。
 *
 * 面板把默认的 https://qyapi.weixin.qq.com 换成本服务地址后，
 * 请求经本机转发，企业微信看到的出口 IP = 本机固定 IP，
 * 把这个 IP 填进企业微信自建应用的「企业可信 IP」即可。
 *
 * 安全设计：
 * - 只放行白名单接口，其余 404，不做开放代理
 * - 日志永不记录 query string（里面有 corpsecret / access_token）
 * - 可选 SECRET_PATH：面板基础地址带一段随机路径才放行
 * - 可选 ALLOWED_IPS：只允许指定来源 IP / CIDR 调用
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const { URL } = require('url');
const { createGeoLookup } = require('./geo');

const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
]);


/**
 * 启动时自动读取同目录 .env。已存在的环境变量优先，不会被 .env 覆盖。
 */
function loadDotEnv(file) {
  const envFile = file || process.env.ENV_FILE || path.join(__dirname, '.env');
  let text;
  try {
    text = fs.readFileSync(envFile, 'utf8');
  } catch {
    return false;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = value;
  }
  return true;
}

function parseList(v) {
  return (v || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function normalizeSecretPath(v) {
  let p = (v || '').trim();
  if (!p) return '';
  if (!p.startsWith('/')) p = '/' + p;
  return p.replace(/\/+$/, '');
}

function buildAllowList(allowedIps) {
  if (!allowedIps.length) return null;
  const list = new net.BlockList();
  for (const item of allowedIps) {
    if (item.includes('/')) {
      const [addr, prefix] = item.split('/');
      list.addSubnet(addr, Number(prefix), net.isIPv6(addr) ? 'ipv6' : 'ipv4');
    } else {
      list.addAddress(item, net.isIPv6(item) ? 'ipv6' : 'ipv4');
    }
  }
  return list;
}

function formatTime(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim().replace(/^::ffff:/, '');
  }
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function createServer(config = {}) {
  const upstream = new URL(config.upstream || process.env.UPSTREAM || 'https://qyapi.weixin.qq.com');
  const allowedPaths = new Set(
    config.allowedPaths || parseList(process.env.ALLOWED_PATHS) .length
      ? (config.allowedPaths || parseList(process.env.ALLOWED_PATHS))
      : ['/cgi-bin/gettoken', '/cgi-bin/message/send', '/cgi-bin/media/upload']
  );
  const secretPath = normalizeSecretPath(config.secretPath ?? process.env.SECRET_PATH);
  const trustProxy = config.trustProxy ?? (process.env.TRUST_PROXY === '1');
  const allowList = buildAllowList(config.allowedIps || parseList(process.env.ALLOWED_IPS));
  const maxBody = (config.maxBodyMb ?? Number(process.env.MAX_BODY_MB || 20)) * 1024 * 1024;
  const timeoutMs = config.timeoutMs ?? Number(process.env.UPSTREAM_TIMEOUT_MS || 15000);
  const log = config.log || ((line) => console.log(line));
  const geoLookup = config.geoLookup !== undefined
    ? config.geoLookup
    : (process.env.GEO_LOOKUP === '0' ? null : createGeoLookup());

  return http.createServer((req, res) => {
    const started = Date.now();
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' });
      return res.end('bad request');
    }
    const finish = (status) => {
      // 只记路径，永不记 query，避免 Secret / access_token 进日志；
      // SECRET_PATH 本身也打码，避免随机串留在日志里
      const safePath = secretPath && pathname.startsWith(secretPath)
        ? '/***' + pathname.slice(secretPath.length)
        : pathname;
      const ip = clientIp(req, trustProxy);
      const region = geoLookup ? geoLookup(ip) : null;
      const ipText = region ? `${ip}（${region}）` : ip;
      log(`${formatTime()} ${ipText} ${req.method} ${safePath} ${status} ${Date.now() - started}ms`);
    };

    if (pathname === '/healthz' || (secretPath && pathname === secretPath + '/healthz')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return finish(200);
    }

    if (allowList) {
      const ip = clientIp(req, trustProxy);
      const type = net.isIPv6(ip) ? 'ipv6' : 'ipv4';
      if (!net.isIP(ip) || !allowList.check(ip, type)) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        res.end('forbidden');
        return finish(403);
      }
    }

    let targetPath = pathname;
    if (secretPath) {
      if (!pathname.startsWith(secretPath + '/')) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return finish(404);
      }
      targetPath = pathname.slice(secretPath.length);
    }

    if (!allowedPaths.has(targetPath) || !['GET', 'POST'].includes(req.method)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return finish(404);
    }

    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBody) {
        res.writeHead(413, { 'content-type': 'text/plain' });
        res.end('payload too large');
        finish(413);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      const body = Buffer.concat(chunks);
      const query = new URL(req.url, 'http://localhost').search;
      const upstreamPath = (upstream.pathname.replace(/\/$/, '') + targetPath + query) || targetPath;
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (!HOP_HEADERS.has(k.toLowerCase())) headers[k] = v;
      }
      headers.host = upstream.host;
      if (body.length) headers['content-length'] = body.length;

      const lib = upstream.protocol === 'http:' ? http : https;
      const upReq = lib.request({
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || (upstream.protocol === 'http:' ? 80 : 443),
        path: upstreamPath,
        method: req.method,
        headers,
        timeout: timeoutMs,
      }, (upRes) => {
        const outHeaders = {};
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (!HOP_HEADERS.has(k.toLowerCase())) outHeaders[k] = v;
        }
        res.writeHead(upRes.statusCode, outHeaders);
        upRes.pipe(res);
        upRes.on('end', () => finish(upRes.statusCode));
      });
      upReq.on('timeout', () => upReq.destroy(new Error('upstream timeout')));
      upReq.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end('{"errcode":-1,"errmsg":"wecom-proxy upstream error"}');
        } else {
          res.end();
        }
        finish(502);
      });
      if (body.length) upReq.write(body);
      upReq.end();
    });
  });
}

if (require.main === module) {
  if (loadDotEnv()) console.log('loaded .env');
  const port = Number(process.env.PORT || 9000);
  const host = process.env.HOST || '0.0.0.0';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`wecom-proxy listening on ${host}:${port}`);
    console.log(`upstream: ${process.env.UPSTREAM || 'https://qyapi.weixin.qq.com'}`);
    console.log(`secret path: ${process.env.SECRET_PATH ? 'enabled' : 'disabled'}`);
    if (process.env.SECRET_PATH === 'change-me-to-random-string') {
      console.log('WARNING: SECRET_PATH 还是示例默认值 change-me-to-random-string，等于没有防护，立刻换成 openssl rand -hex 16 生成的随机串');
    }
    console.log(`allowed ips: ${process.env.ALLOWED_IPS || 'any (建议设置 SECRET_PATH 或 ALLOWED_IPS)'}`);
    console.log(`geo lookup: ${process.env.GEO_LOOKUP === '0' ? 'disabled' : 'enabled (ip2region offline)'}`);
  });
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => server.close(() => process.exit(0)));
  }
}

module.exports = { createServer, loadDotEnv, formatTime };
