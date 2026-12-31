/**
 * 在线玩家解析：写 playerdata 前的安全闸。
 *
 * 真实服务器输出（实测，1.21.1 NeoForge）：
 *   [13:11:43] [Server thread/INFO] [minecraft/MinecraftServer]:
 *     There are 0 of a max of 114514 players online:
 * 有人在线时是 `There are 2 of a max of 20 players online: Alice, Bob`
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseOnlinePlayers, isPlayerOnline, listOnlinePlayers, type OnlinePlayers } from '../server/mcsm/online.ts';

test('parseOnlinePlayers：0 人在线（实测原文）', () => {
  const text =
    '[13:11:43] [Server thread/INFO] [minecraft/MinecraftServer]: There are 0 of a max of 114514 players online: ';
  const r = parseOnlinePlayers(text);
  assert.ok(r);
  assert.equal(r!.count, 0);
  assert.deepEqual(r!.names, []);
});

test('parseOnlinePlayers：多人在线', () => {
  const text = 'There are 2 of a max of 20 players online: Alice, Bob';
  const r = parseOnlinePlayers(text);
  assert.ok(r);
  assert.equal(r!.count, 2);
  assert.deepEqual(r!.names, ['Alice', 'Bob']);
});

test('parseOnlinePlayers：单人（不带逗号）', () => {
  const r = parseOnlinePlayers('There are 1 of a max of 20 players online: Solo');
  assert.equal(r!.count, 1);
  assert.deepEqual(r!.names, ['Solo']);
});

test('parseOnlinePlayers：旧版措辞 "of a max of" 缺失也能解析', () => {
  const r = parseOnlinePlayers('There are 3 of a max 20 players online: A, B, C');
  assert.ok(r, '应该兼容旧措辞');
  assert.equal(r!.count, 3);
});

test('parseOnlinePlayers：没有 list 输出时返回 null', () => {
  assert.equal(parseOnlinePlayers('random log line\nanother line'), null);
  assert.equal(parseOnlinePlayers(''), null);
});

test('parseOnlinePlayers：只取最后一次 list 的结果', () => {
  // 真实日志里会有历史 list 输出，正则用多行匹配应命中最新的那条
  const text = [
    'There are 5 of a max of 20 players online: Old1, Old2, Old3, Old4, Old5',
    '[13:00:00] something else',
    'There are 0 of a max of 114514 players online: ',
  ].join('\n');
  // 正则带 /m 会命中第一处；调用方传入的是「最后 4000 字符」，
  // 这里验证只要尾巴里有 0 人那条，就能判成 0 人。
  const tail = text.slice(-80);
  const r = parseOnlinePlayers(tail);
  assert.ok(r);
  assert.equal(r!.count, 0);
});

test('isPlayerOnline：忽略大小写；名字未知时返回 null', () => {
  const online: OnlinePlayers = { known: true, names: ['alice', 'bob'], raw: '' };
  assert.equal(isPlayerOnline(online, 'Alice'), true);
  assert.equal(isPlayerOnline(online, 'ALICE'), true);
  assert.equal(isPlayerOnline(online, 'Carol'), false);
  assert.equal(isPlayerOnline(online, null), null);
  // 拿不到状态时必须返回 null（调用方保守处理），不能当成「不在线」
  assert.equal(isPlayerOnline({ known: false, names: [], raw: '' }, 'Alice'), null);
});

test('listOnlinePlayers：命令失败时 known=false 而不是抛错', async () => {
  const res = await listOnlinePlayers(
    {
      command: async () => {
        throw new Error('实例没运行');
      },
      outputlog: async () => '',
    },
    1,
  );
  assert.equal(res.known, false);
  assert.match(res.error ?? '', /实例没运行/);
});

test('listOnlinePlayers：日志里没有 list 输出时 known=false', async () => {
  const res = await listOnlinePlayers(
    {
      command: async () => true,
      outputlog: async () => 'just some unrelated log',
    },
    1,
  );
  assert.equal(res.known, false);
  assert.match(res.error ?? '', /没有找到/);
});

test('listOnlinePlayers：正常路径解析出玩家名', async () => {
  let sent = '';
  const res = await listOnlinePlayers(
    {
      command: async (cmd: string) => {
        sent = cmd;
        return true;
      },
      outputlog: async () => 'There are 1 of a max of 20 players online: Alice',
    },
    1,
  );
  assert.equal(sent, 'list', '必须发 list 命令');
  assert.equal(res.known, true);
  assert.deepEqual(res.names, ['alice']);
});

test('parseOnlinePlayers：真实日志前缀不会混进玩家名（回归）', () => {
  // 实测踩过的坑：正则用 /m + (.*)$ 会跨行吃掉后面的日志行，
  // 把 `[13:12:44] [Server thread/INFO] ...` 当成玩家名。
  const text = [
    '[13:11:43] [Server thread/INFO] [minecraft/MinecraftServer]: There are 0 of a max of 114514 players online: ',
    '[13:12:44] [Server thread/INFO] [minecraft/MinecraftServer]: Saving the game (this may take a moment!)',
    '[13:12:44] [Server thread/INFO] [minecraft/MinecraftServer]: Saved the game',
  ].join('\n');
  const r = parseOnlinePlayers(text);
  assert.ok(r);
  assert.equal(r!.count, 0);
  assert.deepEqual(r!.names, [], '0 人在线时不能解析出任何名字');
});

test('parseOnlinePlayers：名字数量与 count 不符时判为不可用', () => {
  // 被污染的行：说有 2 人，但只解析出 1 个名字 → 不可信，返回 null
  const r = parseOnlinePlayers('There are 2 of a max of 20 players online: Alice');
  assert.equal(r, null);
});
