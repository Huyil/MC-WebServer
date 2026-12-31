import test from 'node:test';
import assert from 'node:assert/strict';

import { parseTeamChunksSnbt, parseTeamMetaSnbt, readTeamChunks } from '../core/ftbchunks.ts';
import { openWorld } from '../server/world-open.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

/** FTB Library 的真实写法：键带引号、条目之间只有换行没有逗号、long 带 L 后缀。 */
const TEAM_SNBT = `{
	max_claim_chunks: 500
	max_force_load_chunks: 25
	last_login_time: 1794657580575L
	chunks: {
		"minecraft:overworld": [
			{ x: 4002, z: -2, time: 1793133897763L }
			{ x: 3998, z: -2, time: 1793133900111L, force_loaded: 1793314131893L }
			{ x: 4001, z: -1, time: 1793133897763L }
		]
		"minecraft:the_nether": [
			{ x: 12, z: 34, time: 1793133900111L }
		]
	}
	member_data: {
		54856df6-1ab9-3592-962c-7221ef378bb3: {
			max_force_loaded_chunks: 25
			max_claimed_chunks: 500
			offline_force_loader: 0b
		}
	}
}`;

const META_SNBT = `{
	id: "0e8e2378-5301-48c5-8e3a-39fcc60b6ff7"
	type: "party"
	owner: "f8e32559-9728-4244-ba58-92a546c37e7e"
	properties: {
		"ftbteams:display_name": "Hex_ww's Party"
		"ftbteams:color": "#AB59FF"
	}
}`;

test('领地 SNBT：无逗号、带引号维度键也能解析', () => {
  const parsed = parseTeamChunksSnbt(TEAM_SNBT);
  assert.ok(parsed);
  assert.equal(parsed.maxChunks, 500);
  assert.equal(parsed.maxForceLoaded, 25);
  assert.equal(parsed.lastLoginTime, 1794657580575);
  // overworld 排在前，且按 z 再按 x 排序
  assert.deepEqual(
    parsed.claims.map((c) => [c.dim, c.cx, c.cz]),
    [
      ['minecraft:overworld', 3998, -2],
      ['minecraft:overworld', 4002, -2],
      ['minecraft:overworld', 4001, -1],
      ['minecraft:the_nether', 12, 34],
    ],
  );
  const forced = parsed.claims.find((c) => c.forceLoaded)!;
  assert.equal(forced.cx, 3998);
  assert.equal(forced.forceLoadedAt, 1793314131893);
  assert.equal(forced.claimedAt, 1793133900111);
  // 区块 → 中心方块坐标
  assert.equal(forced.x, 3998 * 16 + 8);
  assert.equal(forced.z, -2 * 16 + 8);
});

test('队伍文件：显示名 / 颜色 / 类型', () => {
  assert.deepEqual(parseTeamMetaSnbt(META_SNBT), {
    id: '0e8e2378-5301-48c5-8e3a-39fcc60b6ff7',
    name: "Hex_ww's Party",
    color: '#AB59FF',
    type: 'party',
    playerName: null,
    owner: 'f8e32559-9728-4244-ba58-92a546c37e7e',
    members: [],
  });
  assert.equal(parseTeamMetaSnbt('{ not: "a team file" }'), null);
});

test('真实样本存档：读取 ftbchunks 领地并拼出跳转坐标', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  const view = await readTeamChunks(world);
  assert.equal(view.available, true, view.reason);
  assert.equal(view.warnings.length, 0, view.warnings.join('\n'));
  assert.ok(view.teams.length > 0);
  assert.ok(view.total > 0);
  for (const team of view.teams) {
    assert.ok(team.claims.length > 0);
    for (const c of team.claims) {
      assert.equal(c.x, c.cx * 16 + 8);
      assert.equal(c.z, c.cz * 16 + 8);
      assert.ok(c.dim.includes(':'), `维度 id 应带命名空间：${c.dim}`);
    }
  }
  // 样本里 Hex_ww 的派对在主世界有整片领地
  const party = view.teams.find((t) => t.name.includes('Hex_ww'));
  assert.ok(party, `没找到 Hex_ww 的队伍：${view.teams.map((t) => t.name).join(', ')}`);
  assert.ok(party.claims.some((c) => c.dim === 'minecraft:overworld' && c.cx === 4002 && c.cz === -2));
});

test('没有 ftbchunks 目录时明确说明原因', async () => {
  const fake = {
    meta: { worldRoot: '' },
    environment: {
      async list() {
        const err = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        throw err;
      },
    },
    async existsRel() {
      return false;
    },
    async listStorage() {
      return [];
    },
    async readRel() {
      throw new Error('不存在');
    },
  } as unknown as Parameters<typeof readTeamChunks>[0];
  const view = await readTeamChunks(fake);
  assert.equal(view.available, false);
  assert.match(view.reason ?? '', /ftbchunks/);
});
