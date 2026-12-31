# 素材导出说明（仓库不包含游戏素材）

本仓库的公开源码**只包含程序源码、协议、脚本与文档，不包含任何从 Minecraft / 模组提取的游戏素材**。克隆后 `data/` 下的目录是空占位：

```text
data/
├── README.md        # 本说明
├── packs/           # 空：提取后的客户端资源包（贴图图集、图标、语言、模型、GUI…）放这里
├── sounds/          # 空：提取后的音效包（ogg + manifest.json）放这里
├── music/           # 空：原版 BGM（ogg + manifest.json）放这里
├── cache/           # 空：提取时使用的 vanilla client.jar / 模组 jar 缓存
└── saves/           # 空：本地存档/运行缓存
```

> 唯一随仓库保留的图片是 `apps/web/public/entry-bg.png`（网页入口背景图，项目自带的 UI 素材，不是游戏提取物）。如不需要可删除并在样式里改用纯色/渐变背景。
>
> 仓库同样**不包含** `.env`、`node_modules/`、构建产物、`ftb-skies/`、整合包压缩包、桥接 `build/` 等。

## 1. 需要准备什么

1. **Minecraft 1.21.1 启动器资源库**（官方启动器或第三方启动器下载后的 `.minecraft/assets`）：
   - `assets/indexes/17.json`（1.21.1 资源索引）
   - `assets/objects/<hash前2位>/<hash>`（原版贴图、语言、音效、BGM 等对象文件）
2. **一个 NeoForge 1.21.1 实例目录**（例如由启动器安装的整合包实例）：
   - 实例根目录下的客户端/服务端 jar（提取器会扫描根目录任意 `*.jar`）
   - `mods/` 下的模组 jar
   - 可选：`kubejs/assets/**`（GUI/任务书覆盖素材）、`config/ftbquests/quests/**`（FTB 任务书图标引用）
3. Node.js 24 与仓库依赖：`npm install`。

## 2. 用哪些模组导出素材

提取脚本是**通用扫描器**：`mods/` 里装了哪些模组，就提取哪些模组的图标、语言、GUI、模型与音效；缺某个模组只会导致该模组对应的图标/音效/GUI 不显示，不影响基础功能。要**完整还原当前线上效果**，需要与测试实例相同（或相近）的模组集合；当前测试实例是一个含 **334 个模组 jar** 的 1.21.1 NeoForge 整合包，产物包含约 66,000 个物品图标（187 个命名空间）、155 个 GUI 命名空间、66 个模组的音效。

### 2.1 核心/关键模组（网页端有专门渲染或交互适配）

| 功能 | 模组与测试版本（jar 名去掉 `.jar`） |
|---|---|
| 基础运行时 | Minecraft 1.21.1 客户端 + NeoForge 21.1.172 + 本桥接 Mod `webmodpacks-bridge`（源码在 `mods/bridge`，无需素材） |
| Create 动力/机械/工作动画/过滤 GUI/JEI 配方 | `create-1.21.1-6.0.10`、`createaddition-1.7.2`、`create-enchantment-industry-2.4.2`、`CreateDragonsPlus-1.11.9`（及其依赖库 Ponder/Flywheel/Registrate 等，随实例安装） |
| AE2 线缆/终端/铭刻器/ME 网络 | `appliedenergistics2-19.2.17`、`ExtendedAE-1.21-2.2.30-neoforge`、`AdvancedAE-1.6.10-1.21.1`、`AE2-Things-1.4.2-beta`、`ae2wtlib-19.5.1`、`ae2ct-1.21.1-1.1.1`、`ae2importexportcard-1.21.1-1.6.0`、`ae2jeiintegration-1.2.1`、`Glodium-1.21-2.2-neoforge`、`guideme-21.1.22` |
| Mekanism 机器 GUI/图标/音效 | `Mekanism-1.21.1-10.7.19.85`、`MekanismGenerators-1.21.1-10.7.19.85`、`MekanismTools-1.21.1-10.7.19.85` |
| FluxNetworks 网络 GUI/图标 | `FluxNetworks-1.21.1-8.0.0` |
| FTB 任务书/连锁采集/队伍/区块 | `ftb-quests-neoforge-2101.1.30`、`ftb-library-neoforge-2101.1.35`、`ftb-teams-neoforge-2101.1.10`、`ftb-chunks-neoforge-2101.1.22`、`ftb-ultimine-neoforge-2101.1.15`、`ftb-essentials-neoforge-2101.1.10`、`ftb-filter-system-neoforge-21.1.4` |
| JEI 物品/配方列表 | `jei-1.21.1-neoforge-19.64.0.455`、`jeimultiblocks-1.21.1-1.0.6`、`jeistuff-1.21.1-1.4.0`、`ftb-jei-extras-21.1.7` |
| KubeJS（运行时配方/资产覆盖/任务书主题） | `kubejs-neoforge-2101.7.2-build.374`、`kubejstweaks-1.0.6` |
| GeckoLib 实体/方块动画模型 | `geckolib-neoforge-1.21.1-4.9.6` |
| 通用依赖库 | `architectury-13.0.12-neoforge`、`cloth-config-15.0.140-neoforge`、`curios-neoforge-9.6.1-1.21.1`、`ferritecore-7.0.3-neoforge`、`modernfix-neoforge-5.28.0-mc1.21.1`、`Jade-1.21.1-NeoForge-15.10.6`、`JadeAddons-1.21.1-NeoForge-6.1.2`、`appleskin-neoforge-mc1.21-3.0.9` |

### 2.2 其它内容模组（按需安装）

当前测试实例还包含大量内容模组，用于提供各自的图标、音效与 GUI；例如（不限于）：

