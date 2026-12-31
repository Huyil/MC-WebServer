/** 区块坐标 → 区内索引（与 Anvil 一致：index = (x&31) + (z&31)*32）。 */
export function chunkIndex(cx: number, cz: number): number {
  return (cx & 31) + (cz & 31) * 32;
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GiB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KiB`;
  return `${n} B`;
}
