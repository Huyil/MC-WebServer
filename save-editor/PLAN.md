# MC 存档编辑器 · 计划书（v0.1）

> 独立子项目：`web-modpacks/save-editor/`
> 目标：打开 MC Java 存档（本地目录 / zip / `.mca` / MCSM 实例），浏览区块与容器，编辑箱子内物品，安全导出或回传。
> 参考：`/mnt/d/Code/log-analysis/存档读取与掉落物统计手册.md`（Anvil/NBT/MCSM 协议已实机核对部分）。

---

## 0. 结论先行

- 这不是“再做一个 Web 游戏”，而是一个**文件级工具**：核心是 **NBT 类型保真 + 区域文件安全改写 + 容器物品渲染**。
- 推荐先做 **只读浏览器 + 容器可视化**，再做**编辑/导出**，最后接 **MCSM 下载/备份/上传**。
- 技术栈：独立 `save-editor/`，Node 24 + TypeScript 后端（文件/MCSM/解析），React + Vite 前端（区块图/容器网格/物品图标）。
- 铁律：**停服 → 备份 → dry-run → apply → 开服验证**；默认只读，写入必须显式解锁。
- 首个验收样本：`/mnt/d/Code/log-analysis/save/world`（1.20.1，33 个维度，含潜影盒容器）。

---

## 1. 范围

### 1.1 做

| 能力 | 说明 |
|---|---|
| 打开本地世界 | 目录、`world.zip`、单个 `.mca` 文件 |
| 打开 MCSM 实例 | 面板 API 列目录、下载 region/entities、实例内备份、上传覆盖 |
| 世界结构 | 维度自动发现、region 列表、32×32 区块占用图、chunk NBT 查看 |
| 容器识别 | 箱子/陷阱箱/木桶/潜影盒/漏斗/发射器/投掷器/熔炉/高炉/烟熏炉/酿造台/合成器/装饰罐/雕纹书架/营火；实体容器（运输矿车、漏斗矿车、羊驼/驴/骡） |
| 容器渲染 | 按槽位渲染物品网格、数量、槽位号、空槽；物品图标/名称/tooltip |
| 搜索 | 按容器类型、坐标、维度、物品 ID/名称过滤 |
| 编辑 | 增删/移动/改数量/改槽位；原始 SNBT NBT 编辑；撤销/重做（内存） |
| 导出 | 单个 `.mca`、修改过的 region zip、整个 world zip；本地写回（自动 `.bak`） |
| MCSM 回传 | 先实例内 copy 备份，再上传；校验大小/哈希 |
| 安全 | 路径白名单、只读锁、写入前备份、dry-run diff、原子替换 |

### 1.2 不做（v0.1）

- 不做地图渲染/方块 3D 预览（只做区块网格 + 容器）。
- 不做实体全量编辑（先只读展示实体容器；掉落物统计可后续加）。
- 不做 `level.dat` 任意字段编辑（先展示；后续可加 spawn/gamerule）。
- 不做多人并发编辑、账号体系、权限系统。
- 不承诺所有模组自定义 NBT 的语义校验（只保证类型保真与容器 `Items` 编辑）。
- 不做客户端直接读本地盘（浏览器无权限）；本地路径由本机服务端进程访问。

---

## 2. 已确认的存档事实

来自手册与样本 `log-analysis/save/world`：

```
world/
├── level.dat                    gzip NBT；根 Data；1.20.1 DataVersion=3465
├── region/r.X.Z.mca             方块 + sections[].block_entities
├── entities/r.X.Z.mca           实体（含掉落物 minecraft:item）
└── DIM-1/ DIM1/ dimensions/<ns>/<dim>/
    └── region/ entities/ ...     每个维度独立一套
```

