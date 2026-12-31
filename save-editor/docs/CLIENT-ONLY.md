# 去服务端可行性评估与迁移计划

> 结论先行：**本地存档编辑可以完全去服务端；MCSM 不能。**
> 推荐做成「客户端优先 + 可选 bridge」，而不是直接把服务端删掉。

---

## 1. 实测证据

测试环境：Chromium 159 headless，`http://127.0.0.1:3082`（localhost 属于 secure context），2026-11-15。

| 能力 | 结果 | 说明 |
|---|---|---|
| `window.showDirectoryPicker` | ✅ function | 选目录，可读可写 |
| `window.showOpenFilePicker` | ✅ function | 选单个 `.mca` / `.zip` |
| `window.showSaveFilePicker` | ✅ function | 另存 |
| `CompressionStream('deflate')` | ✅ 往返成功 | **Anvil scheme 2 = zlib**，正好对应 |
| `CompressionStream('gzip')` | ✅ 往返成功 | scheme 1 |
| `CompressionStream('deflate-raw')` | ✅ 往返成功 | zip method 8 |
| `DecompressionStream` | ✅ | 解 chunk / 解 zip 都用它 |
| OPFS (`navigator.storage.getDirectory`) | ✅ | 可当临时缓存 |
| `Worker` / module worker | ✅ | 扫描、地图可以离线到 worker |
| `crossOriginIsolated` | ❌ | 没有 SharedArrayBuffer，不影响 |

MCSM CORS（真实面板 `192.168.1.40`）：

| 端点 | `Access-Control-Allow-Origin` | 浏览器能否直连 |
|---|---|---|
| 面板 `:23333/api/files/*`（票据 / copy / delete） | **无** | ❌ 被 CORS 拦 |
| daemon `:24444/download`、`/upload-*` | `*` | ✅ 能直连，但**拿不到票据**（票据由面板签发） |

也就是说：**纯前端拿不到 MCSM 的下载/上传票据**，MCSM 必须保留一个同机进程（或把面板反代到同源并加 CORS）。

---

## 2. 现有服务端职责 → 纯前端方案

| 服务端职责 | 现在的实现 | 纯前端替代 | 判定 | 风险 |
|---|---|---|---|---|
| 选目录 / 白名单 | `assertPathAllowed` + 目录浏览 | `showDirectoryPicker` + `requestPermission({mode:'readwrite'})` | ✅ | 仅 Chromium；权限要用户手势 |
| 读 region | `fs.readFile` | `dirHandle.getFileHandle(name).getFile().arrayBuffer()` | ✅ | 大文件按 region 读，不整包读 |
| 解压 chunk | `node:zlib inflateSync` | `DecompressionStream('deflate')`（async） | ✅ | 同步改异步，调用链要改 |
| NBT 解析 / 写回 | typed AST | 同代码，纯 TS | ✅ | 无 |
| 区域安全改写 | 扇区表 + 追加 + 原子替换 | 同算法；写回用 `createWritable()`（先写临时文件再 `move`，或写 `.tmp` + 删除原名 + `move`） | ✅ | 浏览器没有原子 rename；用 `.bak` + 逐文件写入降低风险 |
| `.bak` 备份 | `fs.copyFile` | 读原文件 → 写 `name.bak` | ✅ | 大 region 会多占一份空间 |
| 回读校验 | `fs.readFile` | 重新 `getFile()` 读回 | ✅ | 无 |
| 导出 `.mca` | HTTP 附件 | `showSaveFilePicker` 直接写 | ✅ | 无 |
| 导出 zip | Node zlib + Buffer | `CompressionStream('deflate-raw')` + 流式 `createWritable` | ✅ | 需要重写 zip 写入为流式；>4GB 需要 zip64 输出（现有实现只覆盖读） |
| 整个世界 zip | 服务端流式 + zip64 | 浏览器流式写；成员多时慢 | ⚠️ | OPFS 配额与耗时；建议只导出「改过的 region」 |
| 目录扫描（2400 region / 6.4GB） | 服务端 readdir + 缓存 | `for await (const [name, handle] of dir.entries())` | ✅ | 必须放 Worker，否则卡 UI |
| 物品目录 / 图标 / blocks.json | 服务端读 pack | 静态托管 `data/packs/**`，或让用户选一次 pack 目录 | ⚠️ | 32MB blocks.json 要瘦身（见 §5.5） |
| MCSM 票据/上传/备份 | Node http | `fetch`（面板无 CORS） | ❌ | 只能保留 bridge 或反代 |
| 会话/撤销/dry-run | 内存 | 同代码，纯 TS | ✅ | 刷新页面会丢（可用 IndexedDB 存草稿） |
| 静态页面托管 | Node 静态服务 | GitHub Pages / nginx / `python -m http.server` | ✅ | 仍然需要一个「静态托管」，但不是业务服务端 |

