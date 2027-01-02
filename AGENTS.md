# AGENTS.md — 项目现状与智能体上手指南

> 面向接手本仓库的智能体/贡献者。先读这一页，再动手。
> 最后更新：2026-12-31（品牌通用化之后）。带“快照”字样的部署哈希、jar 大小会随部署漂移，以 `git log -1` 和线上实测为准。

## 1. 这是什么

**MC-WebServer**：通用的 **Minecraft 1.21.1 / NeoForge Web 在线游戏客户端**（项目/仓库名 `MC-WebServer`；npm 包名 `web-modpacks`、`@wmp/*` scope、桥接标识 `webmodpacks-bridge` 与默认资源包标识 `webmodpacks` 沿用为内部技术标识）。
不是模拟器：后端是 MCSManager 托管**真实 MC 服务端**，上面跑自研 NeoForge 桥接 Mod **MC-WebBridge**（`mods/bridge`，技术 mod id `webmodpacks_bridge`，构建产物 `webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar`），把世界方块、方块实体、掉落物/生物、玩家背包、运行时配方（含 KubeJS）、AE2 ME 网络、FTB Quests 等通过 HTTP+WebSocket RPC/事件同步给 React 19 + Three.js 网页客户端。网页里能真正挖矿、放置、合成、连锁、开关机器、操作 AE2/容器。
项目**不绑定任何整合包**：任何 1.21.1 NeoForge 服务端加载桥接 Mod 即可接入；当前线上测试服/资源提取自某个模组整合包，仅作为运行实例与测试数据来源，不构成项目身份。

- 旧版 v0.1 在 Git 分支 `legacy/v0.1`；`save-editor/` 是独立子项目，不要动。
- 主要语言：TypeScript（web/gateway/protocol/assets）+ Java 21（bridge）。包管理 npm workspaces（根 `package.json`）。
- 开源协议：**MIT + NO CLAUDE License（MITNC-1.0，SPDX：`LicenseRef-MITNC-1.0`）**，见根目录 `LICENSE`（原文来自 https://github.com/the-shop/mitnc 的冻结版 `versions/MITNC-1.0/LICENSE`，版权行改为 `Copyright (c) 2026 MC-WebServer contributors`）。要点：**NC = NO CLAUDE**——MIT 式宽松许可（可自由使用/修改/分发/商用），但明确排除 Anthropic, PBC 及其关联方、代理/员工，以及由其拥有或控制的爬虫/训练管线/评测框架/模型/产品/服务（含 Claude、Claude Code、ClaudeBot、Claude-Web、Claude-User、Claude-SearchBot、anthropic-ai 等）；对其不授予任何权利并保留 TDM 权利；再分发须保留版权声明、许可声明与第 2 条并继续适用于衍生作品。这是 **source-available，不是 OSI 开源协议**，GitHub 识别为 `Other`；与 GPL/AGPL 不兼容。元数据：`package.json` 用 npm 自定义协议写法 `"license": "SEE LICENSE IN LICENSE"`，`neoforge.mods.toml` 用 `license="MITNC-1.0"`。修改 `LICENSE` 时保留版权声明、SPDX 标识与完整条款（含 §1/§2）；不要把别人拥有版权的 MIT/Apache/GPL 代码改成此协议；游戏素材（Minecraft/模组）不随仓库分发，版权归各自作者。

### 1.1 命名规范与历史标识（重要）

- **项目/仓库/用户可见名称统一为 `MC-WebServer`**；桥接 Mod 的英文显示名为 **`MC-WebBridge`**（`mods/bridge`，`mod_name=MC-WebBridge`；技术 mod id 仍为 `webmodpacks_bridge`，jar 仍为 `webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar`，避免已部署服务器重复 mod / 改注册标识）。**项目定位是通用、面向多版本兼容的 Web 在线游戏**：版本号/加载器（当前运行时为 MC 1.21.1 / NeoForge）不是项目身份，只出现在运行时配置、握手字段（`mcVersion`/`loaderVersion`）与具体适配说明里。README、AGENTS、包描述、预览 mock 的任务书/服务器名、MCSM 预设显示名、CLI 日志等**不要写死某个整合包名**；新代码不要新增整合包专属字符串。
- **新配置的默认 `packId` / `packName` 为 `webmodpacks` / `Web Modpacks`**（`BridgeConfig.DEFAULT_PACK_ID/DEFAULT_PACK_NAME`、网关 mock、web 离线回退）；但**已存在服务器配置里的 `packId` / `packName` 属于服务器/整合包自身身份，不做任何品牌迁移或覆盖**（仅 null/空值才回退默认）。线上测试服配置里的 `packName` 是 `All the Mods 10: To the Sky`，桥接握手与 **FTB Quests 任务书标题**（`FtbQuestsBridgeAdapter`: `config.packName + " Quests"`）都直接来自服务器配置；项目改名绝不能改任务/模组内容。
- 以下**仅作为兼容/外部环境标识保留**，不属于项目命名：
  - 资源提取器/gateway 仍接受旧环境变量别名 `ATM10SKY_DIR`、`ATM10SKY_MODS_DIR`、`ATM10SKY_ICON_DIR`、`ATM10SKY_ICONFLUX_DIR`；**首选新变量** `MC_INSTANCE_DIR` / `NEOFORGE_DIR`、`MC_MODS_DIR`、`MC_ICON_DIR`、`MC_ICONFLUX_DIR`。
  - 当前线上测试实例的 MCSM 昵称仍叫 `atm10s`，`.env` 的 `MC_INSTANCE_DIR` 指向本机测试整合包目录 `...\versions\ATM10SKY`；这是外部服务器/磁盘目录名，不要为了改名去动线上实例或用户目录。
- 云端静态资源路径一直是通用的 `/pack/<mcVersion>/`（当前 `/pack/1.21.1/`），与 packId 无关。

## 2. 当前状态快照（2026-12-31）

| 项 | 值 |
|---|---|
| 最新提交 | 见 `git log -1`（2026-12-31 品牌通用化 + 音频立体声） |
| 线上网页 | https://mc.huyil.cn/world/ （静态站） |
| 公开源码仓库 | 本地 `/mnt/d/Code/MC-WebServer`（待推送 GitHub，仓库名 `MC-WebServer`）；由 `scripts/export-public-repo.sh` 从已提交 HEAD 生成，不含素材/密钥 |
| 当前线上 bundle | JS `assets/index-BS4oZtYS.js`（1,948,901 B），CSS `assets/index-85tZcDp6.css`（140,407 B）；Web 产品版本 `0.25.0`（`apps/web/src/lib/version.ts`）。已部署：直连 HTTPS/WSS 连接失败时弹出目标服务器证书确认弹窗（可打开目标页由浏览器确认证书后重试/返回入口）；云服务器自定义 CA 签发服务已完全撤回，恢复原静态 TLS bundle；撤回纵向裁剪恢复完整快照；小地图相机标记/锁定、Mekanism 原生标签与统一 tooltip、AE 虚拟背包与拾取优先入 ME、风车/涡轮 3D 渲染与 tracked 动画。 |
| 静态资源包 | https://mc.huyil.cn/pack/1.21.1/ （manifest、atlas、icons、entities、gecko、gui、lang、block-models、sounds/、music/ 等） |
| 桥接 Mod | `mods/bridge/build/libs/webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar`，约 373,069 B（显示名 **MC-WebBridge**，`license="MITNC-1.0"`；含访客建造/出生点拾取、**统一 63 格末影箱背包**等改动，**已移除 packId/packName 迁移**），协议 `2.0.0`；GitHub Release `v2.0.0` 附件 `MC-WebBridge-neoforge-1.21.1-2.0.0.jar` 已同步替换为最新构建（SHA-256 `c1f8be7c68825f1e8121f170015c74dccfb7cee692e1f5478de6a52a7a5d2a8e`） |
| 公网桥接 WS | `wss://mc.huyil.cn:7017/ws`（云端 frps:7017 → frpc → 局域网 MC 桥接端口） |
| 测试实例 | MCSM 实例 `atm10s`（外部实例昵称），UUID `<instance-uuid>`，daemon `<daemon-id>` |
| 默认 packId / packName | 新配置默认 `webmodpacks` / `Web Modpacks`；已有服务器配置值原样保留（线上测试服为 `atm10sky` / `All the Mods 10: To the Sky`，FTB 任务书标题随之为 `All the Mods 10: To the Sky Quests`） |
| 实测状态 | 实例在线、MC 1.21.1、TPS 20、`bridgeConnected=true`、`mode=live`；线上音频/音乐资源 200 |