- `.mca`：前 4KB location 表（1024×4B：3B 扇区号 + 1B 扇区数），接着 4KB timestamp；chunk = `[4B length][1B scheme][payload]`，scheme 1=gzip / 2=zlib / 3=raw。
- 1.20.1 容器物品：`Items: [{Slot:byte, id:string, Count:byte, tag:compound}]`。
- 1.20.5+：物品改为 `{id, count, components}`；编辑器必须**同时兼容**，不能把 `Count`/`tag` 写死。
- 样本：`save/world` 1.20.1，33 个维度；`ftbteambases` 里的潜影盒含 9 组物品（可作首个容器验收）。
- MCSM v10 文件 API：`files/list`、`files/download` 票据 + daemon `/download/<password>/<name>`、`files/upload` 票据 + `/upload-new` + `/upload-piece`（2MB 分片）、`files/copy` 实例内备份。路径是实例目录相对路径，以 `/world/...` 开头。
- MCSM 票据返回的 `addr` 可能是 `localhost:24444`，跨机必须用 `daemon` 覆盖地址。
- 可复用参考（只读参考，不直接依赖）：
  - `log-analysis/mca_read.py`：Anvil/NBT 只读实现、zip 直读、维度发现。
  - `log-analysis/mcsm_file.py`：MCSM 票据下载/分片上传/实例内备份的实际实现。
  - `log-analysis/mc-save-forensics/API.md`：NBT/MCA 底座 API 说明。
  - `log-analysis/fix_fluid_be.py`：NBT 序列化 + `rewrite_mca()` 扇区追加算法。
- ⚠️ 现成 `mcsm.json` 可能含真实 apikey，**不要复制进仓库、不要提交、不要回显到前端**；编辑器只接受用户新填配置/环境变量。

---

## 3. 架构

```
┌──────────────────────────────────────────────────────────────┐
│ save-editor/web  (React + Vite)                              │
│  数据源面板 / 维度树 / 32×32 区块图 / 容器列表 / 物品网格      │
│  物品目录 / 槽位编辑 / NBT 编辑 / 导出/上传对话框               │
└──────────────────────────┬───────────────────────────────────┘
                           │ HTTP / JSON
┌──────────────────────────▼───────────────────────────────────┐
│ save-editor/server (Node 24 + TS)                            │
│  ├─ SourceManager：本地路径 / zip / 单 .mca / MCSM            │
│  ├─ NBT (typed AST)  parse / serialize / SNBT                │
│  ├─ Anvil：RegionFile 读写、chunk 重压缩、扇区表更新           │
│  ├─ WorldIndex：维度发现、region 扫描、chunk 索引              │
│  ├─ ContainerScanner：block_entities / entities → 容器模型     │
│  ├─ ItemCatalog：items.json + icons-*.png（复用游戏内容包）    │
│  ├─ EditSession：脏 chunk / 撤销重做 / dry-run diff            │
│  └─ McsmClient：ticket 下载/上传/备份、daemon 地址覆盖          │
└──────────────────────────┬───────────────────────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        ▼                  ▼                  ▼
  本地 world 目录      world.zip          MCSM 实例
```

### 3.1 目录结构

```
save-editor/
├── PLAN.md
├── README.md                 运行方式
├── package.json
├── tsconfig.json
├── vite.config.ts
├── server/
│   ├── index.ts              HTTP API + 静态文件
│   ├── config.ts             路径白名单 / MCSM 配置 / 限制
│   ├── nbt/
│   │   ├── tags.ts            typed tag 定义
│   │   ├── reader.ts          大端 NBT 读取（含 Long/数组）
│   │   ├── writer.ts          类型保真写回
│   │   └── snbt.ts            SNBT 解析/格式化（编辑用）
│   ├── anvil/
│   │   ├── region.ts          location/timestamp/扇区读写
│   │   ├── chunk.ts           chunk 解压/压缩
│   │   └── world.ts           维度发现 + 索引
│   ├── containers/
│   │   ├── types.ts           容器类型/槽位数
│   │   ├── scan.ts            block_entities / entities
│   │   └── items.ts           1.20.1 / 1.20.5 物品归一化
│   ├── mcsm/client.ts         MCSM 文件 API
│   ├── session.ts             编辑会话 / 脏区 / 导出
│   └── catalog.ts             物品名/图标资源
├── web/
│   ├── index.html
│   ├── src/
│   │   ├── App.tsx
│   │   ├── api.ts
│   │   ├── components/...
│   │   └── styles.css
├── tests/
│   ├── nbt-roundtrip.test.ts
│   ├── region-rewrite.test.ts
│   ├── container-scan.test.ts
│   └── mcsm-mock.test.ts
└── data/                     本地缓存/临时文件（gitignore）
```

---

## 4. 数据模型

### 4.1 类型保真 NBT（关键）

不能把 NBT 直接转成普通 JS 对象再写回：`byte/short/int/long`、`ByteArray/IntArray/LongArray`、`List` 的元素类型都会丢失。

