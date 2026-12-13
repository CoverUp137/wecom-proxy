'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createGeoLookup, formatRegion } = require('../geo');
const { formatTime } = require('../server');

test('离线库查归属地', () => {
  const lookup = createGeoLookup();
  assert.ok(lookup, 'ip2region_v4.xdb 应存在');
  assert.match(lookup('114.114.114.114'), /中国/);
  assert.match(lookup('8.8.8.8'), /United States/);
  assert.strictEqual(lookup('192.168.14.12'), '内网');
  assert.strictEqual(lookup('127.0.0.1'), '内网');
});

test('formatRegion 去掉 0 和国家代码', () => {
  assert.strictEqual(formatRegion('中国|广东省|深圳市|电信|CN'), '中国 广东省 深圳市 电信');
  assert.strictEqual(formatRegion('中国|0|广东省|0|CN'), '中国 广东省');
});

test('formatTime 本地时间格式', () => {
  assert.match(formatTime(new Date(2026, 11, 14, 5, 20, 0)), /^2026-12-14 05:20:00$/);
});