> 电脑重启后 `atm10s` **不会自动启动**（见 §7）。服务器离线时网页会连不上 `mc.huyil.cn:7017`。

## 3. 运行时拓扑

```
浏览器 (https://mc.huyil.cn/world/)
  ├─ 静态网页 /world/assets/*            ← 云端 openresty 静态目录
  ├─ 静态资源 /pack/1.21.1/*             ← 云端 openresty 静态目录（纹理/图标/语言/音效/BGM）
  └─ WebSocket wss://mc.huyil.cn:7017/ws ← 云端 frps → frpc → 局域网 桥接端口
                                               └─ NeoForge 服务端 + webmodpacks-bridge
                                                    └─ 真实 MC 世界/玩家/AE2/FTB/配方…
开发模式（可选）：npm run dev → gateway :3081（HTTP→桥接转发 / mock 回退）+ Vite web :5173
```

- 生产网页以**直连桥接 WS**为主（`apps/web/src/lib/ws-client.ts` 的 direct 模式，默认服务器 `mc.huyil.cn:7017`；`direct-auth.ts` 存账号令牌）。
- `apps/gateway` 是 Node 网关：MCSManager v10 API、桥接 WS 转发、内置预览 mock 回退（`PreviewMockBridge`，默认 packId `webmodpacks`）、`/api/sounds` 等。**云端生产站是纯静态**：`/world/api/*` 不存在（404），任何新功能不要假设网关 API 在线；静态资源走 `/pack/<mcVersion>/...`，网关接口仅作开发回退。
- 云端部署信息（openresty 站点根）：`/opt/1panel/apps/openresty/openresty/www/sites/mc.huyil.cn/` 下的 `index/world/`（网页）与 `pack/1.21.1/`（资源）；实际路径以 `ssh -p 2233 root@<your-server>` 登录后 `ls` 为准（见 §6 命令里的完整路径）。

## 4. 仓库地图

```text
mods/bridge/                     NeoForge 1.21.1 桥接 Mod（Java 21，Gradle + ModDevGradle）
  src/main/java/dev/webmodpacks/bridge/
    WebModpacksBridgeMod.java    入口：注册命令/事件、onServerTick 驱动
    net/                         Netty HTTP+WS（共享 MC 端口）、WsClientRegistry 连接/会话跟踪
    service/
      BridgeDispatcher.java      RPC 总路由、权限/只读/审计、单账号会话强制
      WorldBridgeService.java    世界快照/增量、place/break/use/attack、掉落物/生物轮询、Create 扩展数据
      PlayerContextService.java  无头真实玩家（shadow）/在线客户端代理 FakePlayer（proxy）/访客、背包/快捷栏、canFitAll、giveItem/overflow
      RecipeBridgeService.java   配方目录、工作台/配方合成、Create 处理配方 extras
      ContainerBridgeService.java 容器/机器 GUI 菜单读写与传输
      CreateFilterBridgeAdapter.java Create 过滤槽 RPC（furnace funnel/chute/basin/手持列表过滤等）
      AuthBridgeService.java     皮肤站/Yggdrasil 登录、恢复会话
      SessionManager.java / WebSessionContext.java  会话与登录上下文
      WebAvatarService.java      相机同步、Armature 替身
      AuditLogService / ErrorLogService / ChatBridgeService / MainThreadExecutor / PlayerInventoryStore
    adapter/ config/             Create/其它模组适配器、配置
  build.gradle / gradle.properties / build-mod.ps1
apps/gateway/src/                Node 网关：index.ts(HTTP)、bridge-manager/live-bridge/mock-bridge、mcsm.ts、server-pool.ts、cli-deploy-mod.ts、cli-verify-live.ts 等
apps/web/src/
  App.tsx                       顶栏/布局/面板挂载
  store/gameStore.ts            全局状态（zustand）与几乎所有客户端动作（place/break/craft/pickup/filter/settings…）
  engine/
    WorldCanvas.tsx             渲染主循环、相机/输入、乐观挖掘放置、音频 listener、动画 tick
    VoxelMesher.ts              Java 版方块模型/UV/旋转烘焙、区块网格
    WorldChunkMeshSync.ts       增量区块重网格（脏块局部重建）
    CreateKinetic3D.ts          Create 动态旋转/动画覆盖层（轴、齿轮、传送带、冲压机/搅拌器工作动画…）
    CreateOverlays3D.ts         过滤标记/文字标签等覆盖物
    createPartials.generated.ts 从 Create jar 抽出的局部模型
    MobEntity3D.ts / GeckoModel3D.ts / PlayerAvatar3D.ts / Ae2CableBus3D.ts / Ae2Inscriber3D.ts / BlockDropMeshes.ts / ProceduralTextures.ts
  lib/
    ws-client.ts                直连/网关 WS、流量计数（window.__wmpTraffic）
    sounds.ts                   SoundManager：静态包优先音效、立体声总线/定位、window.__wmpAudio
    audio-assets.ts             静态包 URL 辅助
    music.ts                    BGM 播放器单例（HTMLAudioElement）
    itemDrag.ts                 指针拖拽系统与 drop zone 解析
    createFilter.ts / jeiCreate.ts / miningPrediction.ts / worldPrediction.ts / hotbarClear.ts / guiLayouts.ts / assets.ts / direct-auth.ts / guest.ts / i18n.ts / base-url.ts / version.ts / agent-bridge.ts*
  panels/                       各功能面板：JeiPanel、WorkbenchDock、MachineModal、CreateFilterModal、DropsWidget、MinimapPanel、LogPanel、AdminOpsModal、EntryPortal、MusicPlayerPanel(components/)、QuestBook、Ae2*、Flux*、KeybindingsModal…
  components/                   AccountMenu、StatusHud、MusicPlayerPanel、FloatingWindow、VanillaPlayerInventory、VanillaGui/Window、ItemTooltip、DragGhostOverlay…
  styles.css                    全部界面样式
packages/protocol/src/          Mod/Gateway/Web 共享 RPC 方法名、事件、数据结构（改协议先改这里）
packages/assets/src/            资源提取 CLI：extract.ts / extract-entities / extract-gecko / extract-obj / extract-gui / extract-quests / extract-sounds
data/
  packs/webmodpacks/index/   已提取客户端资源（约 355 MB，默认 packId 目录；含 block-models.json、atlas-v2.*、icons、lang-v2、entities、gecko、gui 等）
  sounds/1.21.1/                 音效包（约 25 MB，883 个 ogg + manifest.json，已 gitignore，云端已上传）
  music/                         原版 BGM（约 520 MB，60 首 + manifest.json，已 gitignore，云端已上传）
  cache/                         本地 MC/模组 jar 缓存（含 vanilla client.jar、mods/*.jar）
scripts/                         prepare-music.mjs、patch-vanilla-sounds.mjs
deploy/                          Docker/nginx/Caddy/systemd 部署样例（云端实际以 openresty 为准）
docs/                            gui-layouts.md（Mekanism/AE2/Flux GUI 坐标规范）、dsh-subagent.md
.env / .env.example              本地配置（.env 不入库；含 MCSM 地址/API Key、BRIDGE_WS_URL/TOKEN 等）
```

\* `agent-bridge.ts`、`apps/web/src/main.tsx` 的本地改动、`apps/web/public/agent.md` 属于**另一个并行会话**，不是本项目主线代码；见 §10。

## 5. 数据流与协议要点