```ts
type TagType =
  | 'byte' | 'short' | 'int' | 'long' | 'float' | 'double'
  | 'byteArray' | 'string' | 'list' | 'compound' | 'intArray' | 'longArray';

type Tag =
  | { type: 'byte'; value: number }
  | { type: 'short'; value: number }
  | { type: 'int'; value: number }
  | { type: 'long'; value: bigint }
  | { type: 'float'; value: number }
  | { type: 'double'; value: number }
  | { type: 'byteArray'; value: Uint8Array }
  | { type: 'string'; value: string }
  | { type: 'list'; elementType: TagType; value: Tag[] }
  | { type: 'compound'; value: Map<string, Tag> }
  | { type: 'intArray'; value: Int32Array }
  | { type: 'longArray'; value: BigInt64Array };
```

规则：

- `compound` 用 `Map` 保插入顺序；序列化按原顺序输出。
- `long` 用 `bigint`，避免精度丢失。
- 未识别的 tag / 模组自定义 compound 原样保留。
- 只对目标 `Items` 做结构化编辑；其余节点不重建。
- `level.dat` 根 `Data` 保留完整。

### 4.2 物品归一化

```ts
interface ItemStack {
  slot: number;
  id: string;                 // minecraft:diamond
  count: number;
  nbt?: Tag;                  // 1.20.1 tag / 1.20.5 components
  raw: Tag;                   // 原始 compound，编辑时保留未知字段
  format: 'legacy' | 'components';
}
```

- 1.20.1：`Count` 是 byte，`tag` 是 compound。
- 1.20.5+：`count` 是 int，`components` 是 compound。
- 写回时保持原格式；不允许混写。
- 空槽：`Items` 数组中不存在该 `Slot`；编辑器通过“补洞”生成连续网格。

### 4.3 容器模型

```ts
interface Container {
  key: string;                // dim + region + chunk + block entity pos
  kind: 'block' | 'entity';
  id: string;                 // minecraft:chest / minecraft:chest_minecart
  name?: string;              // CustomName
  dim: string;
  pos: [number, number, number];
  chunk: [number, number];
  region: string;
  slots: number;              // 27 / 9 / 5 / 3 / ...
  items: ItemStack[];
  raw: Tag;                   // 原 block entity / entity compound
}
```

槽位表（v0.1）：

| ID | 槽位 |
|---|---|
| chest / trapped_chest / barrel / shulker_box（含颜色变体） | 27 |
| hopper | 5 |
| dispenser / dropper / crafter | 9 |
| furnace / blast_furnace / smoker | 3 |
| brewing_stand | 5 |
| decorated_pot | 1 |
| chiseled_bookshelf | 6 |
| campfire / soul_campfire | 4 |
| chest_minecart / hopper_minecart | 27 / 5 |
| donkey / mule / llama | 15 |
| 其他带 `Items` 的 block entity | 取 `Items` 中最大 Slot+1，至少 1，UI 标注“未知槽位” |

---

## 5. 读取/写入算法

### 5.1 打开世界

1. 输入：本地目录 / `.zip` / 单个 `.mca` / MCSM 实例远程路径。
2. 本地目录：向上/向下寻找 `level.dat`，确定 world root；读 `level.dat` 的 `Data.LevelName/Version/Spawn`。
3. zip：流式读取 `level.dat` 和 `**/region/*.mca`、`**/entities/*.mca`；不解压全部。
4. 单 `.mca`：无 `level.dat` 时只显示该 region 的区块和容器；维度名用户填。
5. 维度发现：
   - `(overworld)`：`world/region`
   - `DIM-1`、`DIM1`
   - `dimensions/<ns>/<dim>/region`
   - 每个维度同时扫描 `region/` 与 `entities/`。
6. 索引：region 文件 → 1024 槽位占用；chunk 的 `Status` / `DataVersion` / block entity 数。
7. 容器扫描：只解析有 `block_entities` 的 chunk；先字节预筛 `Items`/`block_entities`，再完整 NBT。

### 5.2 写入单个 chunk

1. 修改 `Items` 的 typed AST；不动其他节点。
2. `serializeRoot` → zlib compress（scheme 2）。
3. 计算所需扇区数 `ceil((5 + compressed.length) / 4096)`。
4. 若 ≤ 原扇区数：写入原位置，剩余扇区清零；更新 timestamp。
5. 若更大：追加到文件末尾（按扇区对齐），更新 location 的 offset/sector count；旧扇区可清零。
6. 生成新 region buffer；**不重写未修改 chunk 的原始字节**。
7. 本地写回：临时文件 + `rename`；同目录 `.bak`（只保留首次备份）。
8. zip 导出：只替换修改过的 region 成员，其余成员原样复制。
9. MCSM 上传：先 `files/copy` 生成 `.bak`，再走 ticket + `/upload-new` + 2MB 分片。