---

## 3. 代码分层的现实情况

web 端目前 **0 处** 直接 import 服务端代码（只镜像了类型），迁移边界很清楚。

| 分类 | 行数 | 说明 |
|---|---|---|
| **已可直接跑在浏览器**（无 `node:` 依赖） | ~2,800 | `nbt/{tags,reader,writer?,snbt,json,mutf8}`、`anvil/{blocks,blocks-write}`、`containers/{types,items,scan}`、`three/mesher` |
| **需要改造**（zlib / Buffer / fs） | ~3,750 | `nbt/writer`（仅压缩部分）、`anvil/{region,zip}`、`world`、`storage`、`session`、`map`、`columnstack`、`render`、`scan-service`、`catalog` |
| **只能留在 bridge** | ~1,800 | `index.ts`、`config.ts`、`fs-browse.ts`、`mcsm/{client,mock}` |

改造量最大的是三件事：

1. **zlib 同步 → 流式异步**：`inflateSync/deflateSync/gunzipSync` 全部换成 `DecompressionStream/CompressionStream`，`region.readChunk`、`session.buildRegion`、`storage.read` 的调用链要变 async。
2. **`Buffer` → `Uint8Array`**：11 个文件用到 `Buffer`（base64、写入缓冲、拼接）。统一成 `Uint8Array` + `btoa/atob`（或手写 base64）。
3. **`node:fs` → IO adapter**：`storage.ts` 薄，抽成接口即可；`world.ts` 只依赖 `list/read/stat`。

---

## 4. 目标架构（客户端优先 + 可选 bridge）