- 帧格式：`{kind:'req', id, sessionId, method, params}` / `{kind:'res', id, ok, data?, error?}` / `{kind:'event', event, payload}`（批量 `{kind:'batch', frames:[...]}`）。方法/事件名与类型在 `packages/protocol/src/*.ts`。
- 会话：每个网页生成 guest 身份（`guest.ts`），RPC 帧携带 `sessionId`。`auth.login`（皮肤站账号密码）或 `auth.restore`（accessToken/clientToken/uuid/name）把会话绑定到真实账号；登录后由 `PlayerContextService` 决定执行身份：该账号没有真实 MC 客户端在线时，用无头 `ServerPlayer` 走原版 `PlayerList.placeNewPlayer`（`executionMode=shadow`，触发原版/FTB Teams/SkyblockBuilder 登录事件，使用真实玩家 data/背包，god 无敌；Web 相机为 freecam，`world.cameraSync`/`world.teleport` 只移动 `standingPos` 相机与逻辑作用点，真实实体锚定在 `bodyPos`，仅登录位置或 `/tp`、`/sky home` 等显式指令传送才移动实体）；真实客户端已在线时改用真实 UUID/名字的 `FakePlayer` 代理（`executionMode=proxy`，共享在线玩家主背包/末影箱，命令按真实 UUID 识别队伍），真实客户端登录/退出时自动在 shadow/proxy 间切换；旧 `world/webmodpacks/players/<uuid>.dat` 不再使用。未登录仍为临时访客（出生点领地可编辑）。
- **临时访客出生点拾取（2026-12-31）**：`BridgeDispatcher.GUEST_BUILD_METHODS` 加入 `world.pickup`；`WorldBridgeService.pickupItems` 对未登录会话只保留 `playerService.isInGuestBuildZone(level, BlockPos.containing(entity))` 范围内的掉落物（与访客可编辑的出生点领地区域一致，默认 shared spawn 周围 1 chunk 即 3×3 chunks），领地外的掉落物不受影响；若访客只尝试拾取领地外掉落物会返回提示「临时访客仅可拾取出生点领地内的掉落物…」。`PlayerContextService.ensureGuestPalette` 现在只刷新调色板快捷栏槽位，不再清空 9..35 背包，访客本次会话拾取的物品会保留在背包/末影箱槽位直到会话结束（临时访客背包不持久化，刷新/断线后清空）。
- 世界：`world.snapshot {radius,centerX,centerZ,dimension}`（radius 8..256，默认 64）返回调色板方块数组 + `blockEntities`（含 `extra` 运行时数据）+ 实体/掉落物；`world.delta` 推送变更（`changes:[{x,y,z,state,blockEntity}]`，`revision` 递增）。`WorldBridgeService.tickViewportSync` 每 tick 扫描两层、每 10 tick 处理 hot zone/批量 flush；**tracked animation BE（Create 冲压机/搅拌器、Oritech、AE2 铭刻器）在快照前登记到 `vp.trackedAnimBeStates`，每 2 tick 采样并在键变化时立即 flush**（冲压机 256 RPM 时一个工作行程只有 8 tick，不能按 0.5 s 采样）。
- 乐观更新：`worldPrediction.ts`/`miningPrediction.ts` 先本地预测破坏/放置（草秒破、连锁多目标裂纹、连续挖），服务端 delta/revision 回来后对账；`gameStore` 的 `breakBlock/placeBlock/smartRightClick` 是入口。
- **统一 Web 背包（63 格，2026-12-31）**：网页背包 = 原版主背包 36 格（快捷栏 0..8 + 背包 9..35）+ 玩家末影箱 27 格（统一槽位 36..62），**前端不做区分**，`PlayerState.slots` 固定返回 63 项，`inventory` 聚合包含两部分；`WorkbenchDock` 平铺背包把 36..62 与主背包同样合并显示，标题显示 `已用/63 格`。桥接 `PlayerContextService` 提供 `getInventoryItem/setInventoryItem`（0..35 主背包，36..62 `player.getEnderChestInventory()`），`insertNoDrop` 按 快捷栏→主背包→末影箱 的顺序合并/填空（满 63 格才丢弃/保留），`canFitAll` 用脱离的 `SimpleContainer` 模拟末影箱不污染真实数据；`countItem/consumeItem/giveItem/setHotbarSlot/pickBlock/dropItem/normalizeHotbarUnique/moveHotbarStackToBackpack` 以及容器传输、AE2 样板转移、Create 过滤源槽、FTB 奖励发放都已覆盖 36..62。持久化：`PlayerInventoryStore` 在同一 `world/webmodpacks/players/<uuid>.dat` 写入 `EnderItems`（原版 `createTag/fromTag`），随登录加载/周期保存/退出保存；末影箱内容与主背包同一存档、同一背包语义，不另建仓库。
- 合成/拾取：`RecipeBridgeService` 合成前 `canFitAll` 预检（现覆盖 63 格），满背包直接报错不扣材料；`WorldBridgeService.pickupItems` 逐堆验证实际入包数量（`countItem` 含末影箱），满时保留掉落物并返回 `inventoryFull/message`；`WorldBridgeService.countAllItems/countMatchingItems` 的连锁掉落校验同样含末影箱。
- 方块交互：`world.use` 先探测 Create 过滤面板/容器 GUI（`containerService.buildMenuState`），`MachineModal` 展示容器槽；工作盆等“容器+过滤”双用途机器把过滤面板内嵌在容器窗口旁（`createFilterEmbedded`）。
- 拖拽：`itemDrag.ts` 用 `elementFromPoint(...).closest('[data-drop-zone]')` 命中顶层 drop zone；`WorkbenchDock` 注册 `inventory` 区（快捷栏拖回背包=清空快捷栏），`MachineModal` 注册机器槽，`CreateFilterModal` 每个过滤槽注册自己的 `data-drop-zone`（优先级高于外层背包区）。
- Create 过滤：`CreateFilterBridgeAdapter` 处理漏斗/智能溜槽/工作盆/手持列表过滤等（RPC `create.filterGet/filterSet/filterItemGet/filterItemSet`）。槽内可幽灵复制普通物品；FilterItem 安装按服务端规则消耗/返还。
- 音效：`sounds.ts` 的 `SoundManager` 先取 `${packBase}/sounds/manifest.json`（静态包），失败才回退网关 `/api/sounds/...`；所有 WebAudio 发声 `source → gain → StereoPannerNode → master(2ch explicit speakers) → destination`，`WorldCanvas` 每帧 `setListener(camera.position, camera.matrixWorld 右向量)`，带 `position` 的音效（方块 hit/break/place、攻击、拾取）按相机方位声像定位，UI 声居中。`window.__wmpAudio.getDiagnostics()` 可看 `ctxState/sampleRate/masterChannels/destinationChannels/lastVoice{bufferChannels,pan,panner,outputChannels}`。
- BGM：`music.ts` + `MusicPlayerPanel.tsx`（顶栏「🎵 音乐」），60 首原版曲目按 7 类分组，流式 `HTMLAudioElement`，随机默认开、独立音量/静音、自动下一首、持久化；清单 `${packBase}/music/manifest.json`。

## 6. 构建、检查、部署（Runbook）

> 仓库实际位于 `/mnt/d/Code/web-modpacks`（会话默认 cwd 可能是别的目录，命令一律带绝对路径或 `cd`）。

### Web 前端

```bash
cd /mnt/d/Code/web-modpacks
VITE_BASE=/world/ npm --workspace @wmp/web run build      # 产物 apps/web/dist
# 上传到云端静态目录（覆盖 assets，index.html 一起更新）
tar -C apps/web/dist -czf - . | ssh -p 2233 -o BatchMode=yes root@<your-server> \
  "cd /opt/1panel/apps/openresty/openresty/www/sites/mc.huyil.cn/index/world && rm -rf assets && tar -xzf - && ls -la assets && grep -E 'script|stylesheet' index.html"
# 验证新哈希 200（把文件名换成上一步输出的）
curl -sS -o /dev/null -w "%{http_code} %{size_download}\n" https://mc.huyil.cn/world/assets/index-<hash>.js
```

- 类型检查：`timeout 220 npm --workspace @wmp/web run typecheck`。**基线已有 21 个错误，不要新增**：
  - `src/engine/Ae2CableBus3D.ts` 1 个（`getItemIconUrl`）
  - `src/engine/Ae2Inscriber3D.ts` 1 个
  - `src/engine/WorldCanvas.tsx` 2 个（GeckoLib `setState` 相关）
  - `src/lib/base-url.ts` 1 个（`import.meta.env`）
  - `src/store/gameStore.ts` 16 个（auth `accessToken/clientToken/yggdrasilUrl`）
  修复后数量应仍为 21，且你改的文件 0 错。
- 线上没有 `/world/api/*`；本地 Vite dev 若静态包不存在会自动回退网关（`audio-assets.ts`/`sounds.ts` 已处理）。

### 桥接 Mod（Java）

```bash
export JAVA_HOME=/home/loli/tools/jdk21/jdk-21.0.13.1+2
export PATH="$JAVA_HOME/bin:$PATH"
export GRADLE_USER_HOME=/home/loli/.gradle
cd /mnt/d/Code/web-modpacks/mods/bridge
/home/loli/tools/gradle/gradle-8.14.4/bin/gradle build --no-daemon --console=plain   # ~15-30s
# 产物：build/libs/webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar
# 部署 jar + 重启实例（读 .env 的 MCSM 配置）
cd /mnt/d/Code/web-modpacks/apps/gateway && npx tsx src/cli-deploy-mod.ts --instance=atm10s --restart   # 当前测试实例昵称；也可用 UUID 或依赖 .env 的 MCSM_INSTANCE_UUID
```

