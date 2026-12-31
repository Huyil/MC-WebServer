import test from 'node:test';
import assert from 'node:assert/strict';
import { daemonBaseFrom } from '../server/mcsm/client.ts';

test('wss:// 票据地址要转成 https://，不能把 wss 当主机名', () => {
  assert.equal(daemonBaseFrom('wss://mc.blackyin.xyz:35555'), 'https://mc.blackyin.xyz:35555');
});

test('ws:// / 裸 host:port / http(s):// 都能归一', () => {
  assert.equal(daemonBaseFrom('ws://10.0.0.5:24444'), 'http://10.0.0.5:24444');
  assert.equal(daemonBaseFrom('10.0.0.5:24444'), 'http://10.0.0.5:24444');
  assert.equal(daemonBaseFrom('https://panel.example.com'), 'https://panel.example.com');
});

test('面板节点只给 wss://host 时补面板端口', () => {
  const panel = new URL('https://mc.blackyin.xyz:23333');
  assert.equal(daemonBaseFrom('wss://mc.blackyin.xyz', panel, 35555), 'https://mc.blackyin.xyz:35555');
});

test('带 prefix 的 daemon 地址保留路径', () => {
  assert.equal(daemonBaseFrom('wss://host:35555/mcsm', undefined, 35555), 'https://host:35555/mcsm');
});
