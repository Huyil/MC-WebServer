# MC 存档编辑器（save-editor）

打开 Minecraft Java 存档（目录 / zip / 单个 `.mca` / MCSM 实例），浏览区块与容器，编辑箱子里的物品与 NBT，安全导出或回传。

> 独立子项目：位于 `web-modpacks/save-editor/`，与根目录的 Web 游戏互不依赖（只复用 `data/packs/` 里的物品索引与图标图集）。

![容器与区块图](artifacts/ui-container.png)
![NBT 树编辑](artifacts/ui-tree-expanded.png)
![像素地图](artifacts/ui-map.png)
![3D 区块渲染 + 玉指示器](artifacts/ui-3d-inline.png)

---

## 1. 这是什么

- **文件级工具**，不是又一个 Web 游戏：核心是 **NBT 类型保真 + Anvil 安全改写 + 容器物品渲染**。
- 前端 React + Vite，后端 Node 24 + TypeScript（无框架、零运行时依赖，除 `react`）。
- 默认只读浏览；写入必须经过 **dry-run → 备份 → 原子替换 → 回读校验** 四道关。

## 2. 快速开始

```bash
cd save-editor
npm install

# 允许打开的存档根目录（不设的话只能打开 ./data 与 ../data/saves）
export SAVE_EDITOR_ROOTS=/path/to/saves

# 开发：同时起后端(3082) 与 Vite(5173)
npm run dev

# 或：构建前端后，只起后端（生产/验收模式）
npm run build
npm start            # http://127.0.0.1:3082
```

浏览器打开 <http://127.0.0.1:3082>，在顶栏 **来源** 下拉里选 **＋ 本地文件夹…**（浏览器直读写）
或 **＋ MCSM 实例…**（远程按需）。服务端模式也可以直接用 URL 打开：

| 输入 | 说明 |
|---|---|
| `/path/to/world` | 含 `level.dat` 的世界目录（也可以是它的父目录） |
| `/path/to/world.zip` | 存档压缩包（只读，导出后替换） |
| `/path/to/r.0.0.mca` | 单个 region 文件（无 `level.dat`，只显示区块与容器） |

`/?world=/path/to/world&region=r.0.0.mca`（路径必须在 `SAVE_EDITOR_ROOTS` 里）。

### 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `SAVE_EDITOR_ROOTS` | `./data`、`../data/saves` | 路径白名单（`:` 分隔；Windows 用 `;`） |
| `SAVE_EDITOR_ALLOW_ANY` | `0` | `1` = 关闭白名单（不推荐） |
| `PORT` / `HOST` | `3082` / `127.0.0.1` | 监听地址 |
| `SAVE_EDITOR_DATA` | `./data` | 缓存/导出临时目录 |
| `SAVE_EDITOR_PACK` | 自动探测 | 指定内容包 `index/` 目录 |
| `SAVE_EDITOR_READONLY` | `0` | `1` = 禁止一切写入 |
| `SAVE_EDITOR_MCSM` | `./data/mcsm.json` | MCSM 配置落盘位置（0600） |
| `SAVE_EDITOR_LOG` | `0` | `1` = 打印每个 API 请求 |

## 3. 能力与进度（对应 PLAN.md）

| 计划 | 状态 | 说明 |
|---|---|---|
| **P0 只读浏览** | ✅ | 维度发现（样本 32 个）、region 列表、32×32 区块图、容器扫描、物品目录 + 图标 |
| **P1 编辑 + 导出** | ✅ | 槽位增删改、NBT 树/SNBT 编辑、撤销重做、dry-run、region/zip 导出、本地写回（`.bak` + 回读校验） |
| **P2 MCSM** | ✅（mock + 真实面板 10.12.4 均跑通） | 票据下载、实例内 `files/copy` 备份、2MB 分片上传、`DELETE /api/files` 清理、daemon 地址覆盖、`insecure`、列表不可用时的 HEAD 探测兜底 |
| **P3 打磨** | 部分 | 实体容器、搜索过滤、容器类型覆盖、批量确认、**3D 区块渲染**；未做 worker/虚拟滚动 |
| **附加：3D** | ✅ | 直接渲染 `.mca` 里的区块方块（不是 plan 原定的"不做 3D"，属于后续增强，见 §4.3） |
| **附加：浏览器 VFS** | ✅ 适配器 | 选中的文件夹 = 虚拟工作目录；`.bak` + tmp/move 原子替换；13 项自检（[docs/CLOUD-VFS.md](docs/CLOUD-VFS.md)） |

### 容器类型覆盖

箱子 / 陷阱箱 / 木桶 / 潜影盒（含 16 色）/ 漏斗 / 发射器 / 投掷器 / 合成器 / 熔炉 / 高炉 / 烟熏炉 / 酿造台 / 装饰罐 / 雕纹书架 / 营火 / 讲台 / 唱片机 / 运输矿车 / 漏斗矿车 / 驴 / 骡 / 羊驼。

未知 id 但带 `Items` 的方块实体/实体也会被收录，槽位数按 `Items` 里最大 `Slot` 推断，并在 UI 标注「未知槽位」。

### 物品格式

- **1.20.1（legacy）**：`{Slot:byte, id:string, Count:byte, tag:compound}`
- **1.20.5+（components）**：`{slot:int, id:string, count:int, components:compound}`

按容器内既有物品自动判定并**保持原格式**写回；空容器用 `DataVersion` 兜底。绝不混写两种格式。

## 4. NBT 编辑器（对标 `/ftblibrary nbtedit`）

容器详情里三个标签页：**物品详情** / **NBT 树** / **整箱 SNBT**。物品自身的 `tag` 也有独立的 NBT 树编辑器。

```
┌ 容器 ───────────── Compound ▾  7 项 ────────────── ＋ ┐
│  keepPacked      [Byte ▾]    0    b                  │
│  x               [Int  ▾]   -251                 只读 │
│  y               [Int  ▾]    94                  只读 │
│ ▾Items           [List ▾] 元素[Compound ▾] 2 项    ＋ │
│   ▸ #0           [Compound ▾]  3 项                  │
└──────────────────────────────────────────────────────┘
```

