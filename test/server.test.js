'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createServer } = require('../server');

let upstream, proxy, upstreamPort, proxyPort, lastReq;
const logs = [];

function get(port, path, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method,
      headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

before(async () => {
  upstream = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => data += c);
    req.on('end', () => {
      lastReq = { url: req.url, method: req.method, body: data, host: req.headers.host };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"errcode":0,"access_token":"mock"}');
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = upstream.address().port;
  proxy = createServer({
    upstream: `http://127.0.0.1:${upstreamPort}`,
    secretPath: '/s3cret123',
    log: (l) => logs.push(l),
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  proxyPort = proxy.address().port;
});

after(() => { proxy.close(); upstream.close(); });

test('healthz', async () => {
  const r = await get(proxyPort, '/healthz');
  assert.strictEqual(r.status, 200);
});

test('带 secret 路径转发 gettoken，query 原样保留、路径剥离', async () => {
  const r = await get(proxyPort, '/s3cret123/cgi-bin/gettoken?corpid=ww1&corpsecret=shhh');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(lastReq.url, '/cgi-bin/gettoken?corpid=ww1&corpsecret=shhh');
});

test('不带 secret 路径返回 404', async () => {
  const r = await get(proxyPort, '/cgi-bin/gettoken?corpid=ww1');
  assert.strictEqual(r.status, 404);
});

test('白名单外接口返回 404，不做开放代理', async () => {
  const r = await get(proxyPort, '/s3cret123/cgi-bin/user/list?access_token=x');
  assert.strictEqual(r.status, 404);
});

test('POST message/send 转发 body', async () => {
  const body = JSON.stringify({ touser: '@all', msgtype: 'text', text: { content: 'hi' } });
  const r = await get(proxyPort, '/s3cret123/cgi-bin/message/send?access_token=tok', 'POST', body);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(lastReq.method, 'POST');
  assert.strictEqual(lastReq.body, body);
});

test('日志不含 query / secret', () => {
  assert.ok(!logs.join('\n').includes('corpsecret'));
  assert.ok(!logs.join('\n').includes('shhh'));
  assert.ok(!logs.join('\n').includes('s3cret123'));
});

test('loadDotEnv 读取 .env 且不覆盖已有环境变量', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { loadDotEnv } = require('../server');
  const file = path.join(os.tmpdir(), `wecom-proxy-test-${process.pid}.env`);
  fs.writeFileSync(file, '# comment\nSECRET_PATH=from-dotenv\nPORT=12345\nQUOTED="a b"\n');
  process.env.SECRET_PATH = 'already-set';
  delete process.env.PORT;
  delete process.env.QUOTED;
  try {
    assert.strictEqual(loadDotEnv(file), true);
    assert.strictEqual(process.env.SECRET_PATH, 'already-set');
    assert.strictEqual(process.env.PORT, '12345');
    assert.strictEqual(process.env.QUOTED, 'a b');
    assert.strictEqual(loadDotEnv(file + '.missing'), false);
  } finally {
    fs.unlinkSync(file);
    delete process.env.SECRET_PATH;
    delete process.env.PORT;
    delete process.env.QUOTED;
  }
});