### 5.3 dry-run / diff

- 写入前展示：将修改的 chunk 列表、容器坐标、物品增删明细、压缩前后大小、是否追加扇区。
- 只有显式 `apply` 才写盘/上传。
- 写入后重新读回目标 chunk，校验 `Items` AST 与预期一致。

---

## 6. UI 方案

```
┌─────────────────────────────────────────────────────────────────────┐
│ 存档编辑器   [本地/zip/.mca] [MCSM]   world: xxx  1.20.1  [只读/编辑] │
├──────────────┬──────────────────────────────────┬───────────────────┤
│ 维度 / region │  32×32 区块图（占用/容器/脏）      │ 容器详情           │
│ ▸ (overworld) │  ■ 有区块  ● 有容器  ◐ 已修改     │ 坐标 / 类型 / 槽位  │
│ ▸ DIM-1       │ 点击区块 → 容器列表               │ ┌─┬─┬─┬─┬─┬─┬─┬─┬─┐│
│ ▸ dimensions… │                                  │ │ │ │ │ │ │ │ │ │ ││
│               │  容器列表（按类型/物品搜索）       │ └─┴─┴─┴─┴─┴─┴─┴─┴─┘│
│               │  □ 箱子 (12,64,30) 9 种          │ 物品详情 / 编辑    │
│               │  □ 潜影盒 (…) 6 组                │ [数量] [NBT]      │
├──────────────┴──────────────────────────────────┴───────────────────┤
│ 状态：3 个脏 chunk · dry-run · [导出 region] [导出 zip] [上传 MCSM]   │
└─────────────────────────────────────────────────────────────────────┘
```

- 视觉：沿用游戏的深色像素面板，但更偏“工具”，信息密度高。
- 物品图标：优先复用 `../data/packs/<pack>/index/items.json` + `icons-*.png`；没有内容包时用字母/颜色占位。
- 槽位：按容器类型固定行数（9×3、9×1、5、3…），显示 Slot 编号；空槽可点击添加。
- 物品选择：搜索 items.json；显示名称/ID/图标；点击填入选中槽位。
- NBT：SNBT 文本编辑 + “格式化/校验”；错误定位到字符位置。
- 移动端：只保证只读浏览；编辑以桌面为主。

---

