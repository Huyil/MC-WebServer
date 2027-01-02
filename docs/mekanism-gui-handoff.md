# Mekanism GUI / 材质修复交接（已推进状态）

> 状态时间：2027-01-01。检查点 `8ea687d` 之后，Mekanism 前端面板与动画链路已继续推进并分别提交：
> - `b0b5c9e` feat(mekanism): add machine control panel for upgrades, side config, factory sorting and multiblocks
> - `4ac5cea` fix(mekanism): label plural transmission types in side config UI
> - `8d08cb5` fix(mekanism): track generator animation state and skip turbine rotor voxel mesh
>
> 当前 Web 版本 `0.25.0`，已部署 `index-BS4oZtYS.js` / `index-85tZcDp6.css`，浏览器入口显示 `v0.25.0`。

## 当前可启动性

- `mods/bridge`：`gradle build --no-daemon` 成功。
- `apps/web`：`npm --workspace @wmp/web run build` 成功（Vite 147 modules）；`typecheck` 仅剩仓库原有 4 条基线错误（`Ae2Inscriber3D.ts` 1 条、`WorldCanvas.tsx` 2 条、`base-url.ts` 1 条）。
- `packages/assets`：`typecheck` 通过。
- 线上桥接 jar 已更新到含 Mekanism 动作/动画追踪的版本；线上页面可打开并显示 `v0.13.0`。

## 已完成部分

### 1. 资源提取（`packages/assets/src/extract.ts`）
- `PRIORITY_NAMESPACES` 加入 `mekanismgenerators`。
- 允许并读取 `assets/mekanismgenerators/render/{wind_generator,turbine}.png` 到 `blockTextures`，键为 `mekanismgenerators:render/wind_generator`、`mekanismgenerators:render/turbine`。
- **已完成提取与上传**：在 `packages/assets` 目录下执行 `npx tsx src/extract.ts --source .../ATM10SKY --pack webmodpacks` 成功（41848 tiles / 67786 block-faces / 20759 block-models / 75239 zh_cn）；`atlas-v2.json` 已包含 `mekanismgenerators:render/wind_generator`（u=0.046875,v=0.164948,w=0.015625,h=0.041237）与 `mekanismgenerators:render/turbine`（u=0.287109,v=0.891753,w=0.001953,h=0.005155）。已上传到云端 `.../pack/1.21.1/`，HTTP 200 且校验和与本地一致。`block-faces.json` 校验和与旧版一致，无需重传；`block-models.json` 云端原本不存在，未上传。

### 2. 体素网格修复（`apps/web/src/engine/VoxelMesher.ts`）
- 超大模型（如 `mekanism:digital_miner`、`advanced_solar_generator`）只有旋转后所有顶点都在 `[-0.05,16.05]` 内时才参与邻接面剔除，避免超界模型缺面。
- `mekanismgenerators:wind_generator` 与 `mekanismgenerators:turbine_rotor` 都跳过普通体素网格，改由专用 3D 实例渲染，避免叠加。

### 3. 3D 渲染器（`apps/web/src/engine/MekanismMachine3D.ts`）
- `MekanismWindGeneratorInstance`：按 Mekanism 10.7.19.85 `ModelWindGenerator` 的 21 个 ModelPart 盒子建模（13 静态 + 8 转子叶片），标准盒子 UV 展开；贴图键 `mekanismgenerators:render/wind_generator`（128×128），无贴图回退纯色；按 `facing` 旋转，`active`/`speedRatio` 驱动旋转。
- `MekanismTurbineRotorInstance`：按 `blades`（0–2 组）与 `hIndex` 动态生成叶片网格，`rotating` 时旋转；贴图键 `mekanismgenerators:render/turbine`，回退纯色。
- 均实现 `tick(dt)` / `dispose()`。

### 4. WorldCanvas 接线
- 新增 `mekMachineGroup` / `mekMachineInstances`，扫描调色板中的 `mekanismgenerators:wind_generator`、`mekanismgenerators:turbine_rotor`，读取 `blockEntities[key].extra.mekWind/mekTurbine` 创建/更新实例。
- 帧循环 `mm.tick(animStep)`；场景卸载 `dispose()` 并清空；方块消失时清理实例。

### 5. 桥接器方块实体摘要与动画追踪（`WorldBridgeService.java`）
- 新增 `isMekGeneratorAnim` / `buildMekGeneratorExtra`：
  - `TileEntityWindGenerator` → `extra.mekWind = {active, speedRatio}`（`getActive` / `getHeightSpeedRatio`）。
  - `TileEntityTurbineRotor` → `extra.mekTurbine = {blades, hIndex, rotating}`（`getBlades` 回退字段 `blades`、`getHIndex`、`getRotation`）。
