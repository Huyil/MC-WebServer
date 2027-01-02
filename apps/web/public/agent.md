# Web Modpacks — Agent 接入说明

这个页面给 AI 智能体提供了一份**文本优先**的状态和操作接口，智能体不需要读截图就能知道玩家位置、准星目标方块、背包和面板状态。

## 鉴权（重要）

- **在线服务器（mc.huyil.cn:7017 等真服）需要鉴权**：通过页面的 `gatewayClient` 自动携带 guest 头/会话 cookie；未登录是**观察者只读**，只能读不能改。
- 要执行 `breakBlock` / `placeBlock` / `useBlock` 等写操作，必须先在页面右上角**登录皮肤站账号**（`auth.loggedIn === true`）。
- **只有本地离线预览模式（Mock / BRIDGE_MODE=mock）不需要鉴权**。
- 因此请用 `browser_evaluate` 在**已加载页面的上下文**里调用 `window.__mcAgent`（继承页面会话），不要用外部 curl 裸调 `/api/rpc`。

## window.__mcAgent

在页面控制台 / `browser_evaluate` 里：

```js
await window.__mcAgent.getState()                 // 当前状态（JSON）
window.__mcAgent.help()                           // 接口说明
window.__mcAgent.getBlock(28, 78, 26)             // { x, y, z, id } | null（本地世界快照）
window.__mcAgent.findBlocks({ center:{x:28,y:78,z:32}, radius:6, ids:['stripped_dark_oak_log'], limit:20 })
await window.__mcAgent.inspect(28, 78, 26)        // JadeInspectResult | null（服务器 world.inspect）
await window.__mcAgent.breakBlock(28, 78, 26)     // 需要登录；返回被破坏坐标数组
await window.__mcAgent.placeBlock(28, 78, 26, 'up')
await window.__mcAgent.useBlock(28, 78, 26, 'up', false)
await window.__mcAgent.teleport(28, 32)
await window.__mcAgent.selectHotbar(0)
window.__mcAgent.togglePanel('workbenchDock', true)
await window.__mcAgent.enterWorld()               // 进入世界（可传服务器地址）
await window.__mcAgent.refresh()
```

`getState()` 返回的字段：

- `connected` / `enteredWorld` / `loading` / `error`
- `server`: `active`、`mode`、`packName`、`mcVersion`、`loaderVersion`、`tps`、`mspt`、`bridgeConnected`、`authMode`
- `auth`: `loggedIn`、`name`、`uuid`、`spectator`、`onlineMode`
- `player`: `name`、`uuid`、`position {x,y,z}`、`dimension`、`mode`、`selectedHotbar`、`hotbar`、`inventory`、`creative`、`spectator`、`xpLevel`
- `hoverPos`: 当前准星指向的方块坐标
- `jade`: 最近一次 inspect 的方块信息（`block`、`name`、`nameZh`、`modId`、`hardness`、`harvestTool`、`canHarvest`、`destroyTicks`、`blockEntity`）
- `world`: `dimension`、`origin`、`size [x,y,z]`、`revision`、`worldVersion`、`droppedItems`、`mobs`
- `ui`: `panels`（各面板开关）、`activeMachine`、`openMachines`、`chatOpen`
- `camera`: `{ x, z, dimension }`
- `toasts`: 最近 5 条提示（例如观察者只读提示）

## DOM

页面上有一个视觉隐藏的 `<div id="agent-state" role="status" aria-live="polite">`，内容是同一份 `getState()` JSON（节流 250ms 更新）。可以直接：

```js
JSON.parse(document.querySelector('#agent-state').textContent)
```

`browser_snapshot` 也能看到它（无障碍树里带 aria-live），不需要截图。

## 建议的智能体用法

1. 先 `JSON.parse(document.querySelector('#agent-state').textContent)` 或 `window.__mcAgent.getState()` 看状态；
2. 用 `findBlocks` / `getBlock` / `inspect` 做文本决策；
3. 用 `breakBlock` / `placeBlock` / `useBlock` 等动作；
4. 只有需要看 3D 画面时才 `browser_take_screenshot`。
