# NBT 编辑器设计与调研

> 目标：做 `/ftblibrary nbtedit` 的 Web 版，并修掉原版已知缺口。
> 调研对象：FTB Library `1.20.1/dev`、NBT Studio、NBTExplorer、Minecraft Wiki NBT 规范。

## 1. FTB 原版做了什么（源码结论）

核心文件 `common/src/main/java/dev/ftb/mods/ftblibrary/nbtedit/NBTEditorScreen.java`（928 行）：

- **布局**：三栏（顶栏 20px 工具按钮 / 树面板 / 底栏 Accept·Cancel），初始只展开一层。
- **树**：单列扁平、每层缩进 10px、行高 10px，`key: value` 同行输出；类型靠 8×8 图标 + 键色（Compound 绿、List 金、标量灰）。
- **编辑**：右键/双击弹 `EditStringConfigOverlay`；数字走 `IntConfig`/`LongConfig`/`DoubleConfig`，**逐字符校验**（`TextBox.insertText` 只在整串合法时接受）。
- **新建**：Compound 弹窗输键名（正则 `^.+$`，**不查重名**）；List/数组键名硬编码 `-1` 追加。
- **保存**：关闭时把**整棵 compound** 回传服务端 → `blockEntity.load(tag)` / `entity.load(tag)`；block 的 `x/y/z/id` 在命令侧被摘掉、写回时强制覆盖。
- **闸门**：`NBTUtils.getSizeInBytes >= 30000` 时只打日志、**不发包、不提示**（`EditNBTPacket.java:41-45`）。

明确的缺口：无撤销/无粘贴/无搜索/无类型转换；**LongArray 完全不可编辑也加不出来**；删除无确认；空 List 不能指定元素类型；重名静默覆盖；30KB 上限静默丢数据。

## 2. 我们采用的模型

### 2.1 三种表示

| 层 | 表示 | 位置 |
|---|---|---|
| 磁盘 | Anvil chunk（zlib） | `server/anvil/region.ts` |
| 内存（权威） | **typed AST**：`{type:'byte', value}` / `Map` 保序 compound / `bigint` long | `server/nbt/tags.ts` |
| 传输（前端） | **JTag**：`{t:'byte', v:1}`、compound 用 `[key, value][]` 保序 | `server/nbt/json.ts` + `web/src/components/nbt/jtag.ts` |

为什么不用「普通 JS 对象」：

- `byte/short/int/float` 会全部退化成 `number`，写回时类型就丢了；
- compound 的 `Map` 经 `JSON.stringify` 会变成 `{}`，顺序也没了（而顺序决定字节）；
- `long` 是 `bigint`，`JSON.stringify` 直接抛错；
- `NaN` / `Infinity` 会被 JSON 变成 `null`，`-0` 会变成 `0`。

JTag 的规避方式：`long` 用十进制字符串；`float/double` 的非有限值与 `-0.0` 也用字符串（`"NaN"`、`"Infinity"`、`"-0.0"`），其余用数字。测试 `tests/nbt-json.test.ts` 会断言 JSON 里**不出现 `null`**。

### 2.2 树只改「可编辑子树」

- 容器：除 `x`/`y`/`z`/`id`（实体是 `Pos`/`UUID`/`id`）外的全部字段 → 可编辑；保护字段**显示但只读**，写回时服务端比对原值，不一致直接 400。
- 物品：`tag`（1.20.1）或 `components`（1.20.5）整棵可编辑。
- 服务端二次校验：`Items` 必须是 compound 列表且每项有 `id` + `Slot/Count`（或 `slot/count`），否则拒绝。

这与 FTB「把坐标从树里删掉」不同：用户看得到字段、知道为什么不能改。

### 2.3 草稿 → 提交

浏览器里改树会产生大量中间状态（改类型、加字段、重命名）。直接每次按键 POST 会：

1. 打爆服务端（每个 chunk 解析 + 序列化）；
2. 污染撤销栈（一次编辑变成十几步）。