相比 FTB 原版补齐的缺口：

| 能力 | FTB `nbtedit` | 本编辑器 |
|---|---|---|
| LongArray | ❌ 完全不可编辑 | ✅ 整串编辑 + `Long` 精度走 `bigint` |
| 撤销/重做 | ❌ | ✅ 草稿级（`Ctrl+Z`）+ 存档级（服务端历史） |
| 复制/粘贴 | 只有复制 | ✅ 复制/粘贴子树（SNBT 互通），粘贴自动去重名 |
| 类型转换 | ❌ | ✅ 数值/字符串/数组 ↔ 列表，不可转换的组合直接禁用 |
| 危险字段 | 从树里删掉 | ✅ 显示为「只读」徽章，服务端比对原值拒绝修改 |
| 删除保护 | 无确认 | ✅ 删 `id`/`Items`/`Count` 等二次确认 |
| 数据类型 | 严格保留原 Tag | ✅ 同样保留，且 long 不经过 `Number`（无 2^53 精度丢失） |
| 空 List | 首个元素定类型 | ✅ 显示并可选元素类型，保留原始声明 |
| 错误反馈 | 30KB 静默丢弃 | ✅ 提交前校验 + 服务端明确报错 |
| 搜索 | ❌ | ✅ 键名/值过滤，`Ctrl+F` 聚焦 |

快捷键（焦点在树内时）：`Ctrl+C` 复制 · `Ctrl+V` 粘贴 · `Delete` 删除 · `Space` 折叠/展开 · `Ctrl+F` 搜索 · `Esc` 取消选中 · `Ctrl+Z` 撤销草稿。

> 详细设计与调研依据见 [docs/NBT-EDITOR.md](docs/NBT-EDITOR.md)。

## 4.1 打开存档：统一的「来源」下拉

顶栏现在只有一个 **来源** 下拉（`本地文件夹` / `MCSM 实例` 共用同一份来源模型）：

![来源下拉](artifacts/ui-local-mode.png)

- **＋ 本地文件夹…** → 系统目录选择框，选一个含 `level.dat` 的世界目录：
  存档**不会上传**，维度/region/容器/地图/3D/编辑/保存全在浏览器里（core + VFS）；
  写回是 `.bak` + tmp/move 原子替换 + 回读校验；需要 Chrome/Edge（File System Access API）。
- **＋ MCSM 实例…** → 面板地址 + apikey；「按需打开」只拉 region 清单，用到哪个 region 才下哪个。
- 打开过的来源会记在 IndexedDB（`sources`）：下次从下拉直接选，
  本地来源会重新申请文件夹权限；MCSM 连接过期会自动弹回连接框（预填面板地址 / 世界目录）。
- 切换来源 = 切换后续所有读写路径（`LocalEditor` ↔ `httpApi`），旧世界的维度/region/容器状态会先清空。

服务端模式（`SAVE_EDITOR_ROOTS` 白名单 + URL `?world=/path/to/world`）仍保留给本地开发 / 兼容旧流程，
但不再有独立的「浏览…」入口——避免和来源下拉重复。

## 4.2 服务端模式（URL / 白名单）

服务端模式不再有图形化目录浏览器，两种打开方式：

- URL：`/?world=/path/to/world&region=r.0.0.mca`（路径必须在 `SAVE_EDITOR_ROOTS` 里）；
- 或 `POST /api/source/open`（白名单见 `GET /api/config`）。

`SAVE_EDITOR_ROOTS` 用 `:` 分隔（Windows 用 `;`），默认只允许 `./data` 与 `../data/saves`。

## 4.3 地图（真·无限缩放 / 按需下载）

中间栏是 **地图** 与 **3D** 两个标签。地图重做过：不再是「一次拼 5×5 再切图」，
而是一个**连续相机** + **按 .mca 分块按需下载**的真地图。

![世界总览](artifacts/ui-map-overview.png)
![无极缩放](artifacts/ui-map-zoom.png)

### 相机模型（修掉了「放大不跟鼠标 / 缩放后不能平移」）

```
screen = center + (world - focus) * scale
```

- `focus` = 屏幕中心对应的**世界方块坐标**（浮点），`scale` = 每方块多少屏幕像素；
- 缩放永远绕鼠标：解出鼠标下的世界点 → 改 `scale` → 让这个点回到鼠标处；
- 缩放范围 `1/8192 … 64 px/方块`，**与加载了哪个 region 完全解耦**，所以不会因为切 region 而跳；
- 平移只是 `focus -= delta / scale`，任何缩放档位下都能平移。

UI 验收实测：连续 5 次滚轮后锚点漂移 **0.0 方块**；放大后拖动可正常平移（`scripts/ui-check.mjs`）。

### 底图 = 文件名 hash，不下载内容

连上 MCSM 后只读 **文件名清单**（`/tile-manifest`，一次 0.5s，974 个 region 也只有几十 KB），
每个 `.mca` 按文件名 hash 出一个色块画在它真实的世界坐标上。**一个字节都不下载**就能看到整个存档的轮廓。

### 放大 / 单击才下载，带进度

- 视野内出现、且屏幕上一方块 ≥ 1/40 像素时，自动下载视野内的瓦片（按到屏幕中心距离排序，最多 24 块）；
- 点未下载的色块 = 立即下载这一块（并顺带打开它的容器列表）；
- 下载是**异步队列**（远程并发 2、本地 4），已打开的区块不受影响；
- 顶部进度条：批次进度 + 每块的阶段（排队 / 下载 / 解析 / 烘焙）；
- 下载 → 解析（走共享 `chunkCache`）→ 烘成 512² `ImageBitmap` + 64² 缩略图，之后所有缩放平移都只是 `drawImage`。

### 地图与 3D 共用一套解析器

`World.chunkCache`（`core/chunk-cache.ts`）按 `(dim, region, index)` 缓存**解析后的区块**
（`sections` + `block_entities`），地图（`columnstack` / `tile`）、3D（`render`）、容器扫描都读它。

