/** 与服务端 `server/nbt/json.ts` 一致的 NBT JSON 表示（前端镜像）。 */
export type JTagType =
  | 'byte'
  | 'short'
  | 'int'
  | 'long'
  | 'float'
  | 'double'
  | 'string'
  | 'byteArray'
  | 'intArray'
  | 'longArray'
  | 'list'
  | 'compound';

export type JTag =
  | { t: 'byte'; v: number }
  | { t: 'short'; v: number }
  | { t: 'int'; v: number }
  | { t: 'long'; v: string }
  | { t: 'float'; v: number | string }
  | { t: 'double'; v: number | string }
  | { t: 'string'; v: string }
  | { t: 'byteArray'; v: number[] }
  | { t: 'intArray'; v: number[] }
  | { t: 'longArray'; v: string[] }
  | { t: 'list'; e: JTagType; v: JTag[] }
  | { t: 'compound'; v: [string, JTag][] };