- 重启后服务端约 **1.5–2 分钟**才在线（`status=3` 且 `info.mcPingOnline=true`）。
- 反编译参考（路径里的 `ATM10SKY` 是本机测试整合包的外部目录名）：Create jar `/mnt/m/Minecraft/1.21.1/.minecraft/versions/ATM10SKY/mods/create-1.21.1-6.0.10.jar`；AE2 jar `.../mods/appliedenergistics2-19.2.17.jar`；vanilla 源码 `mods/bridge/build/moddev/artifacts/neoforge-21.1.172-sources.jar`。`javap` 在 `$JAVA_HOME/bin/javap`。

### 资源 / 音频上传

- 音效：`data/sounds/1.21.1/` → 云端 `.../pack/1.21.1/sounds/`（manifest.json 与 `minecraft/`、`create/`… 同级）。
- BGM：`data/music/` → 云端 `.../pack/1.21.1/music/`（manifest.json + `game/`、`menu/`…）。
- 重新生成 BGM：`node scripts/prepare-music.mjs`（从启动器 assets 对象库复制，不移动，生成含曲名/分类/时长的 manifest）。
- `extract:sounds` 重新跑会覆盖修补过的 manifest：**重跑后必须再执行 `node scripts/patch-vanilla-sounds.mjs`**（补 `minecraft:entity.player.attack.strong` 与 `minecraft:block.glass.break` 的真实文件；`extract-sounds.ts` 本身仍有这两个缺口）。提取器的 `--source`/`MC_INSTANCE_DIR` 为通用入口，根目录任意 `*.jar` 视为客户端/服务端 jar（不再写死某个实例 jar 文件名）。
- 打包上传示例：`tar -C data/sounds/1.21.1 -czf - . | ssh -p 2233 root@<your-server> "cd .../pack/1.21.1/sounds && tar -xzf -"`；音乐体积大用 `tar -cf -`（不压缩）直接管道。

### 提交约定

- Git 作者 `loli <loli@localhost>`；消息用 conventional 风格（如 `fix(create): …`、`feat(audio): …`）。
- 本环境产出的提交在消息末尾带 dsh 徽章：
  `[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)`
- 只 `git add` 自己改的文件；不要 `git add -A`。`.env`、`data/sounds/`、`data/music/`、`data/cache` 等已在 `.gitignore`，不要入库。

## 7. 服务器运维（MCSM）与网络坑

- `.env`（不入库）里有 `MCSM_BASE_URL=http://192.168.50.40:23333`、`MCSM_API_KEY`、`BRIDGE_WS_URL`、`BRIDGE_TOKEN` 等；脚本/探针从环境或 `.env` 读取，**不要把 key/密码写进文档、提交或最终回复**。
- MCSM 接口（需 header `x-requested-with: XMLHttpRequest`，query 带 `apikey`/`apikey` 从 `.env` 取）：
  - 实例列表：`GET /api/service/remote_services?apikey=…` → 找 UUID `5ccfdedf…`，看 `status`（3=运行）与 `info.mcPingOnline`。
  - 启动/停止/重启：`GET /api/protected_instance/open|stop|restart|kill?apikey=…&daemonId=…&uuid=…`。
  - 发送命令：`/api/protected_instance/command?…&command=<urlencoded>`；日志：`/api/protected_instance/outputlog?…`。
  - `apps/gateway` 的 `McsmClient` 已封装；`npm run deploy:mod -- --instance=atm10s --restart` 一键上传+重启（当前测试实例；通用用法 `--instance=<昵称|UUID>` 或 `.env` 固定 `MCSM_INSTANCE_UUID`，不再有写死的整合包昵称匹配）。
- **重启电脑后实例不会自启**：面板（23333）还活着，但 `atm10s` 状态 0 → 桥接 25565 没起 → 云端 7017 转发失败 → 网页连不上。用 `/api/protected_instance/open` 启动，轮询到 `status=3 && mcPingOnline=true`（约 1–2 分钟）。玩家要开机自启需在 MCSManager 实例设置里开。
- **WSL 网络坑**：本机重启后 WSL 可能没有到 `192.168.50.40` 的路由（`curl` 502/空、python `No route to host`），但 Windows 主机到面板/MC 端口是通的。此时在 WSL 里用 Windows PowerShell 调 MCSM：
  `/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -Command "Invoke-RestMethod -Uri 'http://192.168.50.40:23333/api/...' -Headers @{'x-requested-with'='XMLHttpRequest'}"`
  或直接走公网 `https://mc.huyil.cn/...`、`wss://mc.huyil.cn:7017/ws`（WSL 可通）。
- 线上快速自检：
  - `curl -sS -o /dev/null -w "%{http_code} %{time_total}\n" https://mc.huyil.cn/world/`
  - `curl -sS https://mc.huyil.cn/pack/1.21.1/sounds/manifest.json | head -c 200`
  - WS 握手：node `ws` 连 `wss://mc.huyil.cn:7017/ws`（`rejectUnauthorized:false`）发 `server.handshake`，应返回 `mode=live modVersion=2.0.0 tps=20 bridgeConnected=true`。
- 游戏内报错优先查桥接的 `admin.errorLog`（OP RPC，返回最近 entries，带 method/message/stack/诊断），比翻几千行服务端日志快；`[Perf]`/`[Ultimine]`/`[Hotbar]`/`Placed AE2 part ...` 等日志在 MCSM outputlog。

## 8. 已实现功能现状（按模块，最近几轮）

### 渲染 / 世界
- 体素网格：按 Java 模型元素烘焙（face 顶点/UV 旋转/着色/内表面），Create 等用 OBJ/partial 模型；`WorldChunkMeshSync` 只重建脏区块（BE-only 变化零几何重建）。
- 生物：`MobEntity3D` 支持 GeckoLib/方块模型、羊羊毛染色（`minecraft:sheep#fur`）、鱼/水生生物；掉落物/生物轮询（`pollDropUpdates` 1 Hz、`pollMobUpdates` 10 Hz）+ 客户端速度外推，修复了“只有交互才短暂显示”。
- 相机：默认视距 64、可选 16..256；`recenterWorld` 相机移动同步渲染中心；`backgroundFps`（默认 0 不限）与 `kineticFps`（默认 60）可调；音量默认最大。
- 小地图：紧凑模式禁止圈地/强制加载，左键拖动临时平移；全屏模式保留原功能。
- 顶栏/账号：左上 StatusHud（连锁模式+中文形状、放置虚影、创造、观察者、生物隐藏、静音等状态）；右上账号胶囊展开 AccountMenu（账号信息、刷新登录、控制面板：视距/虚影/连锁/音效/音乐/图标/UI 缩放/动画帧率/后台帧数/生物显示/区块地图/FTB 队伍/键位设置/相机提示）；原左侧模式栏已移除。键位：ESC 监听时清空绑定，视角平移默认 WASD，AE 终端默认 Tab。日志面板有 WS 流量统计（`window.__wmpTraffic`）。
- 帧率设置（2026-12-31 更新）：**动画帧率**（`kineticFps`，默认 60）预设 `0/5/10/15/20/30/60/120/144/165`，支持在账号菜单直接手输 `0–1000` 的整数；**0 = 关闭动画（冻结模型动画，不是不限）**，由 `KineticAnimationClock.consumeStep()` 在 `fpsLimit<=0` 时返回 0 实现（不影响相机/UI）。**后台帧数**（`backgroundFps`，默认 0）预设 `0/5/10/15/20/30/60`，可手输 `0–1000`；**0 = 不限制**（`WorldCanvas` 仅在 `bgFps>0` 时限帧）。手输值通过 `gameStore.setKineticFps/setBackgroundFps` 四舍五入并钳制到 0–1000，`localStorage` 键 `wmp_kinetic_fps_v1` / `wmp_background_fps_v1`；旧值若不在预设中也按整数接受。

