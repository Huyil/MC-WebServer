import fs from 'node:fs';
import path from 'node:path';

/** 实机验收样本：1.20.1、33 个维度、含潜影盒/木桶容器的存档。 */
export const SAMPLE_WORLD =
  process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';

export function hasSample(): boolean {
  try {
    return fs.existsSync(path.join(SAMPLE_WORLD, 'level.dat'));
  } catch {
    return false;
  }
}

export function sampleRegion(rel = 'region/r.-1.0.mca'): string {
  return path.join(SAMPLE_WORLD, rel);
}
