import test from 'node:test';
import assert from 'node:assert/strict';
import { filterAndOrderInstances } from '../web/src/components/mcsm-instances.ts';

const mk = (uuid: string, nickname: string, daemonName = 'node-a') => ({ uuid, nickname, daemonName });

test('置顶实例排在前面，其余保持原顺序', () => {
  const list = [mk('u1', 'A'), mk('u2', 'B'), mk('u3', 'C')];
  const out = filterAndOrderInstances(list, '', new Set(['u3', 'u2']));
  assert.deepEqual(out.map((i) => i.uuid), ['u2', 'u3', 'u1']);
});

test('按昵称 / daemon / uuid 搜索，忽略大小写', () => {
  const list = [mk('aaa111', 'CubeWarper', 'node-1'), mk('bbb222', 'SkyBlock', 'node-2')];
  assert.deepEqual(filterAndOrderInstances(list, 'cube', new Set()).map((i) => i.uuid), ['aaa111']);
  assert.deepEqual(filterAndOrderInstances(list, 'node-2', new Set()).map((i) => i.uuid), ['bbb222']);
  assert.deepEqual(filterAndOrderInstances(list, 'BBB', new Set()).map((i) => i.uuid), ['bbb222']);
});

test('搜索与置顶同时生效：匹配结果里置顶仍优先', () => {
  const list = [mk('u1', 'alpha'), mk('u2', 'beta'), mk('u3', 'alpine')];
  const out = filterAndOrderInstances(list, 'al', new Set(['u3']));
  assert.deepEqual(out.map((i) => i.uuid), ['u3', 'u1']);
});