### Create
- 内表面修复（溜槽/智能溜槽/工作盆/搅拌器内部）、命名空间回退（`spruce_log_top` 等）。
- 动态动力：`CREATE_KINETIC_BLOCKS`（齿轮/轴/水车/粉碎轮/飞轮…整体动态）与 `CREATE_KINETIC_OVERLAY_BLOCKS`（冲压机/搅拌器/十字齿轮箱/传送带/创造马达/钻头/锯/泵/风扇/磨石机/离合器/换向器…保留静态网格 + 叠加运动部件）。冲压机转轴按朝向水平（东西=X，南北=Z）。
- 工作动画（2026-12-31 修复）：bridge 快照前创建/清空 viewport 并登记 tracked anim BEs；每 2 tick 采样并立即 flush；跟踪键含 `speed|axis|overStressed|source|running|runningTicks|prevTicks|headOffset|headSpeed|tickSpeed|headMode`。客户端 `CreateKinetic3D.applyOverlay`：冲压机压头按反编译 `PressingBehaviour.getRenderedHeadOffset`（`runningTicks` 每 tick 加 `tickSpeed`，0..240；<160 用 `clamp((t/240*2)^3,0,1)`，否则 `clamp((240-t)/240*3,0,1)`）；搅拌器按 `MechanicalMixerBlockEntity.getRenderedHeadOffset/RotationSpeed`（含 +0.4375 基准）。`createRunning=false` 时压头回 0。
- 过滤 GUI：`CreateFilterPanel`（`CreateFilterModal.tsx`）**不再渲染额外背包网格**；过滤槽是 drop zone，从底部 WorkbenchDock 背包/快捷栏拖入（幽灵复制，不移动源物品；`jei` 仅当背包确有该物品时接受）；独立过滤窗口为可拖动、非模态浮窗（z-index 500，位于 dock 上方，不挡背包），Escape 在拖拽中只取消拖拽；嵌入工作盆容器窗口时与容器槽并排。保留抽取数量（任意/至多/恰好）、黑白名单/NBT 开关、手持列表过滤编辑。
- JEI：`jeiCreate.ts` 覆盖 Create 21 类配方（混合/压制/粉碎/切割/辊压/注液/部署/机械合成/序列组装等），机器反查“用途”页、流体/标签/概率/加热/时间显示。

### 挖掘 / 交互 / 合成 / 拾取
- 裂纹用 `minecraft:block/destroy_stage_0..9` 真实贴图；连锁所有目标都显示裂纹；草等 `instantBreak` 秒破；长按连续挖（`scheduleAutoContinue`）；本地预测+服务端 revision 对账降低破坏/放置延迟。
- 快捷栏清空：拖快捷栏物品到背包区或右键 → `player.setHotbarSlot(slot,null)` 把整堆移入背包（先合并部分堆叠，再填主背包空位，再填末影箱 36..62，溢出留在原槽），客户端校验返回槽为空否则报错。
- 连锁掉落：逐目标校验入包（`[Ultimine]` 日志：targets/broken/movedStacks/invItemsBefore/invItemsAfter/leftover…），只有验证入包后才丢弃掉落物实体，否则留在世界。
- 合成/拾取满背包：`canFitAll` 预检 → 报错不消耗；`pickupItems` 验证插入，满时 `inventoryFull:true`+message 且保留实体；实测有空间时正常合并入包。合成/掉落溢出在站立位置生成实体（站立维度）。
- AE2 线缆/部件放置（2026-12-31 修复）：`WorldBridgeService.useAe2PartOn` 正常 `stack.useOn` 失败后**总是**用 null-player 上下文重试，再失败走 `placeAe2PartDirect`（反射 AE2 19.2.17：`CableBusBlock.getStateForPlacement` 建/取 `IPartHost` → `addPart` → 碰撞检查失败回滚 → 导入设置 → 播放声 → 生存扣 1）。失败错误带 `normalErr/bypass/direct/mayInteractClicked/mayInteractTarget/hit/loc` 诊断。**目标格若被掉落物等实体占据，AE2 碰撞检查会判定 obstructed，需先清理**。已在基地认领区块实测 `ae2:white_smart_cable` 放置成功为 `ae2:cable_bus` 并拆除恢复空气。

### 会话 / 账号
- **移动端触控（2026-12-31）**：`MobileTouchControls` 左侧主按钮「放置/破坏/连锁破坏」紧贴 2×2 小按钮（旋转/平移/升降/回家）上方对齐；长按方块触发挖掘后，同一手指拖动不再旋转相机，而是实时把破坏目标切到手指下方方块（`WorldCanvas` `longPressTriggered` 分支直接 `updateTouchBreakTarget`，不再走 `goalSpherical`）；长按前移动仍为正常转视角。小按钮「回家」按下在右侧弹出仅含「确认/取消」的紧凑浮窗（`.mobile-home-confirm`，`left:calc(100% + 8px)`），确认后 `sendChat` 执行；指令存 `gameStore.homeCommand`（localStorage `wmp_home_command_v1`，默认 `/sky home`），可在账号菜单设置里修改/恢复默认。所有触控按钮（含回家/确认/取消）都在 `pointerdown` 阻止默认行为、`pointerup` 触发动作并禁用 `contextmenu`/选择，避免手机原生长按震动；世界画布上的手指按下/拖动通过 `updateTouchHover` 同步 `hoverBox` 选择框、`hoverPos` 和 `inspectBlock`（Jade 抬头显示），抬手即清空，`inspectBlock` 用递增序号丢弃过期响应。
- **多服务器兼容/权限/资源加载（2027-01-01）**：
  - `BridgeConfig.resolvePackName(server)`：`useMotdAsPackName` 默认 true，运行时 `packName` 取 `server.getMotd()`（server.properties MOTD，也是 MC 列表 ping 显示的文字）；handshake 与 FTB Quests 书名使用它，`packName` 配置只作回退。实测线上 handshake packName=`All the Mods 10 To the Sky`。
  - 维度：登录后 `bindAccount`/tick/指令传送把 `standingDimension`/`bodyDimension` 设为真实玩家所在维度；`resolveStandingLevel` 优先用该维度，缺失时回退到真实 shadow/在线玩家的 `serverLevel()`；ultimine、外部方块增量、AE2 等使用 `activeActionLevel()`/当前 standing 维度。AE2 距离限制继续忽略（仅保留无线访问点通电检查）。
  - 动态强制加载：`forceLoadViewRadiusChunks` 默认 3（0 关闭），`PlayerContextService.updateViewChunks` 按 Web 相机/standingPos（guest 按 world.snapshot 中心）动态 `setChunkForced` 一个 (2r+1)^2 方块，半径受 `server.getPlayerList().getViewDistance()` 上限约束；跨会话引用计数，移动相机释放旧区块，`endSession`/`clearBoundAccount`/关服释放；旧 `forceLoadIsland`/`forceLoadIslandChunks` 不再调用。实测线上 view-distance=10 时相机 (4119.5,4113.5) 强制加载 49 区块 [254..260]²，移动到 x=4151.5 后变为 [256..262]²，关闭会话后 `/forceload query` 显示无强制加载区块。
  - 访客出生点编辑：`guestSpawnEditEnabled` 默认改为 **false**；线上未显式配置所以访客为只读观察者（`auth.info.guestBuildEnabled=false`）；要开放需在桥接配置显式设 true。
  - 权限等级：新增 `creativePermissionLevel`（默认 2）与 `ftbChunksBypassPermissionLevel`（默认 2），基于当前登录账号的 `ctx.opLevel`（`server.getProfilePermissions`）。旧布尔 `requireOpForCreative`/`enforceFtbChunksClaim` 仅用于旧配置迁移：缺失新字段时 true→2、false→0；`creativePermissionLevel=0` 允许所有已登录账号创造/取物，`ftbChunksBypassPermissionLevel=0` 关闭领地检查。`setCreative`/`give`/`pickBlock`、FTB Chunks 修改/圈地动作、生存传送守卫都按阈值判断。实测非 OP 被拒并提示当前等级 0；临时 OP 后 setCreative 成功，测试后已 deop。
  - 残留 god：不再给真实 shadow 写入 `Invulnerable/abilities.invulnerable/NoGravity`；god 改为 `LivingIncomingDamageEvent` 对 shadow 取消伤害 + body anchor tick 锚定。`PlayerLoggedInEvent` 会清除旧桥接留下的三元组（Invulnerable && abilities.invulnerable && NoGravity）；`clearShadowGodFlags` 在 shadow 绑定/释放/关服时清理。实测 shadow 在线时受到 `/damage <测试账号> 5` 仍为 20 血，同时 NBT Invulnerable=0、abilities.invulnerable=0、无 NoGravity；关闭后 playerdata 同样无残留。Huyil 5f96 旧数据中的残留三元组会在下次登录（真实客户端或 Web）时清除。
  - 内置 TLS：`enableTls` 默认 true；`McSharedPortBridge` 在 cert/key 缺失且无在线同步时调用 `SelfSignedCertificate`（纯 JDK EC P-256 自签证书，SAN 取 `tlsSubjectAltNames` 或 localhost/127.0.0.1/本机主机名/IP）生成 `config/tls/fullchain.pem`/`privkey.pem`；`tlsSyncUrl` 在线同步支持无 Bearer token 的 HTTPS JSON 接口（token 非空才发 Authorization），仍按 `tlsReloadIntervalMinutes` 热重载。自签证书用于直连引导，浏览器需信任；公网受信证书仍建议使用真实 CA 证书/同步接口。
  - 无 SkyblockBuilder 兼容：handshake `capabilities.skyblockBuilder` = `config.skyblockBuilderIntegration && ModList.isLoaded("skyblockbuilder")`；前端 `MobileTouchControls` 在 `skyblockBuilder === false` 且回家指令仍是默认 `/sky home` 时禁用「回家」按钮，若设置里改成 `/spawn` 等自定义指令则仍可用。桥接器本身对 SkyblockBuilder 无硬依赖（只有通用真实登录事件触发其自身逻辑）。
  - 尚未实现：Web 的微软登录选项（皮肤站兼容微软设置，但前端还没有 OAuth/设备码入口）；全新微软绑定账号若皮肤站仍返回离线 UUID 且服务器无历史 ops/usercache 记录，现有 canonical UUID 纠偏无法凭空识别，需要微软登录拿到真实 UUID/token 才能彻底解决。
