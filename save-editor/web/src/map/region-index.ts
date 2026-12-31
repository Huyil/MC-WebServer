import { TILE_BLOCKS } from '../../../core/tile.ts';
import { regionCss } from './region-color';
import type { TileManifest } from './tile-store';
import { visibleRegions, type MapCamera } from './camera';

type IndexedRegion = TileManifest & { color: string };

type Row = { rz: number; cells: IndexedRegion[] };

function lowerBound<T>(items: readonly T[], value: number, coordinate: (item: T) => number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (coordinate(items[mid]) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index occupied rows and cells only; never enumerate empty coordinates between MCA files. */
export class RegionIndex {
  readonly byName = new Map<string, IndexedRegion>();
  private readonly rows: Row[];

  constructor(manifest: readonly TileManifest[]) {
    const rows = new Map<number, IndexedRegion[]>();
    for (const region of manifest) {
      const cell = { ...region, color: regionCss(region.rx, region.rz, true) };
      this.byName.set(cell.name, cell);
      const row = rows.get(cell.rz);
      if (row) row.push(cell);
      else rows.set(cell.rz, [cell]);
    }
    this.rows = [...rows].map(([rz, cells]) => ({ rz, cells: cells.sort((a, b) => a.rx - b.rx) })).sort((a, b) => a.rz - b.rz);
  }

  at(x: number, z: number): IndexedRegion | undefined {
    return this.byName.get(`r.${Math.floor(x / TILE_BLOCKS)}.${Math.floor(z / TILE_BLOCKS)}.mca`);
  }

  *visible(camera: MapCamera, width: number, height: number): IterableIterator<IndexedRegion> {
    const { rx0, rx1, rz0, rz1 } = visibleRegions(camera, width, height);
    for (let i = lowerBound(this.rows, rz0, (row) => row.rz); i < this.rows.length; i++) {
      const { rz, cells } = this.rows[i];
      if (rz > rz1) break;
      for (let j = lowerBound(cells, rx0, (cell) => cell.rx); j < cells.length && cells[j].rx <= rx1; j++) yield cells[j];
    }
  }
}
