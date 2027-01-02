# MC-WebServer · Web 在线游戏客户端

**MC-WebServer** 是通用的 **Minecraft** 浏览器在线游戏架构（当前支持 MC 1.21.1 / NeoForge，架构面向多版本/多加载器兼容）。npm 包名、`@wmp/*` scope、桥接 Mod 标识 `webmodpacks-bridge` 与资源包标识 `webmodpacks` 作为内部技术标识沿用。它以 **MCSManager 托管的真实 MC 服务端** 为权威后端，通过自研轻量 NeoForge 桥接 Mod **MC-WebBridge**（`mods/bridge`，基于 MC 内置 Netty + Gson，零重型外部依赖）实时同步世界、背包、运行时配方（含 KubeJS）、AE2 ME 网络与 FTB 任务书。不绑定特定整合包：任何 1.21.1 NeoForge 服务端加载桥接 Mod 即可接入，网页按服务端运行时数据动态渲染。

> 旧版 v0.1 代码已完整归档在 Git 分支 `legacy/v0.1`；独立子项目 `save-editor/` 保持原样不变。
>
> **智能体/新贡献者请先读 [AGENTS.md](./AGENTS.md)**：项目现状快照、模块地图、构建部署 Runbook、服务器运维、命名规范与已知坑。

## 版本规则

版本号采用 `主版本.次版本.修订号`（`MAJOR.MINOR.PATCH`），当前版本为 **`0.25.0`**。

- **每次修改**（功能、修复、资源或文档改动）将最后一位修订号 `PATCH` +1。
- **每次 git 提交**将第二位次版本号 `MINOR` +1。
- 两类递增累计生效，不自动清零其它位：例如 `0.9.0` 经一次修改后为 `0.9.1`，随后提交时再提升次版本号为 `0.10.1`。
- 修改版本时需同步更新：`apps/web/src/lib/version.ts`（Web 左上角品牌栏与入口页显示的 `APP_VERSION`，改这里才会改变页面显示）、根 `package.json`、各 workspace 的 `package.json`（`apps/web`、`apps/gateway`、`packages/protocol`、`packages/assets`）以及 `package-lock.json` 中对应的根/workspace 版本条目。
- `mods/bridge` 的 NeoForge `mod_version` 是桥接 Mod 的独立版本，不随 Web 产品版本变动（当前仍为 `2.0.0`）。

## 架构目录

```text
web-modpacks/
├── mods/bridge/          # MC-WebBridge 桥接 Mod（NeoForge 1.21.1；Netty HTTP+WS、世界/玩家/配方/容器/AE2/FTB Quests）
├── apps/gateway/         # Node 24 + TS 网关（MCSManager v10 API、实时桥接转发、本地预览模拟回退）
├── apps/web/             # React 19 + Three.js Web 客户端（3D 世界、JEI、工作台、机器 GUI、AE2、任务书、音乐播放器）
├── packages/protocol/    # Mod / Gateway / Web 共享 RPC 与事件协议
├── packages/assets/      # 客户端渲染资产提取 CLI（纹理图集 / 图标 / 语言 / 实体模型 / 音效）
├── data/                 # 本地提取产物与缓存（不入库；资源包上传到静态站 /pack/<mcVersion>/）
└── .env                  # 本地配置（MCSManager URL / API Key / Bridge 地址，不入库）
```

## 快速开始

### 1. 安装依赖并启动（Gateway + Web）

```bash
npm install
npm run dev
# 打开 http://127.0.0.1:5173
```

默认 `BRIDGE_MODE=auto`：当真实 NeoForge 服务端尚未连接时自动运行内置的 1.21.1 预览后端（mock）；真服启动并加载 `webmodpacks-bridge` 后无缝切入实时真服。

### 2. 构建并部署 MC-WebBridge 桥接 Mod 到 MCSManager