| 场景（样本 r.0.0.mca，1006 区块） | 之前 | 现在 |
|---|---|---|
| 地图首次解析 | ~480ms | ~380ms（并发 8） |
| 3D 在同一 region 打开 | ~220ms（重新解压+解 NBT） | **~40ms**（命中缓存） |
| 地图再切回来 | ~480ms | ~200ms（只重算列） |
| 切到 3D 再切回地图 | 重新下载 + 重新解析 | **0 次下载、0 次解析** |

标签页用 CSS 隐藏而不是卸载，canvas / WebGL 场景不会销毁重建。

### 刷新与重连

- 工具栏「重下当前 / 重下视野」、悬停卡片「重下这块」：只重下对应的 `.mca`，其他区块不动；
  重下会同时丢掉服务端/本地的解析缓存（`POST /api/world/:id/invalidate`），否则拿回来的还是旧 sections；
- 「当前选择」面板的「更新渲染」：按**框选区域**涉及的 region 重下（服务器上改了几个方块只需重下 1~4 个文件）；
- MCSM 连接被面板清理时**自动重连**（凭据在 localStorage），并每 4 分钟心跳一次，不打断当前视角。

### 维度覆盖

`DIM-1`（下界）/ `DIM1`（末地）/ `dimensions/<ns>/<dim>`（自定义维度）全部枚举，地图与 3D 都可达；
远程模式按维度惰性拉 region 清单（实测：主世界 974、下界 164、末地 93、`sgjourney:abydos` 136）。
`entities/` 有独立入口（顶栏 **entities/** 按钮）：按维度列出实体 region 文件、解析出
**全部实体类型**（不只是掉落物）的统计与样本坐标，点一行直接跳到 3D 定位。
覆盖 `entities/`、`DIM-1/entities`、`DIM1/entities`、`dimensions/<ns>/<dim>/entities`
（实测 `dimensions/ae2/spatial_storage/entities/r.0.-1.mca` 也能正确解析）；
1.16 及更早没有 `entities/` 目录时自动退回 `region/` 的 `Level.Entities`。
另外右栏「掉落物」+「全服掉落物」专门统计 `minecraft:item`。

![entities/ 实体浏览](artifacts/ui-entities.png)

## 4.4 3D 区块渲染（流式加载）

中间栏切到 **3D** 标签（或在容器详情里点「3D 查看」），直接渲染 `.mca` 里的方块。
**不是只加载一个区块**：以相机目标所在区块为中心，按视距加载 3×3 / 5×5 / 7×7，平移时增量补载、远处卸载：

![3D 区块渲染 + 玉指示器](artifacts/ui-3d-inline.png)

**管线**：

```
.mca → 解压 → NBT sections[].block_states（palette + 位打包 data）
     → 服务端解包成 4096 个 uint16（只传非空气 section，base64）
     → 前端按 blocks.json 的模型元素建面（六向面剔除）
     → 单个 BufferGeometry + 图集贴图（不透明 alphaTest / 半透明 DoubleSide）
```

**能看什么**：

- 六面材质（`blocks.json` 的 faces）、单/多元素模型（台阶、楼梯、栅栏、火把、地毯…）、十字模型（草、花）、
  水/玻璃/冰（独立半透明层）、树叶与玻璃的镂空（alphaTest）。
- 面剔除：相邻完整不透明方块之间不画面；同种液体/玻璃之间不画内面。
- `未知方块` 默认隐藏（内容包没有的模组方块），勾选后用品红缺材质显示——避免整片占位方块挡住地形。
- **视距 3×3 – 17×17** 可选，相机平移会自动加载新区域、远处卸载；同一套 palette 的材质只拉一次。
- **Y 范围**：只加载/渲染指定高度区间（例如 `100 .. 140` 看某一层建筑），服务端只下发相交的 section，省带宽也省显存。
- **各向异性过滤**：1× / 2× / 4× / 8× / 16×（按显卡上限），斜看地面时纹理更清晰。
- **纹理过滤**：锐利（关 mipmap，远处的接缝白边消失，轻微闪烁）/ 平滑（开 mipmap）。
  图集 UV 还内缩了 1 个纹素，减少相邻 tile 的采样渗色。
- 左键旋转、右键平移、滚轮缩放；可保存当前视角 PNG。
- **可编辑**：切到「破坏」点方块即挖掉；「放置」按当前指向面的外侧放一个新方块（填 id 或点「吸取」）。
  整批改动算**一步撤销**；破坏方块时会同时删掉该坐标的 block entity（不会留下幽灵箱子）。
- **鼠标悬停方块会显示「玉」式信息卡**（图标 / 中文名 / ID / 坐标），并给目标方块加白色线框。

**性能实测**（样本 `r.-1.0.mca` 的基地区块，1 台 WSL 机器）：

| 场景 | 数据量 | 结果 |
|---|---|---|
| 3×3 区块载荷 | 144 sections / 111 种方块 | 服务端解包 44ms，JSON 1.6 MiB（gzip 后约 300 KiB） |
| 几何构建 | 519,516 方块 | 约 130–280ms，40k–90k 个面 |
| 渲染 | 单材质 + 图集 | 2 个 draw call（不透明 + 透明） |

**限制**：不做环境光遮蔽/光影；忽略方块朝向（stairs/log 的 `facing`/`axis` 暂按默认模型）；
不渲染实体与方块实体（箱子会显示为木板）；1.12 及更早的数值 id 没有名称表，显示为缺材质。

### 前后端分工（3D 是谁渲染的？）

**渲染全部在浏览器**（three.js / WebGL），服务端不做任何画面合成：

| 环节 | 谁做 |
|---|---|
| 读 `.mca`、解压、找扇区、NBT 解析 | 服务端 |
| `sections[].block_states` 的 palette + 位打包解码 | 服务端（下发 base64 uint16） |
| 面剔除、模型元素、UV、顶点色、几何构建 | **浏览器** |
| 上传 GPU、光照烘焙、相机、拾取（射线） | **浏览器** |
| 写入方块 / 物品、region 安全改写、备份、回读校验 | 服务端（会话内存，点「保存」才落盘） |

服务端的作用是「文件 + NBT 权威」：浏览器读不到本机磁盘，也不该把逐帧渲染塞给服务端（延迟和带宽都不划算）。
所以服务端只做一次性的数据解包与安全写回，渲染循环留在前端。

### 4.4.1 选择 / 当前选择 / 已修改

- **左键单击**方块 = 单选（金色框）；**左键按住拖拽** = 框选一个立方体（蓝色框，可多个叠加）；
  左键不会清空已有框选。
- **右键**：点空白清空全部；点某个框选区内只删那个框；点单选方块只取消单选。
- **中键长按旋转**（滚轮仍是缩放），旋转速度降到 0.32×，旋转中心自动切到当前选择中心
  （相机与目标一起平移，屏幕不跳）。
- **右键拖拽平移**：平移速度随相机距离衰减（放大时更慢，缩小时保持）；右键拖拽不会取消选择；
  左键框选中途按右键可同时平移，框选起点不动、落点跟着视角走。
- 右侧详情新增 **当前选择** / **已修改** 标签页：
  - 当前选择按 `(方块 id + NBT)` 分组，物品栏网格 + MC 风格右下角数量（位数多字号缩小），
    带 NBT 的淡金色圆角底；可按数量或 NBT 长度排序、筛选。
  - 点方块打开 NBT 编辑器；给无 NBT 的方块保存时会警告「新增 NBT 可能无效」，可选
    **全部 / 单个坐标 / 取消**。
  - 已修改列出本次会话相对原始存档的方块/NBT 差异，点一行在 3D 里定位（撤销后自动消失）。
- 容器列表与容器详情整体移到右栏；原来会挤动地图高度的 chunk 信息条已并入标题栏。

## 4.4.1 玩家数据编辑（背包 / 末影箱 / 饰品槽）

顶栏 **玩家数据** 按钮：列出 `playerdata/` 下的所有玩家，点进去编辑。

![玩家数据](artifacts/ui-player.png)
![饰品槽](artifacts/ui-player-acc.png)

### 能编辑什么

| 区域 | 槽位 | 说明 |
|---|---|---|
| 快捷栏 | 0..8 | 当前选中槽位会标出来 |
| 主背包 | 9..35 | 9×3 |
| 护甲 | 36..39 | 脚 / 腿 / 胸 / 头（UI 从上往下） |
| 副手 | 40 | |
| 末影箱 | 0..26 | 在 `EnderItems` 里，独立编号 |
| **饰品槽** | 模组决定 | Curios 的 head / necklace / ring / belt… |

每格可：点选 → 改数量 / 替换 / 删除；空槽点击直接从物品目录挑一个放进去。
「属性」页可以改 `Health` / `foodLevel` / `XpLevel` / `playerGameType` 等白名单字段
（`Brain` / `attributes` / `recipeBook` 这些**拒绝修改**，避免写坏）。

### 饰品槽（Curios）是怎么找到的

实测 FTB Skies 2（Forge 1.20.1）的真实结构：

```
playerdata/<uuid>.dat
 └─ ForgeCaps
      └─ "curios:inventory"
           └─ Curios (list)            ← 每个元素 = 一种槽位类型
                ├─ Identifier: "head" / "necklace" / "ring" / "belt" …
                └─ StacksHandler
                     ├─ Visible (byte)
                     └─ Stacks → Items (list)   ← 和原版物品结构一样
```

`ring` 这类槽位可以有多个子槽（样本里是 3 个）。写回时只替换 `Stacks.Items`，
`Visible` / `Cosmetics` / `Renders` / `DropRule` 全部原样保留；
**不会凭空创建槽位**（那会和模组的槽位注册表冲突）。

没装饰品模组的存档（例如 1.21.1 的 AE2 测试实例）会明确提示「这个存档没有饰品数据」，
而不是显示一个空面板让人以为坏了。

### 完整 NBT 编辑（不只是背包）

![玩家完整 NBT](artifacts/ui-player-nbt.png)

「完整 NBT」页给的是**整棵玩家 NBT 树**，和容器/方块的 NBT 编辑器是同一个组件：

- 50 个顶层字段全部可改（`Brain` / `attributes` / `recipeBook` / `ForgeCaps` / 模组数据…），
  支持改类型、增删子项、复制粘贴子树、搜索过滤；
- `UUID` 与 `DataVersion` **受保护**：改 UUID 会被服务端拒绝（会导致存档认不出这个玩家），
  树里丢了 UUID 会自动补回；
- 改完点「保存玩家数据」才写盘（树草稿和背包草稿分开记，会提示哪边有未保存改动）。

也就是说玩家数据和方块 NBT 一样，**什么都能改**，不是只能改背包。

### 写回安全

与容器编辑同一套规矩：改完点「保存玩家数据」才写盘，
先留 `playerdata/<uuid>.dat_bak`（只留第一份），写完**回读校验**槽位内容。

### ⚠️ 玩家必须离线才能改（这条很关键）

玩家在线时，服务器内存里有一份权威数据；任何一次自动存档（默认 5 分钟）
或玩家下线都会把内存版本写回磁盘，**静默覆盖**我们改好的文件。

实测验证（1.21.1 + AE2 实例，0 人在线）：
1. 下载 `playerdata/<uuid>.dat`，把某物品数量改成 9、加一颗 `diamond ×42`；
2. 上传覆盖（1241 字节，md5 一致）；
3. 执行 `save-all flush`；
4. 重新下载 → **修改仍在**（`diamond ×42` 还在）。

所以产品里加了强制闸：远程模式点保存前会先查在线状态
（往实例发 `list` 再解析控制台输出）：

| 状态 | 行为 |
|---|---|
| 玩家不在线 | 直接写 |
| **玩家在线** | **拒绝写入**，提示「请先让他退出游戏」 |
| 查不到（读不到 list 输出） | 弹确认框，说明覆盖风险，让用户自己决定 |

玩家面板顶部常驻一条状态条显示当前在线名单，可手动刷新。


### 玩家名从哪来

按可靠性依次尝试：`usercache.json` → `usernamecache.json` →
`ftbteams/player/<uuid>.snbt` 的 `player_name` → `ftbchunks/<uuid>.snbt`。
都没有就显示 UUID 前缀，**不编造名字**。
（实测样本存档没有 usercache，全靠 ftbteams 拿到了全部 29 个玩家名。）

## 4.4.2 物品材质与悬浮详情

![物品悬浮详情](artifacts/ui-tooltip.png)

- **材质**：优先内容包图集（`/pack/icons-*.png`）按 id 精确匹配；
  匹配不到时按 id 哈希成稳定色块，并显示物品名缩写 + 模组名，
  相邻两个未知物品也能一眼区分。
- **悬浮信息**：名称（中文名 / 自定义名 / id）、数量、所属模组、有没有材质、
  耐久 / 伤害、附魔、Lore、1.20.5+ 的 components 键名、以及 NBT 摘要。
- 玩家身上若有「内容包里没有材质」的物品，面板顶部会明确列出是哪几种
  （这类物品只能显示色块 —— 是**内容包缺数据**，不是渲染坏了）。

## 4.5 方块编辑：在线 / 离线，单选 / 框选

右栏「当前选择」面板顶部有 **执行方式** 切换，下面单选、框选各一组动作
（`读取信息 / 放置(填充) / 清除 / 修改NBT`，框选另有 `更新渲染`）：

| | 在线操作 | 离线修改 |
|---|---|---|
| 走什么 | MCSM 往实例发原版命令（`setblock` / `fill` / `data merge block`） | 直接改 `.mca` |
| 生效 | 立即（游戏侧执行） | 本地/VFS 立即；MCSM 模式改完点底部「保存」→ 实例内 `files/copy` 出 `.bak` → 分片上传覆盖 |
| 读方块 | `data get block`，装了 KubeJS 探针则用 `seprobe`（能读 id + properties） | 直接扫 region 里的 `block_states` |
| 前提 | **实例在运行** + 区块已加载（否则游戏回 "That position is not loaded"） | 无 |
| 撤销 | 不支持（命令不可逆） | 支持，共用会话撤销栈 |

- 3D 头部另有 `浏览 / 破坏 / 放置` 三种鼠标模式，每次点击 = 一批改动 = **一条撤销记录**。
- 撤销/重做只改**会话内存**；只有点底部 **保存** 才写盘：
  生成 `.bak` → 原子替换 → 回读校验。**远程（MCSM）模式同样支持**：
  `RemoteWorldStorage.write()` 先在实例内 `files/copy` 出 `.bak`，再把改好的字节
  分片上传覆盖（实测：改一个方块 → 保存 → 服务器上 `r.0.0.mca` 的 mtime 与内容都变了，
  `.bak` 保留旧内容）。
- KubeJS 探针脚本：`kubejs/save-editor-probe.js`，放到实例的 `kubejs/server_scripts/`，`/reload` 一次即可。

### 方块 NBT 页面：带方块渲染

![方块 NBT 编辑](artifacts/ui-block-nbt.png)

左侧是**方块等距渲染预览**（Canvas 2D，不引 three）：
按内容包的 `blocks.json` 画顶面 + 两个侧面，多元素模型（台阶/楼梯/火把）按
`elements` 的 from/to 逐个盒子画，十字模型（花草）画交叉片。
内容包没有这个方块时显示「内容包无此方块」占位，而不是一张空白图。

右侧是可编辑的 NBT 树，底部 `复制 / 保存`；保存按钮在有改动时会变成「保存（有改动）」。

### NBT 页面（读 / 改 / 复制 / 保存都在这）

点「修改NBT」打开 **NBT 树编辑器**，底部就是 `复制 / 保存`，不再需要手动改 SNBT 文本框：

![方块 NBT 页面](artifacts/ui-block-nbt.png)

- **保存方式**：页面内再选 在线（`data merge block`）/ 离线（写 `.mca`）；
- **作用范围**：单个坐标 / 同组全部（框选时是框内全部坐标）；
- **复制**：整棵树的 SNBT 一键复制（树里也支持 `Ctrl+C / Ctrl+V` 复制粘贴子树）；
- `id / x / y / z` 锁定，不会被写坏；删除 `Items` 等危险字段有二次确认。


## 4.6 内容包：按模组 shards + brotli 懒加载

`web-modpacks` 的导出管线（`tools/split-pack.ts`，挂在 `npm run build:pack` 末尾）会把
`data/packs/<pack>/index/` 再切一层 `shards/`：

| 文件 | 内容 | 线上大小（ftb-skies-2） |
|---|---|---|
| `shards/manifest.json` | 清单：base / 模组列表 / 计数 / 版本 | 66 KB（不压缩） |
| `shards/base.blocks.json.br` | 原版 `minecraft:` 方块 | 43 KB |
| `shards/base.items.json.br` | 原版物品 | 32 KB |
| `shards/blocks-index.json.br` | 方块 id → 模组（21,408 条） | 84 KB |
| `shards/search.json.br` | 全量物品瘦索引（id/中英名/模组，34,668 条） | 368 KB |
| `shards/mods/<mod>.blocks.json.br` | 该模组方块 | chipped 308 KB / rechiseled 193 KB |
| `shards/mods/<mod>.items.json.br` | 该模组完整物品元数据 | chipped 127 KB |

原来的 32 MB `blocks.json` + 10 MB `items.json` 拆分后合计 **2.15 MB brotli**：

- 打开地图/3D 只加载 base + id→模组索引（约 130 KB），再按当前 region 实际出现的方块
  去拉对应模组 shard——`chipped` / `rechiseled` 只有真用到才下载；
- 物品搜索用瘦索引，不再拉 10 MB 的 `items.json`；
- 服务端 `/pack/` 直接以 `content-encoding: br` 下发 `.br`，浏览器 `fetch().json()` 透明解压；
  没有 `shards/` 的旧内容包会自动回退到单体 `items.json` / `blocks.json`。

验收：`node scripts/pack-shards-check.mjs`（静态层 + 浏览器网络断言，见 §9）。

## 4.7 队伍区块（FTB Chunks）快速跳转

顶栏 **队伍区块** 按钮把存档里的团队领地读成一张跳转表（只读，不改存档）：

```
<world>/ftbchunks/<team-uuid>.snbt          # chunks: { "minecraft:overworld": [ {x,z,time,force_loaded?} ] }
<world>/ftbteams/{player,party}/<uuid>.snbt # 队伍显示名 / 颜色 / 类型
```

- 按「队伍 → 维度」分组列出每块领地（区块坐标）；点一块直接跳到该区块：
  - **地图**：切到对应 `r.X.Z.mca` 并居中，缩放自动给到 4 像素/方块；
  - **3D**：选中该区块，Y 用出生点高度（进 3D 后可再调）。
- 支持筛选队伍名、只看强制加载（`force_loaded`）的区块；强制加载会以紫色标记。
- 解析兼容 FTB Library 的 SNBT 写法（条目之间只有换行、没有逗号）。
- MCSM 远程模式走 bridge 的 `files/list` + `files/download` 读这些小文件，不依赖 region 缓存；
  没有装 FTB Chunks / 没人认领过区块时，对话框会直接说明原因。

## 4.8 全服掉落物统计

顶栏 **全服掉落物** 扫所有维度的 `entities/r.X.Z.mca`，把 `minecraft:item` 汇总成一张表（只读）：

- **按已加载区块读**：实体文件本身就是「有实体被保存过的区块」的集合，一个 region 一个 `.mca`；
  空文件只有 8KB 头（位置表 + 时间戳表），按大小直接跳过——实测 3335 个文件里 2517 个是空的，
  跳过之后只读 850 个 / 39MB，全服扫一遍约 2 秒。
- **只看常加载区块**：勾选后用 FTB Chunks 的 `force_loaded` 标记过滤。这些区块一直在跑，
  掉落物不会因区块卸载而冻结，是真正会堆积、会卡服的那批（样本里 430 块领地里 137 块常加载，
  对应 55 堆 / 1048 个掉落物）。
- 三个视图：**按物品**（图标 + 堆数/个数，可筛选 id）、**按维度**（堆/个数/区块/文件/大小）、
  **按区块文件**（每行可「地图」跳转或「清理」，清理走 MCSM 的 `kill @e[type=item]` 限定 512³ 范围）。
- 后台任务 + 进度条（列文件 → 解析），关掉对话框会自动取消，不会在后台继续读盘。
- 1.16 及更早没有 `entities/` 的存档会自动回退到 `region/` 的 `Level.Entities`。

## 5. 部署（完全静态 + 可选 MCSM bridge）

本地存档的读写全部在浏览器里完成，**不需要任何 Node 端业务服务**。云上只需要「静态文件」+
（可选）一个只代理 MCSM 的 bridge。

| 形态 | 启动 | 说明 |
|---|---|---|
| 纯静态 | nginx / CDN 托管 `web/dist` + `data/packs/<pack>/index` | 存档、地图、3D、图标全部在浏览器；服务器不解析任何存档/物品 |
| MCSM bridge | `SAVE_EDITOR_BRIDGE=1 SAVE_EDITOR_NO_PACK=1 PORT=8080 node --import tsx server/index.ts` | 只保留 `/api/mcsm/*`；`/api/world*`、`/api/source*`、`/api/fs*`、`/api/catalog*` 全部 403/404 |

`SAVE_EDITOR_NO_PACK=1`（bridge 模式下默认开启）会让服务端**完全不读 items.json / icons.json**，
实测 RSS 从 ~433 MB 降到 **~99 MB**；物品图标改由静态 `/pack/icons.json` + `/pack/icons-<n>.png` 提供。

nginx 示例：

```nginx
server {
  listen 443 ssl http2;
  server_name save.example.com;

  root /var/www/save-editor/dist;
  location / { try_files $uri /index.html; }
  location = /index.html { add_header Cache-Control "no-cache"; }
  location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; }

  # 内容包（items/blocks/atlas/icons）静态下发，开 gzip/brotli
  location /pack/ {
    alias /var/www/save-editor/packs/ftb-skies-2/index/;
    gzip on;
    gzip_types application/json;
    add_header Cache-Control "public, max-age=86400";
  }
  # shards 是预压缩的 brotli 文件：必须补 content-encoding，浏览器才会透明解压
  location ~ ^/pack/shards/(.*\.br)$ {
    alias /var/www/save-editor/packs/ftb-skies-2/index/shards/$1;
    add_header Content-Encoding br;
    add_header Cache-Control "public, max-age=86400";
    types { application/json json; }
  }
  location = /pack/shards/manifest.json {
    alias /var/www/save-editor/packs/ftb-skies-2/index/shards/manifest.json;
    add_header Cache-Control "no-cache";
  }

  # 可选：MCSM 控制面
  location /api/mcsm/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    client_max_body_size 8m;      # 2MB 分片，留余量
    proxy_read_timeout 300s;      # 大 region 下载
  }
}
```

**安全要求**：必须 HTTPS（File System Access 的 secure context）；bridge 只监听 127.0.0.1；
不要部署旧版的 `/api/fs/*`、`/api/source/*`。

**会话恢复**：浏览器用 IndexedDB 记住上次打开的目录句柄、维度/region/区块、地图缩放平移、
Y 滑条/断面状态、3D 相机位置；刷新后顶部会出现「恢复上次」，点一下就回到原位置。

## 6. 写入安全模型

1. UI 上的每次修改只进入 **内存会话**（服务端 `EditSession`），磁盘一动不动。
2. `dry-run` 列出：将修改的 chunk、容器物品增删明细、压缩前后大小、是否需要追加扇区。
3. 写回本地时必须：
   - 同目录生成 `.bak`（**只在不存在时创建**，不覆盖第一份备份）；
   - 临时文件 + `rename` 原子替换；
   - 写后**回读校验**每个被改容器的 `Items` 与预期逐字节一致；
   - 请求带 `X-Confirm-Write: 1`（UI 在二次确认后自动加）。
4. zip 来源只读，只能「导出修改过的 region zip」或「导出整个世界 zip」。
5. MCSM 上传前先 `files/copy` 在实例内留 `.bak`。

⚠️ **先停服 / `save-all flush` 再写回**。服务端运行中覆写 region 会被下一次自动保存覆盖，甚至造成区块损坏。

## 7. HTTP API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/health` | 健康检查 + 内容包信息 |
| GET | `/api/config` | 白名单、数据目录、内容包 |
| POST | `/api/config/roots` | 运行时添加白名单目录 |
| GET | `/api/fs/roots` / `/api/fs/list?path=` | 目录选择器：常用位置 / 列目录（含可写检测） |
| POST | `/api/source/open` | `{path}` → 打开世界 |
| GET | `/api/world/:id` | 世界元数据 + 维度 + 脏状态 |
| GET | `/api/world/:id/dim/:dim/regions` | region 列表 |
| GET | `/api/world/:id/dim/:dim/region/:name` | 区块占用图 + 容器计数 |
| POST | `/api/world/:id/scan` | 扫描（单 region 同步 / 整维度后台任务） |
| GET | `/api/jobs/:jobId` | 扫描进度 |
| GET | `/api/world/:id/containers` | 容器列表（`dim`/`region`/`q`/`type`） |
| GET | `/api/world/:id/team-chunks` | FTB Chunks 队伍领地（只读，快速跳转用） |
| POST | `/api/world/:id/drops-scan` | 全服掉落物扫描（后台任务，`{dims?,forceLoadedOnly?}`） |
| GET | `/api/drops-jobs/:jobId` | 掉落物任务进度 / 结果 |
| POST | `/api/drops-jobs/:jobId/cancel` | 取消掉落物扫描 |
| GET | `/api/world/:id/container/:key` | 容器详情（items + NBT 树 + SNBT） |
| PATCH | `/api/world/:id/container/:key` | `{items}` / `{tree}` / `{snbt}`，带 `rev` 乐观锁 |
| PATCH | `/api/world/:id/blocks` | `{dim,cx,cz,edits:[{x,y,z,id}]}` 放置/破坏方块（一次点击一条撤销） |
| POST | `/api/world/:id/undo` `/redo` | 编辑历史 |
| GET | `/api/world/:id/dry-run` | 差异报告 |
| POST | `/api/world/:id/export/region/:dim/:name` | 导出 `.mca` |
| POST | `/api/world/:id/export/zip` | 导出修改过的 region zip |
| POST | `/api/world/:id/export/local` | 写回本地（需确认头） |
| POST | `/api/world/:id/export/world-zip` | 导出整个世界 zip（流式，zip64） |
| POST | `/api/nbt/snbt` | SNBT → JTag（粘贴子树用） |
| GET | `/api/catalog/search` / `/lookup` | 物品名搜索 |
| GET | `/api/catalog/atlas.json` / `/atlas/:n.png` | 物品图标图集 |
| GET | `/api/world/:id/tile-manifest?dim=` | 地图底图：只列 `.mca` 文件名 + 大小（不下载内容） |
| GET | `/api/mcsm/:cid/online` | 实例在线玩家（写 playerdata 前的安全闸） |
| GET | `/api/world/:id/players` | 玩家列表（`playerdata/` 摘要 + 名字） |
| GET | `/api/world/:id/player/:uuid` | 单个玩家：背包 / 末影箱 / 饰品槽 / 属性 / SNBT |
| PATCH | `/api/world/:id/player/:uuid` | 写回玩家（背包 / 末影箱 / 饰品 / 白名单标量） |
| GET | `/api/world/:id/entity-manifest?dim=` | `entities/` 清单：只列文件名 + 大小 |
| GET | `/api/world/:id/entities?dim=&region=&limit=` | 解析单个实体 region：按 id 汇总 + 样本坐标 |
| POST | `/api/world/:id/invalidate` | 丢掉某 region 的解析缓存（「重下」用，不动文件） |
| GET | `/api/world/:id/tile?dim=&name=r.X.Z.mca` | 地图/3D 共用瓦片：一个 region 的列数据 + 占用位图 |
| GET | `/api/world/:id/columns?dim=&rx=&rz=&step=` | 兼容旧接口：整 region 的列 → 连续 Y 区间（run） |
| GET | `/api/world/:id/columns-grid?dim=&rx=&rz=&radius=&step=` | 拼接多个 region 的连续地图（radius 1/2 = 3×3/5×5） |
| GET | `/api/world/:id/render?dim=&cx=&cz=&radius=` | 3D：区块方块数据（调色板 + 位打包下标） |
| POST | `/api/render/assets` | 3D：只下发用到的方块定义与材质矩形 |
| GET | `/api/render/atlas.png` | 3D：方块材质图集（4096²） |
| POST | `/api/mcsm/connect` | 校验并登记连接（apikey 不回显） |
| GET | `/api/mcsm/:cid/list` | 列实例目录 |
| POST | `/api/mcsm/:cid/find-world` | 自动找 `/world` |
| POST | `/api/mcsm/:cid/pull` | 下载 level.dat + region/entities 到本地缓存并打开 |
| POST | `/api/mcsm/:cid/backup` / `upload` / `delete` | 实例内备份 / 分片上传（可改远端文件名）/ 删除 |

## 8. MCSM 接入

连接只需要两个输入：**面板地址（`:23333`）+ apikey**。

- 连接成功后服务端调用面板 `remote_services`，一次拿到 daemon 与实例列表；
- 实例按**昵称**选择（UUID 只在内部使用），daemon 地址自动推导（`localhost` 会替换成面板主机）；
- `find-world` 在文件列表接口不可用时，会用「下载票据 + HEAD」探测 `/world` 等常见路径。

**按需打开（推荐）**：连接并选中实例后点「按需打开」：

- 只拉 `level.dat` + region 清单（2392 个 region / 166ms），**不下载整包**；
- 地图/容器/3D 用到哪个 region 才通过 `/api/mcsm/:cid/file` 拉哪个，中位 **0.7 MB**；
- 浏览器 OPFS 缓存，重复查看不再下载；
- 远程模式是只读的（写回请用 MCSM 上传），地图停在 region 文件名总览，点哪个才下哪个。

修了 MCSM 文件接口的两个坑：`files/list` 必须带 `file_name=`（空值也要），且 `type 0 = 目录 / 1 = 文件`。

面板地址填 `http://host:23333`（不是 daemon 的 24444）。三个凭据都是 32 位十六进制：

- `daemonId`（节点 id）、`uuid`（实例 id）、`apikey`（面板 api key）。

票据里的 `addr` 常常是 `localhost:24444`，**跨机必须填 daemon 地址**（对话框里可填）。自签证书要显式勾 `insecure`。apikey 只发给本机服务端，落盘权限 `0600`，API 只回掩码。

流程：连接 → 自动发现 `/world` → 下载到 `data/cache/mcsm-<id>/world` → 本地编辑 → dry-run → 「备份并上传到 MCSM」。

**文件列表不可用的面板**：实测 MCSM 面板 `10.12.4` + daemon `4.12.2` 的组合下 `files/list` 恒返回空数组。
编辑器会自动降级：用「下载票据 + HEAD」探测 region 是否存在；对话框里也会出现「要拉取的 region 文件」输入框，
填 `r.-1.0.mca` 这类名字即可，不会去拉整个存档。

真机实测（2026-11-15，`192.168.1.40:23333`，实例 `CubeWarper`）：

```
✓ 连接面板 / HEAD 探测 region
✓ 下载 level.dat + r.-1.0.mca（3.46 MiB）
✓ 扫描 763 chunk / 243 容器
✓ 改木桶物品 1 → 2；dry-run；写回缓存 + 回读校验
✓ 分片上传到 /world/region/zz-save-editor-verify.mca（不覆盖存档）
✓ 实例内 files/copy 备份；再下载逐字节一致
✓ 校对 /world/region/r.-1.0.mca 仍是原始 sha1；清理验证文件
```

## 8.5 线上部署

`https://mc.huyil.cn` 已按本文档部署（1Panel/OpenResty + 本机 Node bridge）：
静态 dist + `pack/`（shards）+ `/api/` 反代，systemd 服务 `mc-save-editor`。
更新/回滚步骤见 [docs/DEPLOY-mc.huyil.cn.md](docs/DEPLOY-mc.huyil.cn.md)。

## 9. 测试与验收

```bash
cd save-editor
npm test                 # 67 项单元/集成测试（NBT、region、容器、会话、MCSM mock、JSON、区块解码、柱状分层、方块写入）
node scripts/verify.mjs  # 起独立服务端，跑完整 API 链路 + 截图
node scripts/ui-check.mjs# Playwright 真实点击：开档→扫区→选容器→NBT 树→改数量→撤销
node scripts/local-mode-check.mjs   # 浏览器 VFS：多 region 总览 → 点击加载 → 编辑写回
node scripts/pack-shards-check.mjs  # 内容包 shards：brotli 直发 + 按需下载 chipped
node scripts/sources-check.mjs      # 来源下拉 + MCSM mock：占位不下载、点一个只下这一个
node scripts/selection-check.mjs    # 3D 选择 / 相机 / 当前选择 / 方块 NBT（支持 --url 跑线上）
```

样本默认为 `/mnt/d/Code/log-analysis/save/world`（1.20.1 / 32 维度 / 2392 个 region），可用
`SAVE_EDITOR_SAMPLE` 覆盖。

已验证（本机实测）：

- 763 个真实 chunk 的 NBT 解析 → 序列化 → **字节完全一致**；
- region 改写后未触碰的 762 个 chunk 字节不变，location/timestamp 正确；
- 写回后回读校验通过，`.bak` 内容为原始数据；
- Playwright 端到端：打开样本、扫描 `r.-1.0.mca`（243 容器）、编辑木桶物品、撤销回到干净状态，浏览器控制台无错误。

## 10. 已知限制（v0.1）

- **外部 `.mcc` 区块**（>1MB）只读；写入会明确报错，不会写出坏档。
- **LZ4 压缩**（1.20.5+ 的部分存档）暂不支持。
- **双箱**在存档里是两个 27 格方块实体，UI 按两个容器显示（不合并），避免写错另一半。
- 3D 编辑只支持单个方块（没有刷子/批量填充），破坏后的掉落物不会生成；撤销历史只在内存里，保存后清空。
- 3D 预览只渲染**方块**（不含实体/方块实体，箱子显示为木板），不做光影/AO，忽略楼梯/原木的朝向属性；
  地图/断面同样不含实体，断面里的模组占位方块用哈希色显示。
- 1.12 及更早的数值方块 id 没有名称表，显示为缺材质；不做多人并发与权限体系。
- 超大 region 的整维度扫描是顺序 IO，几千个 region 需要几分钟（可中途取消）。
- `level.dat` 只读展示（不做任意字段编辑）。

## 11. 目录结构

```
save-editor/
├── server/
│   ├── index.ts            HTTP API + 静态文件
│   ├── config.ts           白名单 / 环境变量
│   ├── world.ts            世界发现、维度/region 索引、region 缓存
│   ├── storage.ts          目录 / zip 来源抽象
│   ├── session.ts          编辑会话、撤销重做、dry-run、写回
│   ├── catalog.ts          物品目录 / 图标图集
│   ├── nbt/                tags / reader / writer / snbt / mutf8 / json
│   ├── anvil/              region 读写、zip 读写（含 zip64）
│   ├── containers/         类型表、物品归一化、扫描、索引缓存
│   └── mcsm/               客户端 + mock 面板
├── web/                    React 前端（区块图、容器网格、NBT 树）
├── tests/                  node:test 测试
├── scripts/                probe / verify / ui-check / dev
├── artifacts/              验收截图
└── data/                   缓存与临时文件（gitignore）
```

## 12. 致谢 / 参考

- 存档事实与 MCSM 协议：`log-analysis/存档读取与掉落物统计手册.md`、`mca_read.py`、`mcsm_file.py`。
- NBT 编辑器交互参考：FTB Library `NBTEditorScreen`、NBT Studio、NBTExplorer（详见 docs/NBT-EDITOR.md）。
- 物品索引与图标：根目录 `data/packs/ftb-skies-2/index/`。