- **AE2 网络按 WAP 区分 + 虚拟相机自由移动（2027-01-01）**：
  - `WorldBridgeService.teleportTo` 移除生存/OP 领地传送守卫：Web 相机/地图跳转是纯虚拟视角，不再受 `/tp` 权限或 FTB 圈地限制，也不移动真实玩家实体；只有真实命令 `/tp`、`/home`、`/sky home` 走服务器命令权限并触发 `onCommandTeleported` 移动 body+camera。实测非 OP 测试账号 cameraSync 与 `world.teleport` 到远处均成功，body 仍在岛屿 (4119.5,72.2,4113.5)。
  - AE2 绑定不再扫描“附近第一个 AE2 方块”。`WorldBridgeService.useBlock` 在服务端记录 `WebSessionContext.ae2DirectTerminal=true`（仅实际右键 `open_ae2` / `open_ae2_pattern_access` 时）和 `ae2Dimension`；客户端 RPC 自带的 `directTerminal` 参数被忽略。
  - 远程 AE2 访问以激活的 `ae2:wireless_access_point` 为网络身份，但**不做自动搜索**：玩家必须右键 WAP 显式绑定。`WorldBridgeService.useBlock` 在 `checkFtbChunkPermission(player,pos,true)` 通过后，遇到 `ae2:wireless_access_point` 即写入会话 `hasAe2Pos/ae2X/Y/Z/ae2Dimension`、`ae2DirectTerminal=false`，返回 `action=bind_ae2_network`；前端显示“已绑定 AE2 无线网络”toast 并刷新 `ae2.status`。控制器/驱动器/ME 箱子槽位不再隐式切换网络。`authorizeRemoteWap` 用 FTB Chunks 的 `checkBlockModifyPermission` 校验绑定 WAP 所在区块权限，并确认该 grid 上有激活 WAP；没有显式绑定/直接终端/配置坐标时提示“请先右键本队 AE2 无线访问点绑定 ME 网络，或直接右键打开本队 ME 终端”。
  - 直接右键打开的终端（`ctx.ae2DirectTerminal`）无需 WAP，但仍需通过 FTB 圈地权限判断（`authorizeDirectTerminal`）；AE2 没有安全卡时由 FTB 圈地/队伍权限作为多玩家隔离边界，避免全服 ME 网络混在一起。
  - 统一门禁：`storeFromPlayer`、`extractToPlayer`、`craftFromGrid`、`planCraft`、`submitCraft`、`cancelCraft`、`encodePattern`、`patternProviders`、`transferPattern`、`priorityGet/Set`、`ae2.status/items` 全部经 `requireGrid()`/`authorizePriorityAccess`；`previewPattern` 为纯配方预览不访问网络。`priorityGet/Set` 还检查目标方块是否属于当前绑定网络及其 FTB 圈地权限。前端 `Ae2Terminal` 显示离线时的 `ae2.error`。
  - 线上探测：测试账号在岛屿附近没有 WAP，`ae2.status` 返回 `online=false` 与无 WAP 错误；伪造 `directTerminal:true` 调 `ae2.extract` 同样被拒（服务端不再信任客户端参数）。
- **右键/机器 GUI/AE2 扩展修复（2027-01-01）**：
  - `world.use` 新增 `look`（同步玩家朝向）、`hit`（方块内局部命中点构造 `BlockHitResult`）、`shift`（执行期间 `setShiftKeyDown` 并在 finally 恢复）；在打开 AE2/Flux/通用机器 GUI 前，先对非 BlockItem 手持物品执行 `onItemUseFirst` 与 `useOn`，工具/扳手/配置器/内存卡消费后直接返回 `interacted`，不再被 GUI 抢先吞掉。新增 `world.useItem`（`Item.use` 右键空气/主动物品，返回 consumed/usingItem），前端无方块命中时调用 `useHeldItem`；`WorldCanvas` 传入命中点与相机视线方向，桌面右键传 `shiftKey`。
  - Mekanism GUI：`ContainerBridgeService` 新增 `menu.action`（已入审计），目前白名单 `dump_chemical`，对实现 `mekanism.common.tile.interfaces.IHasDumpButton` 的机器（冶金灌注机/灌注工厂）反射调用 `dump()` 并清空化学品罐；`buildMenuState` 对可清空机器下发 `actions:[{id:"dump_chemical",label,tankIndex:0}]`。前端 store 新增 `machineAction`；`MachineModal` 原版模式按 `mekanism:gui/dump.png` 在冶金灌注机 (16,59,21×10)/工厂 (148或182,76,21×10) 绘制按钮，框架模式化学品卡片增加清空按钮；`guiLayouts.ts` 修正 `infusing` 工厂按化学品工厂布局（`invLabelY = invYItem - 10`）；未建模的 Mekanism 机器在 `genericMekLayout` 回退 `mekanism:gui/base.png`（slice 4 + 真实槽框）不再灰底。
  - AE2 存储统计：`getNetworkStatusJson` 通过 `IChestOrDrive` 接口遍历 `IGrid.getMachineClasses()`/`getMachines`，覆盖核心驱动器、MEChest、ExtendedAE Ex Drive、ExpandedAE Colorable Drive、MEGA Cell Dock 等；每个槽独立 try/catch，缺失 `getUsedBytes/getTotalBytes/getStoredItemTypes/getTotalItemTypes` 的 addon 电池用 `safeLongMetric` 返回 0 并标记 `metricsAvailable:false`，不再中止整类扫描。`classifyKeyKind` 新增 `energy`（AppliedFlux/FE/GTEU）与 `source`（Arseng），前端 `Ae2Terminal` 显示能量/源力分桶、tooltip 单位与对应槽位配色。
  - AE2 合成依赖树：`planCraft` 通过 `ICraftingPlan.patternTimes()` 输出 `recipes:[{times,outputs:[{id,kind,amount}],inputs:[...]}]`；`Ae2CraftRequestModal` 新增「依赖树/步骤列表」切换、仅缺料过滤、节点数量/执行次数/缺料标记，点击节点打开配方查看器（ae2ct 风格提交前树）。
  - AE2 样板接口终端搜索增加「全部/产物/输入」范围切换，输入匹配 `pattern.inputs`。
  - 已构建并部署线上；WS 冒烟：`ae2.status` 仍要求先绑定 WAP，`menu.action dump_chemical` 对非灌注机返回“该机器没有可清空的化学品槽”，`world.use` 空目标返回 none，`world.useItem` 对钻石返回 none/consumed=false。真实 Mekanism 灌注机与真实 AE2 WAP 基地未在线上实测，需在有对应机器的存档验证。