```
┌──────────────────────────── 浏览器（默认，localhost/https）────────────────────────────┐
│ app/ (现有 web UI)                                                                      │
│   ├─ Catalog（fetch 静态 pack 资源）                                                     │
│   ├─ Worker：维度发现 / region 扫描 / 地图 & 断面 / 柱状堆栈                              │
│   ├─ core/（纯 TS，无 node 依赖）                                                        │
│   │   nbt/ anvil/ containers/ session/ map/ columnstack/ zip/ mesher                    │
│   └─ io/fs-access.ts   ← FileSystemDirectoryHandle（读写、.bak、回读校验）               │
└─────────────────────────────────────────────────────────────────────────────────────────┘
                     │（可选，同一台机器）
┌────────────────────▼──────────── bridge/（现在的 server，裁到很小）────────────────────┐
│ 仅保留：MCSM（票据/上传/备份/删除）、超大 world zip 流式导出、mtime 缓存                  │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

目录建议：

```
save-editor/
├── core/                 # 现在是 server/{nbt,anvil,containers,session,map,columnstack} 的纯逻辑
│   ├── nbt/  anvil/  containers/  session.ts  map.ts  columnstack.ts  render-data.ts
│   └── zip/              # 读写都改成 Uint8Array + CompressionStream
├── io/
│   ├── fs-access.ts      # 浏览器：目录/文件 handle 适配器
│   ├── fs-node.ts        # bridge：现有 storage.ts
│   └── types.ts          # WorldStorage 接口（list/read/write/stat）
├── app/                  # 现在的 web/（React）
├── bridge/               # 可选：现在的 server/index.ts 裁到 MCSM + 大 zip
└── tests/                # core 用 node:test；io 用 Playwright + OPFS / mock
```

---

## 5. 迁移步骤（P0–P4）

### P0 抽 core，行为不变（约 1 天）

- 把上表「已可直接跑」与「需改造」的模块移动到 `core/`，只改 import。
- `World` 改成依赖 `WorldStorage` 接口，而不是 `fs`。
- 现有 67 项测试全部保留并通过（Node 下跑 core）。
- 验收：`npm test` 仍 67 绿；现有服务端行为不变。

### P1 浏览器只读（约 2 天）

- `io/fs-access.ts`：`showDirectoryPicker` → 递归列维度/region；`getFile()` 读 region。
- zlib 异步化：`DecompressionStream('deflate'|'gzip')`；`region.readChunk` 变 async。
- 浏览器版 Catalog：`fetch('/packs/...')`（静态资源由 Vite `public/` 或独立目录托管）。
- UI 增加「选择世界目录」按钮（`showDirectoryPicker`），保留单 `.mca`（`showOpenFilePicker`）。
- Worker 化：维度发现、region 扫描、地图/柱状堆栈。
- 验收：打开样本 world → 32 维度 → 扫描 → 容器列表 → 地图/断面 → 3D，全程无后端请求。

### P2 浏览器写回（约 2 天）

- `createWritable()` 写回：先写 `name.tmp` → 删除原名 → `move(name.tmp → name)`；首次写前生成 `.bak`。
- 写完 `getFile()` 回读校验（现有 `writeBackLocal` 逻辑直接复用）。
- 导出 `.mca` / 改过的 region zip：`showSaveFilePicker` + 流式 `FileSystemWritableFileStream`。
- 会话/撤销/block 编辑全部沿用 core（它们本来就是纯内存）。
- 验收：改物品 + 破坏方块 → 保存 → 重新读回一致；`.bak` 存在；`dry-run` 数字与实际写入一致。

### P3 性能与体验（约 1.5 天）

- 扫描/地图/柱状堆栈进 Worker（`Comlink` 不需要，手写 postMessage 即可）。
- 目录 handle 存 IndexedDB：下次打开直接复用（仍会弹权限确认）。
- blocks.json 瘦身：预生成 `render-index.json`（只保留 id → faces/cross/transparent/tint/elements），预计 32MB → 8-12MB，gzip 2-3MB；或首次让用户选 pack 目录。
- 大 zip 导出限制与提示；OPFS 当临时区。
- 验收：单 region 扫描 < 300ms（worker 不卡 UI）；地图首帧 < 1s。

### P4 打包与部署（约 1 天）

- `npm run build` 产出纯静态 `dist/`（+ `packs/` 资源），`python -m http.server` / nginx / GitHub Pages 都能跑。
- 文档写清：必须 localhost **或** https（File System Access 的 secure context 要求）；Firefox/Safari 只能「导入/导出 zip」。
- 同时保留 `bridge` 启动方式（MCSM）。
- 验收：断网状态下（除首次加载）也能打开/编辑/保存本地存档。

**合计约 7.5 人日**；如果只做「只读 + 导出 zip」可以压缩到 3–4 天（不需要 createWritable / .bak / Worker 优化）。

---

## 6. 关键技术点与坑

### 6.1 zlib 的对应关系

| 用途 | 现在 | 浏览器 |
|---|---|---|
| Anvil scheme 1（gzip） | `gunzipSync` / `gzipSync` | `DecompressionStream('gzip')` / `CompressionStream('gzip')` |
| Anvil scheme 2（zlib） | `inflateSync` / `deflateSync` | `DecompressionStream('deflate')` / `CompressionStream('deflate')` |
| Anvil scheme 3（raw） | 原样 | 原样（不要用 `deflate-raw`！） |
| zip 成员压缩 | `deflateRawSync` | `CompressionStream('deflate-raw')` |
| zip 成员解压 | `inflateRawSync` | `DecompressionStream('deflate-raw')` |

注意：scheme 3 是**完全不压缩**，不是 raw deflate；实现里别混。

### 6.2 浏览器没有原子 rename

`createWritable()` 的 `close()` 本来就会先写临时文件再替换，但为稳妥：
1. 写 `name.tmp`；
2. 校验 `.tmp` 大小；
3. `dir.removeEntry(name)`；
4. `dir.getFileHandle(name, {create:true})` + 把 `.tmp` 内容拷进去（或直接先 `remove` 再写）。
最坏情况：中途崩溃留下 `.tmp`、原文件已删 → **必须保留 `.bak`**，并在写完回读校验后才允许删 `.tmp`。

### 6.3 权限模型

- `requestPermission({mode:'readwrite'})` 必须由用户手势触发；
- handle 可以存 IndexedDB，但每次会话仍要用户点「允许」；
- 浏览器天然就是「只允许用户选中的目录」，比服务端白名单更符合直觉，但也无法做「批量指定多个根」。

### 6.4 浏览器覆盖

| 浏览器 | 读 | 写回 |
|---|---|---|
| Chrome / Edge 86+ | ✅ | ✅ |
| Firefox | 只能 `<input type=file webkitdirectory>` | ❌（只能导出 zip） |
| Safari | 部分 | ❌ |

如果必须跨浏览器，纯前端方案就只能退化成「导入 → 编辑 → 导出 zip」，体验比现在差。

### 6.5 大文件与内存

- 不要 `file.arrayBuffer()` 整个 world；按 region 读（最大 3–4MB）。
- 整个世界 zip 导出：用 `createWritable` 流式写，别在内存里拼；
- zip64 输出要自己写（现有 `ZipFileWriter` 只覆盖了服务端写文件，改成流式 Uint8Array 版）。

### 6.6 资源托管

纯前端不等于「没有服务器」——静态资源还是要托管：

- `items.json` 10MB / `icons.json` 2MB / 3 张图标 PNG ~15MB / `blocks.json` 32MB；
- 建议预生成 `render-index.json`（blocks 瘦身）+ 图标按 atlas 懒加载；
- 或者首次启动让用户选一次「内容包目录」（`showDirectoryPicker`），但这对普通用户不友好。

---

## 7. 风险与取舍

| 风险 | 影响 | 缓解 |
|---|---|---|
| MCSM 面板无 CORS | 纯前端用不了 MCSM | 保留 bridge；或让用户反代面板到同源并加 CORS |
| 仅 Chromium 可写 | Firefox/Safari 用户只能导出 | UI 里检测能力并降级提示 |
| 写回不是真原子 | 崩溃时可能半写 | `.bak` + 写后回读校验 + `.tmp` 保留 |
| 刷新丢会话 | 未保存的改动丢失 | IndexedDB 自动草稿（可选） |
| 大 zip 导出慢/占空间 | 体验差 | 默认导出「改过的 region」，整包导出给 bridge |
| Worker 化改造 | 主线程卡顿 | 扫描/地图/柱状堆栈进 worker |
| 测试难度 | IO 层难自动化 | core 用 node:test；io 用 Playwright + OPFS / mock adapter |

---

## 8. 纯前端版验收清单

1. 选择样本 `world` 目录 → 32 维度、2392 region、地图/断面/3D 全部正常。
2. 改木桶物品 + 破坏一个方块 → 保存 → 重新选择目录读回一致；`.bak` 存在。
3. 撤销能一步步退回到「刚打开」的状态。
4. 导出单个 region `.mca`、导出改过的 region zip，能在游戏外重新解析。
5. 关闭页面重开，能复用上次目录（权限确认后）。
6. 无任何后端请求（DevTools Network 只有静态资源 + pack）。
7. 单 region 扫描不阻塞 UI（worker）。
8. Firefox 下明确提示「只能导出，不能原地写回」。

---

## 9. 建议

**推荐：客户端优先 + 可选 bridge（保留约 1.8k 行服务端代码）**

- 默认静态站点：本地存档读/写/撤销/3D/地图全在浏览器，不需要 Node。
- MCSM 与大 zip 导出走可选 `bridge`（现在的 `server/` 裁到 MCSM + 静态托管 + 大 zip）。
- 这样能拿到 90% 的收益（免安装、真离线、权限交给浏览器），又不会丢掉 MCSM。

**如果一定要彻底删除服务端**：

- 接受 MCSM 功能消失（或用户自己反代）；
- 接受 Firefox/Safari 只能导入导出；
- 仍然需要静态托管（GitHub Pages / nginx / 任意 http server）；
- 工作量约 7.5 人日，主要花在 IO 适配器、zlib 异步化、Worker 和 zip 流式写入。
