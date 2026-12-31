# 云端部署形态 + 浏览器虚拟工作目录（VFS）

> 这一版根据两个新前提定稿：
> 1. 部署到云服务器，**服务器只负责 MCSM 连接**；
> 2. 用户选中的文件夹 = **浏览器的虚拟工作目录**，读写都在这个根下。

---

## 1. 三层结构（谁负责什么）

```
┌──────────────────────────── 静态层（CDN / 对象存储 / nginx）────────────────────────────┐
│  index.html（no-cache） + assets/*（内容哈希，immutable）+ packs/**（版本号）              │
│  只下发一次；之后 304 / 强缓存命中。没有任何业务逻辑。                                    │
└─────────────────────────────────────────────────────────────────────────────────────────┘
                     ▲ 静态资源（HTML/JS/CSS/图标/材质索引）
┌────────────────────┴──────────────── 浏览器：全部业务逻辑 ────────────────────────────────┐
│  VFS（FileSystemDirectoryHandle）   ← 用户选中的存档文件夹就是工作目录                     │
│  core：NBT / Anvil / 容器 / 会话 / 撤销 / 地图 / 柱状堆栈 / 3D 建面                       │
│  Worker：目录扫描、地图、柱状堆栈（避免卡 UI）                                            │
└─────────────────────────────────────────────────────────────────────────────────────────┘
                     │ 仅 MCSM 控制面（小 JSON：票据、列表、copy、delete）
┌────────────────────▼──────────────── 云服务器 bridge（无状态）───────────────────────────┐
│  只做 MCSM：签名票据、列目录、实例内 copy、删除；**不碰任何存档文件、不落盘、不存 apikey**   │
│  大文件由浏览器直连 daemon；daemon 不可达时 bridge 流式中转（可选）                        │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

关键结论：**云服务器上没有“存档”这个概念**——它既不能读你的本地目录，也不需要落盘缓存任何 world。
存档数据只在「浏览器 VFS ↔ 用户文件夹」之间流动。

---

## 2. “web 和资源文件只下发一次” = 前端

准确地说是：**静态 SPA + 静态资源，首访下载、之后走缓存**。要做到“只下发一次”，必须配好三件事：

| 资源 | 缓存策略 | 体积（当前） |
|---|---|---|
| `index.html` | `Cache-Control: no-cache`（每次都 `ETag` 校验） | 0.4 KiB |
| `assets/<name>-<hash>.js/css` | `Cache-Control: public, max-age=31536000, immutable` | 主包 288 KiB + 3D 512 KiB + 地图 11 KiB（gzip 后约 230 KiB） |
| `packs/**/*.png` | `immutable` + URL 带版本（`?v=pack.importedAt`） | 图标 3 张 ≈ 15 MiB，按需加载 |
| `packs/**/*.json` | `immutable` + 版本号 | items 9.5MB / icons 2MB / atlas 1.6MB / blocks 30.5MB |

要点：

- 文件名带内容哈希 → 内容变则 URL 变，旧缓存自然失效；
- `index.html` 永不强缓存，否则用户拿到旧页面引用旧 hash；
- `packs` 用 `?v=<contentVersion>` 或构建时改名；
- 建议开 `gzip/brotli`（静态层就能做），或者直接上传 `.gz`/`.br`；
- **service worker**（可选）：把首访资源缓存到 Cache Storage，断网也能用；升级时按版本换缓存桶。

> 首次访问体积：主包 + 图标索引 ≈ 0.6–1.5 MiB；3D/地图按需再拉 0.5 MiB + 材质图集 4.3 MiB。
> `blocks.json`（30MB）不要整包下发，改成分片（见 §5.3）。

---

## 3. 浏览器虚拟工作目录（VFS）

### 3.1 语义

- 用户点「选择存档文件夹」→ `showDirectoryPicker({ mode: 'readwrite' })` 拿到一个
  `FileSystemDirectoryHandle`，它就是这个会话的 **VFS 根**；
- 之后所有路径（`region/r.0.0.mca`、`DIM-1/region/...`、`level.dat`）都相对这个根；
- 选中单个 `.mca` 时用 `showOpenFilePicker` 拿 `FileSystemFileHandle`，等价于「根里只有一个 region」；
- 写入直接落回这个文件夹——**不需要上传、不需要服务端**。

### 3.2 已实现的适配器 + 自检

代码：`web/src/io/fs-access.ts`（`FileSystemAccessVFS`）。

| 能力 | 实现 |
|---|---|
| 列目录 | `dir.entries()`；大小按需 `getFile().size` |
| 读文件 | `getFileHandle → getFile → arrayBuffer` |
| 写文件 | `name.tmp-<rand>` → `createWritable` → `tmp.move(name)`（**Chromium 的 move 会覆盖同名文件，等于原子替换**） |
| `.bak` | 只在不存在时创建，内容是**第一次写入前**的原始数据 |
| 失败清理 | 写入/替换失败会删掉 `.tmp`，原文件不动 |
| 防穿越 | 拒绝绝对路径、盘符、`..` 段 |
| 权限 | `queryPermission/requestPermission({mode:'readwrite'})`，需要用户手势 |
| 自动化测试根 | OPFS 返回同样的 `FileSystemDirectoryHandle` 接口 |

自检结果（`node scripts/vfs-check.mjs`，13 项全绿）：

```
✓ list 目录            ✓ read 字节            ✓ exists 正/反例
✓ 写回生成 .bak        ✓ .bak 是旧内容        ✓ 新内容已替换
✓ .bak 只保留第一份    ✓ 没有残留 .tmp        ✓ 嵌套路径写入/读取
✓ stat 大小            ✓ 拒绝 .. 路径         ✓ remove
```

> 为什么能在自动化里测：OPFS（`navigator.storage.getDirectory()`）和用户选的目录是同一套
> `FileSystemDirectoryHandle`，`move / entries / createWritable` 行为一致，只是前者不需要弹窗。

### 3.3 句柄持久化

- `FileSystemDirectoryHandle` 能存进 IndexedDB（不要 `structured clone` 到 localStorage）；
- 下次打开可以复用句柄，**但 `requestPermission()` 仍要用户点一次**（浏览器安全模型）；
- 建议 UI：「继续上次的 world」按钮 + 权限确认。

### 3.4 临时区

- 大 zip 导出、缩略图、扫描缓存放 **OPFS**（`navigator.storage.estimate()` 看配额）；
- 也可以把 `.bak` 放 OPFS，但更推荐留在原目录（用户自己能看到/删除）。

---

## 4. 云端 bridge：只做 MCSM

### 4.1 为什么不能纯前端做 MCSM

| 端点 | CORS | 结论 |
|---|---|---|
| 面板 `:23333/api/files/*`（票据 / copy / delete） | **无** `Access-Control-Allow-Origin` | 浏览器被拦 |
| daemon `:24444/download`、`/upload-new`、`/upload-piece` | `Access-Control-Allow-Origin: *`，预检 200 | 能直连，但**票据必须由面板签发** |

### 4.2 控制面 / 数据面分离（推荐）

```
浏览器 ──① POST /api/mcsm/ticket（bridge）──▶ 面板 /api/files/download|upload（带 apikey）
       ◀──② { password, addr } ──────────────
浏览器 ──③ GET  <daemon>/download/<pwd>/<name> ──▶ daemon（直连，字节不进 bridge）
浏览器 ──④ POST <daemon>/upload-new + /upload-piece ─▶ daemon（2MB 分片，直连）
```

- bridge 只转发 ①，返回票据；apikey 由用户在页面输入、**每次请求带上、服务端不落盘**；
- daemon 直连适合 daemon 公网可达的部署；不可达时退化：
  `bridge /api/mcsm/relay/*` 流式转发（体积大、占带宽，需限流）。
- 实例内 `files/copy` 备份、`files/list`、`DELETE /api/files` 也都走 ①，因为面板无 CORS。

### 4.3 云端安全清单

- **不要部署**旧版的服务端功能：目录浏览、路径白名单、`/api/source/open` 本地路径、`/api/world/*` 解析
  —— 这些全部搬到浏览器；云端少一个攻击面。
- bridge 无状态：不写盘、不存 key、不做会话共享；
- CORS allowlist：只允许自己的前端域名；
- 限流 + 体积上限（票据接口很小，可以按 IP 限）；
- 日志脱敏：`apikey` 永远不打印；
- 远端路径限制：只允许 `/world` 之类的前缀，防止拿面板当任意文件代理。

---

## 5. 资源与性能

### 5.1 首屏预算（目标）

| 阶段 | 内容 | 目标体积（gzip） |
|---|---|---|
| 首屏可交互 | HTML + 主 JS + CSS | < 120 KiB |
| 打开容器列表 | items 名称索引（按需） | < 400 KiB |
| 3D/地图 | ChunkViewer + 材质图集 | < 2 MiB |

### 5.2 物品/图标

- `icons.json`（2MB）+ 3 张图集（15MB）：**只按需加载实际用到的 atlas**，不要一次拉三张；
- `items.json`（9.5MB）建议预生成「名称索引」：`id → {zh, en, mod}`，约 2–3MB（gzip ≈ 300KB）；
  搜索可以走这个索引；完整 icon 信息只给渲染用。

### 5.3 blocks.json（30.5MB）

不要整包下发。两条路：

1. **分片**：按 `hash(id) % 256` 拆成小文件，加载一个 region 时只拉需要的分片（通常 2–5 个）；
2. **瘦身索引**：只留 `faces / cross / transparent / tint / elements`，去掉建模冗余，预计 8–12MB，
   再 brotli（2–3MB）；仍建议配分片。

### 5.4 扫描与地图进 Worker

- 维度发现 / region 扫描（763 chunk ≈ 100ms）/ 柱状堆栈（512×512 ≈ 0.5s）都放 Worker；
- 结果用 `postMessage` 回传，大的 typed array 用 transferable；
- 主线程只做 DOM 与 WebGL。

---

## 6. 更新后的实施阶段

| 阶段 | 内容 | 依赖 | 估时 |
|---|---|---|---|
| **P0** ✅ | `core/` 抽取（NBT/Anvil/容器/会话/地图/柱状堆栈），`WorldStorage` 接口化，测试仍全绿 | — | 1d |
| **P1** ✅ | VFS 接入：选目录/单文件 → 只读浏览（维度/region/容器/地图/3D） | P0 | 2d |
| **P2** ✅ | VFS 写回：`.bak` + tmp/move 原子替换 + 回读校验 + 导出 mca/region zip | P1 | 2d |
| **P3** | Worker 化 + 资源分片/瘦身 + IndexedDB 句柄 | P1 | 1.5d |
| **P4** ✅ | bridge 重写：`SAVE_EDITOR_BRIDGE=1` 只保留 MCSM 控制面 + 静态资源，存档接口 403 | — | 1.5d |
| **P5** ✅ | 静态部署 + 缓存头（assets immutable / index no-cache）+ 验收 | P1–P4 | 1d |

合计 ≈ **9 人日**；VFS 适配器与 MCSM 控制面的关键不确定性已经用两段自检消除了。

### 进度（2026-11-15）

- **P0 完成**：`core/` 下已无任何 `node:` 依赖；压缩层换成 fflate（同步、两端一致）；
  `Buffer` 全部换成 `Uint8Array`；`World` 只依赖 `WorldStorage` 接口；`RenderService`（读磁盘）留在 `server/`。
  回归：67 项测试、`verify.mjs`、`ui-check.mjs` 全绿。
- **P1 第一个里程碑完成**：浏览器里用 OPFS 放一个最小世界，
  `VfsWorldStorage → World.fromStorage → ScanService` 跑通，
  763 区块 / 243 容器与 Node 完全一致（334ms）。
  脚本：`npm run verify:core-browser`（浏览器内 core）、`npm run verify:vfs`（VFS 读写语义）。
- **P1 完成**：`LocalApi` 已接到现有 UI —— 顶栏「本地文件夹…」选目录后，
  维度 / region / 容器 / NBT 树 / 地图 / 断面 / 3D / 编辑 / 保存全部走浏览器内的 core，
  **Network 里没有任何 `/api/world/*` 或 `/api/source/*` 请求**（`npm run verify:local` 验收）。
- **P2 完成**：`EditSession.writeBackLocal()` → `VfsWorldStorage.write()` →
  浏览器 VFS（`.bak` + tmp/move 原子替换 + 回读校验），验收里检查了 OPFS 里的 `.bak` 与「回读校验全部通过」。
- **P4 完成**：`SAVE_EDITOR_BRIDGE=1` 启动时 `/api/world*`、`/api/source*`、`/api/fs*`、`/api/jobs*`
  以及 `POST /api/config/roots` 一律 403，只留 `/api/mcsm/*` + `/api/catalog/*` + 静态资源；
  bridge 模式禁用「保存 MCSM 配置」，连接只存在进程内存里并 30 分钟过期，重启即清空。
- **P5 完成**：`assets/<hash>.js|css` → `immutable`；`index.html` → `no-cache`；
  内容包 `/pack/*` → 长缓存（生产建议带版本号）。
- 剩余可选项：`blocks.json` 分片、扫描/地图进 Worker、Service Worker 离线、IndexedDB 记住目录句柄。

---

## 7. 验收清单

1. 选目录 → 只读浏览 32 维 / 2392 region / 容器 / 地图 / 3D，Network 面板里**没有任何本地存档请求**。
2. 改物品 + 破坏方块 → 保存 → 目录里出现 `.bak`，重读内容一致，无残留 `.tmp`。
3. 撤销能一步步回到打开时状态。
4. 导出的 region `.mca` / region zip 能被现有解析器重新读入。
5. 云服务器上 `GET /api/health` 正常，但**没有** `/api/fs/*`、`/api/source/open` 之类的本地文件接口。
6. MCSM：票据由 bridge 签发，字节直连 daemon；面板/daemon 的 apikey 不出现在 bridge 日志里。
7. 首访后再打开（强刷除外）全部走缓存，JS/CSS 304 或 memory cache。