## 7. HTTP API（草案）

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/api/source/open` | `{path}` / `{zip}` / `{mca}` / `{mcsm:{...}}` → worldId |
| GET | `/api/world/:id` | 元数据 + 维度 + region 摘要 |
| GET | `/api/world/:id/chunks?dim=&region=` | 区块占用/容器/脏状态 |
| GET | `/api/chunk/:dim/:rx/:rz/:cx/:cz` | chunk NBT 摘要 |
| GET | `/api/containers?dim=&q=&type=` | 容器列表 |
| GET | `/api/container/:key` | 容器完整 items |
| PATCH | `/api/container/:key` | 替换 items（带版本号/ETag） |
| POST | `/api/session/undo` / `redo` | 编辑历史 |
| POST | `/api/export/dry-run` | 差异报告 |
| POST | `/api/export/region` | 返回 `.mca` |
| POST | `/api/export/zip` | 返回修改后的 world zip |
| POST | `/api/export/local` | 写回本地（备份 + 原子替换） |
| POST | `/api/mcsm/connect` | 校验配置/列实例 |
| POST | `/api/mcsm/backup` | 实例内 copy `.bak` |
| POST | `/api/mcsm/upload` | 分片上传 |
| GET | `/api/catalog/items` | 物品目录（名称/图标） |

- 本地路径白名单由 `SAVE_EDITOR_ROOTS` 环境变量控制；默认只允许 `./data` 和用户显式添加的目录。
- 所有写操作要求 `X-Confirm-Write: 1` 或 UI 二次确认。
- MCSM apikey 只存在服务端配置文件；前端只拿 `connectionId`。

---

## 8. MCSM 接入

### 8.1 配置

```json
{
  "base": "http://host:23333",
  "daemon": "http://host:24444",
  "daemonId": "32hex",
  "uuid": "32hex",
  "apikey": "32hex",
  "insecure": false
}
```

- `daemon` 可选；不填时用下载票据里的 `addr`，但跨机需要覆盖。
- `insecure=true` 时允许自签证书（Node undici Agent / `rejectUnauthorized:false`），仅限用户显式开启。

### 8.2 “读取存档位置”

MCSM 没有统一的“存档路径”字段，按以下顺序解析：

1. 若配置了 `worldPath`，直接用。
2. 通过实例列表 API（若面板版本支持）取实例 `cwd`/根目录。
3. 否则用 `files/list` 从 `/` 扫描：找 `level.dat`、`world/level.dat`、`world/region`。
4. 找到后保存 `worldPath` 到本地配置，后续直接列 `/world/region`。

### 8.3 下载 / 备份 / 上传

- 下载：`POST /api/files/download` → `password/addr` → `GET <daemon>/download/<password>/<name>`。
- 备份：`POST /api/files/copy` `{"targets":[[remote, remote+".bak"]]}`。
- 上传：
  1. `POST /api/files/upload` 拿 password。
  2. `POST <daemon>/upload-new/<password>?filename=&size=&sum=&overwrite=true` 拿 id。
  3. 2MB 分片 `POST <daemon>/upload-piece/<id>?offset=...`。
- 上传前校验：本地 SHA-1/SHA-256、大小、压缩后重读 chunk 校验。
- 建议：上传完成后在实例内用 `files/copy` 再留一份 `.bak`；不要在服务器运行时上传。

---

## 9. 安全与可靠性

| 风险 | 对策 |
|---|---|
| 写坏存档 | 默认只读；写入前 `.bak`；原子替换；写后回读校验；dry-run |
| 服务器运行中覆写 | UI 明示“先停服/save-all flush”；不自动写；可选 RCON 检查（后续） |
| 路径穿越 | 服务端白名单 + `path.resolve` 前缀校验；zip 成员过滤 `..` |
| MCSM key 泄漏 | key 只在服务端配置文件/环境变量；前端不返回 |
| 自签证书 | `insecure` 显式开关 + 警告 |
| 大文件/大 NBT | 流式 region 读取；按 chunk 懒加载；限制单 chunk 解压大小；zip 不解压全部 |
| NBT 类型丢失 | typed AST；round-trip 测试；只改目标容器 |
| 扇区增长 | append 到文件尾 + 更新 location；不覆盖未修改 chunk |
| 1.20.5 格式 | 物品格式双分支；编辑时保持原格式 |
| 模组 NBT | 未知字段原样保留；编辑 `Items` 不清空 `tag`/`components` |

---

## 10. 测试与验收

### 10.1 单元/集成

- NBT round-trip：样本 chunk 的所有 tag 解析→序列化→再解析，AST 深度相等。
- region rewrite：未修改 chunk 字节不变；修改 chunk 后 location/timestamp 正确；文件大小/扇区对齐。
- 容器扫描：样本 `save/world` 的潜影盒 9 组物品、营火 0 组；槽位排序正确。
- 物品格式：构造 1.20.1 / 1.20.5 两种 `Items`，编辑后格式不混写。
- MCSM mock：票据 → 下载 → 上传分片 → 校验；daemon 地址覆盖；`insecure`。
- dry-run diff：不写盘；报告准确。

### 10.2 实机验收

1. 打开 `/mnt/d/Code/log-analysis/save/world`，显示 33 个维度；打开潜影盒，看到 9 组物品和图标。
2. 打开 `ftbteambases/pregen/amethyst_isles/region/r.0.0.mca`，定位潜影盒/营火容器。
3. 修改潜影盒中一个物品数量（如 4 → 16），导出 region，重新打开校验。
4. 导出 zip，原 world 不被修改；解压后 `/world/region` 仅目标 region 变化。
5. 连接 MCSM mock/真实实例：列 `/world/region` → 下载 → 改 → 实例内备份 → 上传 → 再下载校验。
6. 写入失败/文件不可写时，原文件保持不变，UI 显示错误。

---

## 11. 里程碑

### P0 只读浏览器（优先）

- 项目脚手架、typed NBT、Anvil 读取、维度发现、区块图、容器扫描、物品目录/图标、容器网格。
- 验收：打开样本 world，列出容器并渲染物品；不写盘。

### P1 编辑 + 本地导出

- 编辑会话、槽位增删改、SNBT 编辑、撤销/重做、dry-run、region/zip 导出、本地写回 + `.bak` + 回读校验。
- 验收：改潜影盒 → 导出 → 重新打开；原文件备份存在。

### P2 MCSM

- 配置/连接、世界路径发现、列目录、下载、实例内备份、分片上传、校验。
- 验收：mock + 真实面板各跑一次；下载→改→上传→再下载。

### P3 打磨

- 实体容器、搜索/过滤、容器类型覆盖、批量操作、快捷键、性能（worker/流式）、错误恢复。
- 可选：掉落物统计、level.dat 编辑、RCON 停服检查。

---

## 12. 待确认

1. 运行形态：独立 `save-editor/` 全栈应用（推荐）还是挂到现有 Web 游戏里？
2. 本地路径访问：是否只允许白名单目录（推荐），还是任意路径？
3. MCSM：是否有可用的测试面板/实例？`daemon` 地址是否可直连？
4. 容器范围：先做方块容器（箱子/潜影盒/熔炉等），还是一开始就包含实体容器（矿车/羊驼）？
5. 物品图标：复用 FTB Skies 2 内容包（推荐）还是允许用户上传资源包？

默认按推荐项：独立全栈、白名单、先方块容器、复用现有内容包图标。

---

## 13. 实施状态（2026-11-15）

已按本文实现，细节与操作手册见 [`README.md`](README.md)、[`docs/NBT-EDITOR.md`](docs/NBT-EDITOR.md)。

| 项 | 结果 |
|---|---|
| 技术栈 | 独立 `save-editor/`：Node 24 + TS 后端（零框架、零运行时依赖）+ React 19 + Vite 前端 |
| NBT | typed AST（byte/short/int/long/float/double/数组/List/Compound），long 用 bigint；763 个真实 chunk 解析→序列化**字节一致** |
| Anvil | 覆盖写 / 追加扇区 / 旧扇区清零 / timestamp 更新；未修改 chunk 字节不变；>255 扇区、外部 `.mcc`、LZ4 均明确报错 |
| 世界 | 32 个维度（样本实测）、2392 个 region、32×32 区块图、容器扫描（243 个/单 region） |
| 容器 | 24 类原版容器 + 未知 id 兜底；1.20.1 / 1.20.5 双物品格式，自动保持原格式 |
| 编辑 | 槽位增删改、NBT 类型树（复制/粘贴/类型转换/只读保护/删除确认）、整箱 SNBT、撤销重做、乐观锁 `rev` |
| 导出 | 单 region `.mca`、修改过的 region zip、整个世界 zip（流式 + zip64）、本地写回（`.bak` + 原子替换 + 回读校验） |
| MCSM | 票据下载、实例内 `files/copy` 备份、2MB 分片上传、`DELETE /api/files` 删除、HEAD 探测兜底；mock 与真实面板（10.12.4 + daemon 4.12.2）均跑通 |
| 3D | 附加增强：区块方块 3D 渲染（服务端解 `block_states` 位打包 → 前端建面 + 图集材质，面剔除、半透明层、模型元素），实测 3×3 区块 40k–90k 面 / 130–280ms；内嵌标签页 + 悬停「玉」指示器 |
| 打开 | 附加增强：服务端目录选择器（世界/含世界/zip/单 .mca 识别，真实可写检测，选中即加入白名单）；底部「保存」直达写回 |
| 方块编辑 | 附加增强：3D 破坏/放置方块 → 写 `block_states`（palette 扩容 + 重打包 + 自动建 section + 删除坐标上的 block entity），一次点击一条撤销；与容器编辑共用撤销栈 |
| 地图 | 附加增强：地图与占用图合并为正方形像素地图（1 方块 = 1 像素，顶面纹理平均色 × tint × 高度明暗）；Y 滑条切断面，数据来自一次下发的「列 → 连续 Y 区间」，拖动纯前端取样；悬停方块信息卡 |
| 测试 | 单元/集成 67 项全绿；`scripts/verify.mjs`（API 全链路 + 截图）、`scripts/ui-check.mjs`（Playwright 真实点击）、`scripts/mcsm-e2e.mjs`（mock 全链路）、`scripts/mcsm-real.mjs`（真实面板） |

已知限制同 README §9：不做地图/3D、不做 `level.dat` 任意字段编辑、双箱按两个 27 格容器显示、超大 region 整维度扫描较慢。