- 音效包覆盖的模组：`actuallyadditions`（jar：`actuallyadditions-1.3.26+mc1.21.1`）、`apotheosis`、`ars_nouveau`、`bibliocraft`、`buildinggadgets2`、`chisel`、`cookingforblockheads`、`draconicevolution`、`enderio`、`exdeorum`、`extended_industrialization`、`farmersdelight`、`fluxnetworks`、`forbidden_arcanus`、`immersiveengineering`、`industrialforegoing`、`integrateddynamics`、`justdirethings`、`mekanism`、`mob_grinding_utils`、`occultism`、`oritech`、`pneumaticcraft`、`railcraft`、`reliquary`、`securitycraft`、`silentgear`、`stevescarts`、`supplementaries`、`xycraft_machines` 等 66 个命名空间（完整列表见导出后的 `data/sounds/<mcVersion>/manifest.json` 的 `mods` 字段）。
- 图标/模型/GUI 提取还覆盖实例中全部 `mods/*.jar` 与 `kubejs/assets`；例如 `allthemodium`、`allthetweaks`、`exdeorum`、`oritech`、`neovitae`、`xycraft`、`immersiveengineering`、`supplementaries`、`apotheosis`、`sophisticatedstorage` 等。

> 简单做法：直接复制一份测试用的 NeoForge 1.21.1 整合包实例（含 `mods/`、`kubejs/`、`config/ftbquests/` 与根目录 jar），把它的路径作为 `--source`。整合包里的模组/资源版权归各自作者所有，本仓库不分发这些 jar 与提取产物。

## 3. 导出命令

```bash
npm install

# 1) 指向你的 NeoForge 1.21.1 实例目录与启动器 assets 目录
export MC_INSTANCE_DIR="/path/to/NeoForge-1.21.1-instance"   # 根目录含客户端/服务端 jar，下面有 mods/
export MC_ASSETS_DIR="/path/to/.minecraft/assets"             # 含 indexes/17.json 与 objects/
export MC_MODS_DIR="$MC_INSTANCE_DIR/mods"                    # 可选，默认取 MC_INSTANCE_DIR/mods

# 2) 提取客户端资源（默认 packId=webmodpacks，输出 data/packs/webmodpacks/index）
npm run extract:assets   -- --source "$MC_INSTANCE_DIR" --pack webmodpacks   # 图集/图标/语言/方块模型等
npm run extract:entities -- --source "$MC_INSTANCE_DIR" --pack webmodpacks   # 原版+模组实体贴图、GeckoLib 模型
npm run extract:gecko    -- --source "$MC_INSTANCE_DIR" --pack webmodpacks   # GeckoLib 方块模型
npm run extract:obj      -- --source "$MC_INSTANCE_DIR" --pack webmodpacks   # Create 等 OBJ 动态模型
npm run extract:gui      -- --source "$MC_INSTANCE_DIR" --pack webmodpacks   # 模组 GUI 贴图
npm run extract:quests   -- --source "$MC_INSTANCE_DIR" --pack webmodpacks   # FTB 任务书贴图/主题

# 3) 提取音效（从 vanilla 资源对象 + 实例 mods/*.jar）
npm run extract:sounds
node scripts/patch-vanilla-sounds.mjs     # 修补 attack.strong / glass.break 等缺失事件（可重复执行）

# 4) 准备原版 BGM（从启动器 assets 对象库复制 60 首曲目并生成清单）
node scripts/prepare-music.mjs            # 可用 MC_ASSETS_DIR 指定 assets 目录
```

旧环境变量别名（`ATM10SKY_DIR`、`ATM10SKY_MODS_DIR`、`ATM10SKY_ICON_DIR`、`ATM10SKY_ICONFLUX_DIR`）仍兼容，但推荐使用上面的通用变量。`extract:assets` 还会读取实例目录下的 `<source>/icon-exports-x64/` 与 `<source>/IconFlux/`（可选图标导出目录；不存在时只跳过图标打包，不影响其它素材与基本运行）。

## 4. 导出产物放哪里

| 本地路径（生成后，均不入库） | 线上静态包位置（https://mc.huyil.cn/pack/1.21.1/） |
|---|---|
| `data/packs/webmodpacks/index/` | `/pack/1.21.1/`（`manifest.json`、`atlas-v2.*`、`icons-*`、`block-models.json`、`lang-v2.json`、`entities/`、`gecko/`、`obj/`、`gui/`、`quests/` 等） |
| `data/sounds/1.21.1/` | `/pack/1.21.1/sounds/`（`manifest.json` + `minecraft/`、`create/` 等模组目录） |
| `data/music/` | `/pack/1.21.1/music/`（`manifest.json` + `game/`、`menu/` 等目录） |
| `data/cache/` | 仅本地缓存，无需上传 |

- 本地开发（Gateway mock / 直接打开）会从 `data/packs/<packId>/index`、`data/sounds/<mcVersion>` 读取；线上纯静态部署从 `/pack/<mcVersion>/` 读取（当前 `mcVersion=1.21.1`）。
- 音效与 BGM 的静态 URL 规则见 `apps/web/src/lib/audio-assets.ts` 与 `AGENTS.md` §5/§6。

## 5. 备注

- `docs/gui-layouts.md` 记录了 Mekanism / AE2 / FluxNetworks 的 GUI 坐标规范（从对应版本模组源码/类文件核对）。
- 如果只需要跑通基础玩法：至少准备 vanilla 1.21.1 + NeoForge + Create（含 Create Addition 等）即可显示大部分方块/物品与动力机械；AE2、Mekanism、FluxNetworks、FTB Quests、JEI 等按需添加。
- 重新运行 `extract:sounds` 会覆盖修补过的音效 manifest，务必随后再执行 `node scripts/patch-vanilla-sounds.mjs`。
