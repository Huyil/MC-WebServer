/**
 * 生成一个「有真实地形」的最小世界，供地图验收用：
 * 样本存档整片被 kubejs 巨型立方体覆盖，看不出材质差异。
 *
 * 结构：r.0.0.mca 里 2×2 个区块，Y0 石头 / Y1 泥土 / Y2 顶面各不相同
 * （草方块、沙子、石头、水），另加一个未加载的 r.1.0.mca 用来验 hash 色块。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tag } from '../core/nbt/tags.ts';
import { serializeNbt } from '../core/nbt/writer.ts';
import { zlibCompress } from '../core/zlib.ts';
import { rewriteRegion } from '../core/anvil/region.ts';
import { packPackedLongs } from '../core/anvil/blocks-write.ts';
import { bitsForPalette } from '../core/anvil/blocks.ts';

const TOPS = ['minecraft:grass_block', 'minecraft:sand', 'minecraft:stone', 'minecraft:water'];

function section(y, palette, indices) {
  return tag.compound({
    Y: tag.byte(y),
    block_states: tag.compound({
      palette: tag.list('compound', palette.map((name) => tag.compound({ Name: tag.string(name) }))),
      data: { type: 'longArray', value: packPackedLongs(Uint16Array.from(indices), bitsForPalette(palette.length)) },
    }),
  });
}

function chunk(top) {
  const solid = new Array(4096).fill(1);
  return tag.compound({
    DataVersion: tag.int(3465),
    Status: tag.string('minecraft:full'),
    sections: tag.list('compound', [
      section(0, ['minecraft:air', 'minecraft:stone'], solid),
      section(1, ['minecraft:air', 'minecraft:dirt'], solid),
      section(2, ['minecraft:air', top], solid),
    ]),
  });
}

/** 写满 32×32 区块的 region：四个象限各一种顶面方块，任何缩放位置都有地形。 */
function regionBytes() {
  const writes = [];
  for (let cz = 0; cz < 32; cz++) {
    for (let cx = 0; cx < 32; cx++) {
      const top = TOPS[(cx >= 16 ? 1 : 0) + (cz >= 16 ? 2 : 0)];
      writes.push({ index: cx + cz * 32, payload: zlibCompress(serializeNbt('', chunk(top)), 6), scheme: 2 });
    }
  }
  return rewriteRegion(new Uint8Array(0), writes).buffer;
}

/** 在 dir 下造一个 world/（level.dat 从样本复制，region 用合成地形）。 */
export async function makeMapFixture(dir, sampleWorld) {
  const world = path.join(dir, 'world');
  await fsp.mkdir(path.join(world, 'region'), { recursive: true });
  await fsp.copyFile(path.join(sampleWorld, 'level.dat'), path.join(world, 'level.dat'));
  const bytes = regionBytes();
  await fsp.writeFile(path.join(world, 'region', 'r.0.0.mca'), bytes);
  // 未加载的邻居：内容随便，只要文件存在（地图只读文件名）
  await fsp.writeFile(path.join(world, 'region', 'r.1.0.mca'), bytes);
  return world;
}
