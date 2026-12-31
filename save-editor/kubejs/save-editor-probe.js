// save-editor-probe.js — 存档编辑器用的只读探针
//
// 安装位置：<实例目录>/kubejs/server_scripts/save-editor-probe.js
// 装完需要一次 /reload（新增命令要重建命令树；之后每次调用都即时生效）。
//
// 用法：/seprobe <x> <y> <z>
// 输出：控制台一行 [SE]{json}，含方块 id、properties、方块实体 NBT（普通方块为 null）
//
// 注意：整个脚本包在 IIFE 里——KubeJS 的 Rhino 在 /reload 时复用脚本作用域，
// 顶层的 const/let 会在第二次加载时报 "redeclaration of var"。

;(function () {
  const seProbeIntClass = Java.loadClass('java.lang.Integer')

  ServerEvents.commandRegistry(function (event) {
    const Commands = event.commands
    const Arguments = event.arguments

    function seProbeRespond(payload) {
      console.info('[SE]' + JSON.stringify(payload))
    }

    function seProbeRun(ctx) {
      var sePx = 0
      var sePy = 0
      var sePz = 0
      try {
        sePx = ctx.getArgument('x', seProbeIntClass)
        sePy = ctx.getArgument('y', seProbeIntClass)
        sePz = ctx.getArgument('z', seProbeIntClass)
        var seBlk = ctx.source.level.getBlock(sePx, sePy, sePz)
        var seBe = seBlk.blockEntity
        seProbeRespond({
          x: sePx,
          y: sePy,
          z: sePz,
          id: String(seBlk.id),
          properties: seBlk.properties || null,
          nbt: seBe ? String(seBe.nbt) : null,
        })
      } catch (seErr) {
        seProbeRespond({ x: sePx, y: sePy, z: sePz, error: String(seErr) })
      }
      return 1
    }

    event.register(
      Commands.literal('seprobe')
        .requires(function (src) {
          return src.hasPermission(2)
        })
        .then(
          Commands.argument('x', Arguments.INTEGER.create(event)).then(
            Commands.argument('y', Arguments.INTEGER.create(event)).then(
              Commands.argument('z', Arguments.INTEGER.create(event)).executes(seProbeRun)
            )
          )
        )
    )
  })
})()