- **AE 虚拟背包与拾取优先入 ME（2027-01-01）**：
  - `PlayerContextService.getPlayerStateJson()` 在已登录且绑定并通电的 ME 网络存在时，追加 `ae:true` 的虚拟物品槽（真实物品仍在 ME 中，不改物理背包）；`aeInventoryLinked` 标记网络已连接通电。前端 `WorkbenchDock` 显示「ME」徽标与对应提示，点击虚拟条目装备时 `player.setHotbarSlot` 检测物理背包不存在该物品，则从 ME 按需取出一组（受最大堆叠限制）放入快捷栏并选中；`Ae2BridgeAdapter.withdrawItemStack()` 负责 `meExtract` 并失效缓存。仅 `item` 类型键进入虚拟背包，非物品（流体/化学品/能量等）不伪装成可装备物品。
  - 拾取优先入 ME：`WorldBridgeService.pickupItems()` 与连锁采集 `collectNewDrops()` 在 `isAe2PoweredForInventory()` 为真时先 `meInsert`，剩余部分才进物理背包；普通自然拾取由 `WebModpacksBridgeMod.onItemEntityPickup(ItemEntityPickupEvent.Pre)` 拦截，对当前 Web 会话执行者（shadow/proxy，通过 `SessionManager.allSessions()` 查 UUID，因 tick 线程没有 ThreadLocal 会话）把掉落物写入已绑定且通电的 ME，成功后 `stack.shrink(inserted)` 并 `setCanPickup(TriState.FALSE)`，AE 满时自动回落原版拾取。`Ae2BridgeAdapter.isNetworkPoweredForUse()` 用 `IGrid.getEnergyService().isNetworkPowered()` 判定，未绑定/未通电时不拦截。
  - AE 物品列表修正：`StorageService.getCachedInventory()` 是聚合库存正解（`NetworkStorage` 的无参 `getAvailableStacks()` 默认返回空计数器）；`collectAvailableStacks()` 优先用它并回退 `getAvailableStacks(KeyCounter)`。遍历 `KeyCounter` 时通过公共接口 `it.unimi.dsi.fastutil.objects.Object2LongMap$Entry` 的 `getKey()/getLongValue()`（避免对包私有实现类反射导致 `IllegalAccessException` 使列表恒空）；`countInMeStorage` 同样修正。
  - 实测（线上 `atm10s` 保留的测试台：创造能源元件 + 控制器 + `wireless_access_point[facing=east]` + 驱动器 + 1k 物品元件）：AE 通电绑定后 `ae2.status.items` 正确返回已存物品，`player.state` 追加虚拟 `ae:true` 条目；点击装备把 ME 中的铜锭/青金石锭取出到快捷栏并从 ME 扣除；在角色脚下生成的铁锭被自然拾取事件直接写入 ME（物理背包铁锭数量不变，AE 与虚拟背包同步增加）。
  - Create 扳手：`world.use` 前置 `onItemUseFirst`/`useOn` 路径实测有效——手持 `create:wrench` 对 `create:shaft` 侧面点击，`axis` 从 `y` 变为 `x` 且扳手保留；端面点击按 Create 规则不旋转。Create 6.0.10 的 `BeltBlock.onWrenched` 仅处理 `CASING=true`（拆外壳）与 `PART=PULLEY`（转为 middle 并返还轴），普通传送带返回 `PASS`，该版本不存在「扳手敲普通传送带缩一格」逻辑；需在对应版本/带外壳或皮带轮上另行验证。
- **JEI 单键切换（2026-12-31）**：OP 的 JEI 模式不再用「查看配方/获取物品」双按钮分段开关，改为 `.jei-mode-toggle` 单按钮（显示 `JEI：查看配方 ⇄` / `JEI：获取物品 ⇄`，点击翻转 `jeiGiveMode`，`aria-pressed` 反映是否取物）；390×844 竖屏手机 JEI 浮窗宽 118px 时按钮 100×32 无溢出，实测点一下切到取物后点石头 +64 并自动/手动切回查看。手机验证统一用竖屏视口（如 390×844 + `?touch=1`），不要再用 1440×900 代替。
- **Huyil 离线 UUID 纠偏（2026-12-31）**：皮肤站对 Huyil 可能返回离线 UUID `54856df6-1ab9-3592-962c-7221ef378bb3`，而服务器真实账号（ops.json/playerdata/FTB/Skyblock）是 `5f96d952-c645-4de7-b9ad-c6b94417c08d`；旧逻辑直接使用皮肤站 UUID，导致 Huyil 登录成新玩家（opLevel 0、被塞进 spawn team）。`PlayerContextService.reconcileOnlineAccountUuid` 现在在在线模式服务器上检测「认证 UUID == OfflinePlayer:name 的离线 UUID」时，按同名优先从 ops.json（再 usercache.json 且已有 playerdata）找非离线 UUID 作为 canonical UUID；同时在线模式不再用同名回退把会话绑到其他 UUID。前端 direct vault 在 `refreshLogin`/`switchSavedAccount` 成功后始终 upsert 返回的 canonical session.uuid，把旧的 54856 记录迁移到 5f96；`readDirectVault` 去重时优先保留 activeUuid 记录。ops.json 中 Huyil(5f96) 的 level 4 一直保留，刷新/重新登录后自动恢复 OP 与旧岛屿数据。
- **账号列表去重（2026-12-31）**：直连模式的已保存账号在浏览器 `localStorage` 的 `wmp_direct_vault_v1`（`apps/web/src/lib/direct-auth.ts`）；此前 `upsertDirectAccount` 只按原始 UUID 字符串去重，旧数据里 UUID 带/不带连字符或同名重新登录会多出一行。现已在读取/写入/切换/删除时统一规范化 UUID（去连字符小写）并按名字大小写不敏感去重，刷新页面即可折叠同账号重复行。不同名字的账号（如主账号与测试账号）属于独立记录，不会也不应自动合并，可在入口页点该行 × 移除。
- **OP 创造/JEI 取物（2026-12-31）**：`player.setCreative` 对 shadow 真实玩家调用 `ServerPlayer.setGameMode(CREATIVE/SURVIVAL)`（保留 god），对 proxy 作用于在线真实客户端；`player.give` 允许 OP 在生存模式下使用（供 JEI 取物开关）。前端 `gameStore.jeiGiveMode`（localStorage `wmp_jei_give_mode_v1`）在 JEI 头部为 OP 显示「查看配方 / 获取物品」开关：取物模式下桌面点击与手机触控点按都直接给一组（Shift 丢地），右键仍查配方；非 OP 创造角色保留原有左键取物。
- **同账号单会话**：`auth.login/auth.restore` 成功后 `BridgeDispatcher.enforceSingleAccountSession` 会把其他同 uuid 已登录会话保存背包、清理 avatar/viewport、`clearAccount` 并从 SessionManager 移除；旧浏览器标签不会被推送踢出事件，其后续 RPC 按 guest 处理，刷新/重新登录即可恢复。
- **WS 断线清理**：`WsClientRegistry` 记录每条连接的 sessionIds（`McSharedPortBridge.dispatchSingleRpc`/`BridgeNettyServer.handleWsRpc` 记录）；连接关闭 → 回调到服务器线程 `cleanupDisconnectedSession`：若同一 session 还有其他活连接（多标签同 guestId）则跳过；否则保存背包、清理 avatar/viewport、移除会话。空闲会话也有 prune。
- 注意：智能体用账号做 WS 探测登录会**挤掉用户当前浏览器会话**；每次探测结束必须 `session.close`（并尽量少登录）。

### 音频（2026-12-31）
- 音效三个静音根因均已修：① 静态站无 `/api/sounds` → 改静态包优先；② `Number(localStorage.getItem(...))` 缺省得 0 → 缺省返回 1；③ 缺 `attack.strong`、`glass.break` 指向不存在文件 → 补真实 ogg + manifest + 别名回退。
- 立体声：显式 2 声道 master（`channelCount=2, explicit, speakers`）+ 每发声 `StereoPannerNode`；883 个音效中 741 个原始单声道被上混并按相机方位 pan，142 个原始双声道保留；UI 声居中。实测：`AudioContext running/44100 Hz/destinationChannels=2`，点击试听 → `click.ogg`（单声道 0.28 s）`panner=true outputChannels=2`；`block.wood.break` 右侧 `pan=+1`、左侧 `-1`、正后 `0`；离线渲染同链路 `pan=-0.9` 左右 RMS `0.02428/0.00191`，`pan=0` 两侧 `0.01722` 相等，`pan=+0.9` 镜像。
- 账号菜单音量条下显示音效状态（如「音效就绪 · 静态资源包 · 574 个事件」），失败可重试；点 `100%` 数值试听 `ui.button.click`。
- BGM 播放器：顶栏 `🎵 音乐` 打开右上角/移动端底部抽屉；60 首、7 类（主世界 34/创造 6/下界 7/末地 3/水下 3/沼泽 3/菜单 4），点选、播放/暂停/停止、上一首/下一首、进度拖动、随机（默认开，6 首内不重复）、独立音量默认 0.6/静音、播完自动下一首、失败自动跳过、状态持久化、关闭面板继续播放；不会自动播放（遵守浏览器手势策略）。`window.__wmpAudio` 仅用于音效诊断。