- 风车/涡轮登记进 `trackedAnimBeStates`；`computeTrackedAnimKey` 输出 `mekw|active|speedRatio` / `mekt|blades|hIndex|rotating`；刷新循环每 2 tick 检查并推送 `world.delta`，运行中状态变化可实时刷新。

### 6. 桥接器 Mekanism GUI 数据与动作（`ContainerBridgeService.java`）
- `getMekMultiblockData`：识别 `TileEntityMultiblock` / `TileEntityStructuralMultiblock`，仅成型返回。
- `mekanismBlockHasGui`：按 `AttributeGui`、`hasGui()`、多方块成型状态严格判断。
- `buildMenuState` 下发 `mekConfig`（facing、各 TransmissionType 六面配置/支持模式/自动输出/严格输入/输出颜色）、`mekFactory`（tier/type/sorting/各列进度）、`mekRedstone`、`mekMultiblock`（类型/尺寸/统计/控件）。
- `menu.action` 动作：`dump_chemical`、`mek_side_config`（next/prev/clear/set）、`mek_side_clear_all`、`mek_auto_eject`、`mek_strict_input`、`mek_auto_sort`、`mek_redstone_mode`、`mek_upgrade_install`、`mek_upgrade_uninstall`、`mek_fission_activate`、`mek_fission_scram`、`mek_fission_burn_delta`、`mek_turbine_dump_mode`、`mek_tank_edit_mode`。

### 7. 协议（`packages/protocol/src/world.ts`）
- 新增 `MekRelativeSide`、`MekSideConfigTransmission`、`MekConfigState`、`MekFactoryState`、`MekRedstoneState`、`MekMultiblockState`，挂到 `MachineMenuState`。

### 8. 前端 Mekanism 控制面板（`apps/web/src/components/MekMachineTools.tsx`）
- 原版样式（overlay）：按 Mekanism JAR 原生资源与反编译坐标实现标签：左侧 `configuration.png`（接口配置）、`transporter_config.png`（输出配置）、工厂 `sorting.png`（自动均分，直接切换）；右侧 `upgrade.png`（升级页面）与 `redstone_control_*.png`（循环红石）。标签底图使用 `holder_left.png`/`holder_right.png` 着色；为适配 Web 紧凑机器 GUI（约 176×80，无内置背包）缩放为 22×22、图标 16×16（原生为 26×26/18×18）。
- 窗口 chrome：`VanillaWindow` 的缩放滑条与关闭按钮移至窗口左上角外侧（`left:0;top:-24px`），去掉胶囊背景/边框/阴影/backdrop；关闭按钮去边框与圆角，仅保留 ×。
- 按钮提示统一：`ItemTooltip` 新增 `showTextTooltip` 纯文本模式，复用物品 tooltip 的 `.mc-tooltip` 外观；`MekMachineTools` 的标签/内联按钮/接口/升级/多方块按钮、`MachineModal` 的 dump 按钮、`VanillaWindow` 的滑条与关闭按钮均改用该自定义提示，不再出现浏览器原生 `title` 小黄框。原生标签通过 `useHoverTooltip` 在标题/提示行变化时重新调用 `showTextTooltip`，红石模式点击切换后提示实时更新为“高电平/低电平/忽略”。
- 框架样式（inline）：弹窗顶部工具条 + 内嵌页面。
- 升级页面：逐项显示图标、已装/上限、背包数量，`−/+` 单个安装/卸下、全部安装、全部卸下（`mek_upgrade_install`/`mek_upgrade_uninstall`）。
- 接口配置页面：按 `mekConfig.transmissions` 分标签（物品/能量/流体/化学品/热量；已兼容后端复数 `items`/`chemicals`/`fluids`），六面按钮显示模式（无/输入/输出/输入输出）并点击循环，自动输出、严格输入、全部清空。
- 工厂页面：自动均分开关（`mek_auto_sort`）+ 各列进度条。
- 红石：按钮循环 `mek_redstone_mode`，显示忽略/高电平/低电平/脉冲。
- 多方块页面：结构类型/尺寸、统计项（按 tone 着色）、控制按钮（裂变启停/燃耗 ±1、涡轮排气、蒸发塔模式等），燃耗发送 `delta` 数值。
- `gameStore.machineAction` 支持任意附加参数并返回 `boolean` 成功状态。