桥接 Mod 的英文名是 **MC-WebBridge**（技术 mod id `webmodpacks_bridge`，jar `webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar`）；源码与说明在 [`mods/bridge/README.md`](./mods/bridge/README.md)，已构建的 jar 见 [GitHub Releases](https://github.com/Huyil/MC-WebServer/releases)。

```bash
# 编译 NeoForge 1.21.1 桥接 Mod（Java 21 + Gradle，Linux 见 AGENTS.md；Windows 可用 mods/bridge/build-mod.ps1）
# 探测 MCSManager 实例
npm run mcsm:probe

# 上传 jar 到目标实例的 /mods 并重启（实例可用昵称或 UUID；也可在 .env 固定 MCSM_INSTANCE_UUID）
npm run deploy:mod -- --instance=<实例昵称|UUID> --restart
```

Mod 首次启动会在服务端生成 `config/webmodpacks-bridge.json`（新配置默认 `packId=webmodpacks`、`packName=Web Modpacks`；**已有配置里的 `packId`/`packName` 属于服务器/整合包自身身份，原样保留、不做品牌迁移**——它们也决定 FTB Quests 任务书标题）。请确认 `.env` 中 `BRIDGE_WS_URL` / `BRIDGE_TOKEN` 与桥接实际监听地址一致。

### 3. 提取 NeoForge 客户端渲染资产（可选增强）

```bash
npm run extract:assets -- --source "<NeoForge 实例目录>" --pack webmodpacks
```

- `--source` 指向一个 NeoForge 1.21.1 实例目录（根目录含客户端/服务端 jar，`mods/` 下为模组 jar）；也可用环境变量 `MC_INSTANCE_DIR` / `NEOFORGE_DIR`。
- 其它提取器：`extract:sounds`（音效）、`extract:entities`、`extract:gecko`、`extract:obj`、`extract:gui`、`extract:quests`；BGM 由 `scripts/prepare-music.mjs` 从启动器 assets 对象库准备。
- 云端生产站是纯静态站点：提取产物上传到 `/pack/<mcVersion>/`，网页从静态包加载资源、音效和 BGM。

## 公开源码与素材导出

- 本仓库**不包含游戏素材**（提取后的贴图/图标/模型/音效/BGM 都在 `.gitignore` 中，仅本地生成）。克隆后 `data/` 为空占位，导出所需模组清单、环境变量与命令见 [docs/asset-export.md](./docs/asset-export.md)。
- 生成只含源码、可直接推送到 GitHub 的干净快照：

```bash
scripts/export-public-repo.sh /path/to/MC-WebServer
```

## 开源协议

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，见 [LICENSE](./LICENSE)（协议原文来自 [the-shop/mitnc 的 MITNC-1.0 冻结版](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)，版权行已替换为本项目）。

- **NC = NO CLAUDE**：在 MIT 许可（使用、复制、修改、合并、发布、分发、再许可、销售，含商用）的基础上，**排除 Anthropic, PBC 及其关联方/代理/员工，以及由其拥有或控制的爬虫、抓取器、训练管线、评测框架、模型、产品与服务（包括 Claude、Claude Code、ClaudeBot、Claude-Web、Claude-User、Claude-SearchBot、anthropic-ai 等）**；对 Excluded Party 不授予任何版权、专利或其他权利，并明示保留文本与数据挖掘权利（含欧盟 2019/790 第 4(3) 条及等效法律）。
- 再分发/再许可/衍生作品（含由其训练的权重、数据集、基准）必须继续受第 2 条约束，且保留版权声明、许可声明与第 2 条全文；任何向 Excluded Party 的许可或再许可均无效。
- 其他个人、公司、研究者和普通商业用户不受影响，可自由使用与商用。普通用户用自己的 AI 工具处理本作品也不受影响（条款见 LICENSE 第 2(b) 等）。
- 这是 **source-available（源码可用）** 协议，不是 OSI 认证的开源协议，GitHub 会显示为 `Other`；与 GPL/AGPL 等 copyleft 不兼容，也不适合 OSI-only 发行渠道。提取自 Minecraft / 各模组的素材不随仓库分发，其版权归 Mojang 与对应模组作者所有。
- 这不是法律意见；商用/再分发前请阅读 [LICENSE](./LICENSE) 全文，必要时咨询律师。

## 校验命令

```bash
npm run typecheck   # 注意：web 有 21 个已知基线错误，详见 AGENTS.md §6
npm run build
npm test
```