所以 `NbtTreePanel` 维护本地草稿 + 草稿级撤销栈，点「应用树改动」才提交一次；服务端 `EditSession` 再记一条存档级历史。两层历史互不干扰。

## 3. 逐类型规则

| 类型 | 控件 | 校验 | 显示 |
|---|---|---|---|
| Byte/Short/Int | 数字输入 | 范围 `-128..127` / `-32768..32767` / int32；只收整数 | 值 + 灰 `b/s` 后缀 |
| Long | 文本 | 正则十进制 + `BigInt.asIntN(64)`，超出范围报错；**不经过 Number** | 完整十进制 + `L` |
| Float/Double | 文本 | 支持 `NaN` / `Infinity` / `-Infinity` / `-0.0` / 科学计数；溢出报错 | 原样 + `f/d` |
| String | 单行 | 原样（含空串），不做转义过滤 | 原值 |
| Compound | 只读计数 + `＋` | 新键名弹窗、查重 | `n 项` |
| List | 元素类型下拉 + 计数 | 空表可选类型；改类型 = 逐个转换，失败则整体不改 | `元素 <type> · n 项` |
| ByteArray/IntArray/LongArray | 单行逗号文本 | 逐元素范围校验，任一越界整体不改 | `×n` |

删除 `id` / `Items` / `Count` / `Slot` / `tag` 这类字段会弹确认——它们决定游戏能否识别物品/容器。

## 4. 快捷键

| 键 | 行为 |
|---|---|
| `Ctrl+C` / `Ctrl+V` | 复制选中节点为 SNBT / 粘贴为子项或替换 |
| `Delete` | 删除选中节点（危险字段二次确认） |
| `Space` | 折叠/展开选中节点 |
| `Ctrl+F` | 聚焦过滤框 |
| `Esc` | 取消选中 |
| `Ctrl+Z` / `Ctrl+Shift+Z` | 草稿级撤销/重做（焦点在树面板内） |

输入框内不拦截上述按键（保留原生文本行为），与 Edge 的 `Ctrl+D/F` 冲突也在作用域上避开了。

## 5. 没做的（以及为什么）

- **虚拟滚动**：容器子树通常只有几十到几百个节点；我们限制了单个容器一次最多渲染 400 个子行，超出显示「还有 N 项未渲染」。真要做 10 万节点需要扁平化 + 虚拟列表，属于 P3。
- **拖拽排序**：NBT 的 List 顺序有语义（如 `Items` 顺序无关，但 `block_entities` 无关紧要），拖拽收益低、误操作成本高。
- **多选/批量**：先把单点编辑做扎实。
- **只读原因卡/高级模式**：目前只读字段统一由服务端固定，没有「解锁」入口——避免一个开关把整类保护失效。

## 6. 参考

- [FTB Library NBTEditorScreen (1.20.1/dev)](https://github.com/FTBTeam/FTB-Library/blob/1.20.1/dev/common/src/main/java/dev/ftb/mods/ftblibrary/nbtedit/NBTEditorScreen.java)
- [FTB Library 文档：NBT Editor](https://docs.feed-the-beast.com/mod-docs/mods/suite/Library/#nbt-editor)
- [NBT Studio](https://github.com/tryashtar/nbt-studio)（undo/redo、异步搜索、十六进制编辑器）
- [NBTExplorer](https://github.com/jaquadro/NBTExplorer)（树 + 模态编辑）
- [Minecraft Wiki: NBT format](https://minecraft.wiki/w/NBT_format)（类型范围、512 层深度、空列表）
- [Minecraft Wiki: Chunk format](https://minecraft.wiki/w/Chunk_format)（`Status`、打包数组）
- [MDN: Number.MAX_SAFE_INTEGER](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/MAX_SAFE_INTEGER)
- [MDN: JSON.stringify](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify)（`NaN`/`Infinity` → `null`）