### 9. 线上后端动作实测（测试台冶金灌注机 4120,110,4114）
- `menu.state` 返回 `mekConfig`（transmissions 为 `items`/`chemicals`/`energy`）、`mekRedstone`（disabled/high/low）、`upgrades`（speed/energy/muffling 等 supported 标记）。
- `mek_side_config {transmission:"items",side:"front",direction:"next"}`：front `none → input`。
- `mek_auto_eject {transmission:"items"}`：`canEject=true` 时 `ejecting` 切换。
- `mek_redstone_mode`：`disabled → high`；已恢复 `disabled`。
- `mek_upgrade_install`：安装 1 个 `mekanism:upgrade_speed`（0→1）；`mek_upgrade_uninstall`：退回（1→0）。
- `mek_side_clear_all`：items 六面恢复 `none`；测试后已恢复默认（redstone disabled、ejecting false、front none）。

## 尚未完成 / 后续继续清单

1. **风车/涡轮画面回归**：atlas 已上传且线上 JSON 含两个键；需在浏览器登录测试账号、把视角移到测试台风车/涡轮处，确认贴图 UV、朝向、转子高度与转速动画正常（如贴图错位再调 `MekanismMachine3D.ts` 的 UV/变换）。
2. **前端 UI 浏览器回归**：已通过构建、类型检查（除基线 4 条）、线上 bundle 含 `v0.13.0` 与面板字符串，并打开线上页面确认版本；但尚未登录测试账号在浏览器逐项点击升级/接口/均分/多方块页面，需在桌面与手机竖屏各回归一次，检查弹层尺寸/遮挡。
3. **多方块 UI 实机未测试**：热力蒸馏/裂变/聚变/SPS/锅炉/涡轮/矩阵的 `readMekMultiblock` 反射方法名、字段名、单位换算（J→FE /2.5）与动作调用只经过编译/静态核对，需在真实成型多方块逐一验证；未成型 `hasRealGui=false` 是否符合预期也要确认。
4. **工厂与多方块动作未实测**：`mek_auto_sort` 需真实工厂；`mek_fission_activate/scram/burn_delta`、`mek_turbine_dump_mode`、`mek_tank_edit_mode` 需真实成型多方块。
5. **更多 Mekanism 机器逐台核对**：`guiLayouts.ts` 仍主要覆盖已建模的少数机器；原版/框架 UI 的槽位、能量条、化学品/流体条、升级按钮位置需按 `docs/gui-layouts.md` 与 MC 百科逐台核对（多方块界面、工厂各等级、化学灌注机/加压反应室等）。
6. **风车/涡轮实机渲染验证**：3D 渲染器与 tracked 动画已接线并编译，但尚未在游戏内放置风车/涡轮确认贴图、朝向、转子高度与动画速度；等 atlas 上传后验证。
7. **原有基线类型错误**：`Ae2Inscriber3D.ts`、`WorldCanvas.tsx` 2 处 RPC 参数类型、`base-url.ts` 的 `import.meta.env` 仍待单独清理（非本轮引入）。

## 建议下一步

先完成 atlas 上传并放置风车/涡轮验证贴图与动画；然后在真实成型多方块（如裂变堆或涡轮）验证 `mekMultiblock` 统计/按钮；最后做桌面/手机浏览器 UI 回归。

## 小地图相机（2027-01-01）

- `WorldCanvas` 节流发布 `liveCamera`（orbit：goalTarget + `-sin(theta),-cos(theta)`；firstPerson：玩家位置 + yaw）；`MinimapPanel` 渲染金色相机圆点、半透明视野锥与方向箭头，并新增 `◎` 锁定按钮/全屏「锁定相机」按钮；锁定时小地图中心取相机所在区块，清空并禁用平移，状态保存在 `localStorage` 的 `wmp_minimap_lock_camera_v1`。

## 纵向裁剪已撤回（2027-01-01）

- 实测纵向 renderBand 裁剪与按高度重新取快照会导致地图局部缺失/破碎，已全部撤回：`VoxelMesher`/`WorldChunkMeshSync` 恢复完整快照网格化，`WorldCanvas` 不再按 Y 裁剪或发送 heightBand，地下实体过滤同步移除；由 WebGL 视锥/深度裁剪处理不可见区域。

## 直连证书确认弹窗（2027-01-01）

- 云服务器自定义 CA 签发服务已完全撤回，恢复原静态 TLS bundle。
- `DirectTlsConfirmModal` 在直连 HTTPS/WSS 连续失败（attempt≥2）时弹出目标服务器证书确认框，提供打开目标页面确认证书、重试连接、返回入口；浏览器仍会执行自身证书校验，网页无法绕过。