## 9. 调试 / 验证手法

- **WS 探针**（Node `ws`，直连 `wss://mc.huyil.cn:7017/ws` 或 `ws://192.168.50.40:25565/ws`）：按 §5 帧格式发 `auth.login`（测试账号由用户提供，不写进仓库）→ `player.state` → `world.snapshot` → 调 RPC/听 `world.delta`、`world.entities`、`world.mobs`、`player.updated` 等事件 → **最后 `session.close`**。`auth.restore` 需要皮肤站 token。OP 会话可调 `admin.status`、`admin.errorLog`、`admin.auditLog`、`player.setCreative`、`admin.kickSession` 等。
- **浏览器实测**：可用 Playwright MCP 打开 https://mc.huyil.cn/world/ 。进入时默认有 `.entry-portal` 入口遮罩（按钮 `.entry-btn-ghost` 离线预览 / `.entry-btn-primary` 进入世界）；离线预览只读/模拟，测试真实服需登录。账号胶囊 `button.account-pill`；音量试听按钮 `button.scale-val[title="点击试听音效"]`。控制台里可读 `window.__wmpAudio.getDiagnostics()`、`window.__wmpTraffic.stats()`。
- **客户端调试钩子**：`window.__wmpTraffic`（WS 收发包/字节/事件计数）、`window.__wmpAudio`（SoundManager）。
- **线上资源检查**：`curl -I https://mc.huyil.cn/pack/1.21.1/sounds/<path>`、`.../music/<path>` 应 200 且 `audio/ogg`（openresty 已正确识别）；manifest 200 `application/json`。
- **本地构建冒烟**：`npm --workspace @wmp/gateway run test`（gateway 单测）、`npx tsx apps/gateway/src/cli-mcsm-probe.ts`（实例探测，读 .env）、`cli-verify-live.ts`。

## 10. 约定与红线

- **不要动/不要提交另一个会话的文件**：`apps/web/src/main.tsx`（工作区已修改）、`apps/web/src/lib/agent-bridge.ts`（未跟踪）、`apps/web/public/agent.md`（未跟踪）。它们会从工作区被 Vite 打进构建产物，这是现状；`git add` 时按文件名显式添加自己的文件。
- **不要提交** `.env`、任何 API key/token/账号密码、`data/sounds`、`data/music`、`data/cache` 等大文件/缓存；不要把测试账号密码写进文档/日志/提交/最终回复。
- **命名红线**：项目/仓库/文档标题等对外身份统一用 `MC-WebServer`，不要在项目身份、UI、mock 数据或文档标题里写死整合包名，也不要把版本号/加载器名当作项目名或默认 pack 标识（版本/加载器只放运行时配置与适配层）；内部包名/packId 等沿用 `webmodpacks` 技术标识，不要为了品牌名再次重命名已部署协议字段。整合包专属内容只应出现在用户配置（`.env`、桥接 config）或运行时数据里。
- 部署涉及远端服务器与重启实例：属于外部可见/有影响操作，按用户明确要求执行；上传静态包/重启前确认目标路径，不要删除 `pack/1.21.1` 其它资产（web 部署命令只 `rm -rf assets` 于 `index/world/` 下）。
- 修改协议先改 `packages/protocol`（新增字段尽量可选以兼容旧 bridge/web）；RPC 权限分类在 `BridgeDispatcher`（READ_ONLY/AUDITED/admin 需 OP），新增写操作记得纳入审计。
- 客户端 `gameStore.ts` 很大（zustand 单文件）；改状态动作时注意 `player`/`world` 乐观更新与 `res.player` 回填模式。样式集中在 `styles.css`（类名如 `float-win`、`inv-slot`、`drag-over`、`mode-btn`、`nav-btn`）。
- 不要凭空改部署架构（如把生产站改成 Node 网关、引入新服务器）；除非用户明确要求，不要启动替换现有 GUI 的服务。

## 11. 已知问题 / 技术债 / 坑

- `npm run typecheck` 全量因 21 个基线错误失败（见 §6），按文件过滤判断新增错误。
- `packages/assets/src/extract-sounds.ts` 仍缺 `attack.strong`/`glass.break` 正确映射；重跑提取后必须跑 `scripts/patch-vanilla-sounds.mjs`，否则线上这两个音效又静音（前端还有别名回退兜底）。
- AE2 直接兜底依赖反射 AE2 19.2.17 方法/字段名；升级 AE2 可能失效，错误信息会指明阶段。AE2 放置会被目标格内已有实体阻挡（掉落物/生物），这是 AE2 自身碰撞规则。
- 单账号单会话：两个浏览器登录同一账号会互相顶替（每次 `auth.restore` 可能挤掉另一边）；被顶掉的旧标签不会收到提示事件，只会后续 RPC 变 guest。多标签同 guestId 断线清理已做保护。
- 冲压机工作动画依赖每 2 tick flush 的 `world.delta`；若未来改回 0.5 s 采样或把 tracked anim 登记移到快照循环之后，会再次“机器不动”。搅拌器/冲压机 `createRunning` 字段来自桥接反射读取 `PressingBehaviour`/`MechanicalMixerBlockEntity`。
- 生产站静态：任何依赖 `/api/*` 的旧路径在线上 404；音效/音乐已改静态包。新增静态资源记得同时上传云端 `pack/1.21.1/`。
- 重启电脑后 MCSM 实例不自启、WSL 可能失联 LAN 地址（见 §7）。
- `docs/gui-layouts.md` 是 Mekanism/AE2/Flux GUI 坐标规范；改这些 GUI 前先读。

- `apps/web/src/engine/createPartials.generated.ts` 是生成文件；`scripts/` 下两个脚本可重复执行（幂等）。

## 12. 近期提交脉络（便于 `git show`）

- `2351324` 音效立体声总线 + 位置声像定位
- `3f85369` 音效静音三根因/静态包、BGM 播放器、过滤槽拖拽（去掉重复背包网格）、AE2 线缆放置、tracked 动画同步、单账号会话/断线清理
- `369aee8` 合成/拾取满背包预检与验证、站立维度
- `5d47681` 真实裂纹/秒破/连续挖/乐观放置、连锁掉落验证、快捷栏拖回背包清空
- `d437a89` 冲压机转轴、搅拌器内面、工作盆容器+过滤并排
- `69639bc` Create 内表面/动力旋转/过滤 GUI/JEI Create 配方
- `142759d` 账号菜单与控制面板、状态 HUD、相机重定位、区块增量重网格、鱼/水生生物
- `7635051` WS 流量统计；`ad1a7ca` 击退/生物平滑；`b306dcd` 羊/实体同步

## 13. Mekanism GUI / 材质交接（2027-01-01）

- 完整状态与后续清单见 [docs/mekanism-gui-handoff.md](./docs/mekanism-gui-handoff.md)。
- 已提交：`8ea687d` 检查点（此前工作区改动，版本 `0.10.0`）、`b0b5c9e` Mekanism 控制面板、`4ac5cea` 传输类型标签修正、`8d08cb5` 风车/涡轮动画追踪与转子网格跳过。
- 当前 Web `0.13.0` 已部署；后端 `mek_side_config/mek_auto_eject/mek_redstone_mode/mek_upgrade_install/mek_upgrade_uninstall/mek_side_clear_all` 已在真实冶金灌注机实测；风车/涡轮 `world.inspect` 已返回 `mekWind/mekTurbine` 数据。
- 已完成 atlas 重新提取并上传（含 `mekanismgenerators:render/wind_generator`、`render/turbine`）；风车/涡轮 `world.inspect` 已返回 `mekWind/mekTurbine` 数据。待完成：浏览器画面/逐项 UI 回归、真实多方块/工厂动作验证、更多机器布局逐台核对。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

## 14. 直连证书失败确认弹窗

- 云服务器自定义 CA 签发服务已撤回：`wmp-tls-issuer` 服务/脚本/CA 私钥/缓存已从云服务器删除，`proxy/app.conf` 恢复为原 `/_internal/tls-sync` 静态 bundle alias。
- Web 端新增 `DirectTlsConfirmModal`：当直连 HTTPS/WSS 目标连续连接失败（attempt≥2）时弹出确认框，说明浏览器会拦截过期/无效证书，提供「打开目标页面确认证书」「我已确认，重试连接」「返回入口」。浏览器不允许网页绕过证书校验，需在目标页证书警告中手动确认后重试。
