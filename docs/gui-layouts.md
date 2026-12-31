# GUI layout specs — Mekanism, AE2 ME Terminal, FluxNetworks

Research notes for rendering authentic Minecraft-style GUIs in the web client.
Target runtime: generic MC 1.21.1 / NeoForge (research verified against the current modded test server).

Sources (verified):

| Mod | Jar in mods/ | Source used |
|---|---|---|
| Mekanism | `Mekanism-1.21.1-10.7.19.85.jar` | GitHub `mekanism/Mekanism` tag `v1.21.1-10.7.19.85` (exact) |
| AE2 | `appliedenergistics2-19.2.17.jar` | GitHub `AppliedEnergistics/Applied-Energistics-2` tag `neoforge/v19.2.17` (exact) |
| FluxNetworks | `FluxNetworks-1.21.1-8.0.0.jar` | GitHub `SonarSonic/Flux-Networks` branch `1.21` (8.1.0-SNAPSHOT; constants/coords checked against the 8.0.0 class files, textures md5-identical) |

All coordinates below are **logical GUI pixels relative to the GUI panel top-left**
(`leftPos`/`topPos` in vanilla = `(windowW - imageWidth)/2`, `(windowH - imageHeight)/2`).
Two slot conventions are used everywhere in MC:

* **item (x,y)** = vanilla `Slot.x/y` → top-left of the 16×16 item icon.
* **cell (x,y)** = `item - 1` → top-left of the 18×18 slot background.

Textures are in the pack index at `data/packs/webmodpacks/index/gui/<namespace>/<resource path>`
(mirrors `assets/<namespace>/<path>`).

---

## 0. Vanilla fallback (176×166)

| Item | Value |
|---|---|
| GUI size | 176 × 166 (`imageWidth`, `imageHeight` defaults) |
| Title text | (8, 6) |
| Player inventory label | (8, imageHeight − 94) = (8, 72) |
| Player main inventory (3×9) | item (8 + 18·col, 84 + 18·row) → cell (7 + 18·col, 83 + 18·row) |
| Hotbar (1×9) | item (8 + 18·col, 142) → cell (7 + 18·col, 141) |
| Slot background sprite | `minecraft:textures/gui/sprites/container/slot.png` (18×18), drawn at cell coords |
| Container textures | `generic_54.png` (176×222), `furnace.png` (176×166), `dispenser.png` (176×166), `hopper.png` (176×133) |
| Text color | #404040 |

Use this only for containers with no mod-specific layout.

---

## 1. Mekanism

### 1.1 Textures & composition

All Mekanism GUI assets live under **`mekanism:gui/...`** (not `textures/gui`).
`MekanismUtils.ResourceType`: `gui`, `gui/bar`, `gui/gauge`, `gui/progress`, `gui/slot`, `gui/tabs`, `gui/button`.

Composition order (bottom → top):

1. **Panel** `mekanism:gui/base.png` (256×256), drawn over the full GUI rect `(leftPos, topPos, imageWidth, imageHeight)`.
   Nine-slice with **4 px** corner slices (`texSideWidth=4, texSideHeight=4`); the interior region of
   base.png `(4,4)–(252,252)` (248×248) is **tiled, center-aligned** (`blitRepeating` + `slices()`).
   The texture is flat: 1 px `#000000` outer, 2 px `#FFFFFF`, fill `#BEBEBE` (so the tiling is trivial;
   only the 4×4 corners are special).
2. **Slot backgrounds** — one 18×18 texture per slot at `(slot.x − 1, slot.y − 1)`
   (`mekanism:gui/slot/<type>.png`). Type is chosen per slot:
   * `ISideConfiguration` tiles (all configurable machines): from the *currently selected side's* `DataType`
     → `INPUT/INPUT_1`=`input.png`, `INPUT_2`=`input_2.png`, `OUTPUT/OUTPUT_1`=`output.png`,
     `OUTPUT_2`=`output_2.png`, `ENERGY`=`power.png`, `EXTRA`=`extra.png`, else `normal.png`.
     This means slot frame colors are dynamic (side-config dependent).
   * non-configurable: `POWER`=`power.png`, everything else=`normal.png`.
   * Player inventory slots always use `normal.png`.
   Slot textures: 18×18, gray inner `#8B8B8B` with a 1 px colored frame:
   normal = gray bevel, input = brown/red, output = blue, power = green, extra = olive, input_2 = orange,
   output_2 = teal. Special: `output_wide.png` 42×26, `output_large.png` 36×54 (drawn as overlays).
3. **Elements** (progress arrows, bars, gauges, tabs, side holders) — see 1.5.
4. **Text** (title, inventory label, count overlays).

No vanilla container background is drawn by Mekanism.

### 1.2 GUI size & labels

Defaults from vanilla `AbstractContainerScreen`: `imageWidth=176`, `imageHeight=166`,
`titleLabelY=6`, `inventoryLabelY=imageHeight−94`, `inventoryLabelX=8`.
Overrides:

| Screen | Size | titleLabelY | inventoryLabelY | inventoryLabelX |
|---|---|---|---|---|
| All ordinary machines | 176×166 | 6 | 72 | 8 |
| Chemical Infuser | 176×166 | 5 | 74 | 8 |
| Factory (smelting/enriching/crushing) | 176×166 | 4 | 75 | 8 |
| Factory (injecting/compressing/purifying) | 176×177 | 4 | 85 | 8 |
| Factory (sawing) | 176×187 | 4 | 95 | 8 |
| Factory, Ultimate tier | width **210** | 4 | same as above | **26** |
| Energy Cube / Fluid Tank | 176×166 | 6 | 72 | 8 |

### 1.3 Player inventory (container-defined)

`MekanismContainer`: `getInventoryXOffset()=8`, `getInventoryYOffset()=84`, hotbar at `yOffset+58`.

* main: item `(8 + 18·col, 84 + 18·row)`, row 0..2 → cell `(7 + 18·col, 83 + 18·row)`
* hotbar: item `(8 + 18·col, 142)` → cell `(7 + 18·col, 141)`

`FactoryContainer` overrides: `xOffset = 26` for Ultimate tier else 8;
`yOffset = 95` (secondary-resource factory), `105` (sawing factory), else `85`.
So factories: main item `(xOff + 18·col, yOff + 18·row)`, hotbar `(xOff + 18·col, yOff + 58)`.

### 1.4 Machine slot tables

Slot cells = item − 1; both listed where it matters. "type" = suggested slot texture when no side-config data is known.

**Enrichment Chamber, Crusher, Energized Smelter** — `GuiElectricMachine` / `TileEntityElectricMachine`

| Slot | item | cell | type |
|---|---|---|---|
| input | (64, 17) | (63, 16) | input |
| output | (116, 35) | (115, 34) | output |
| energy (charge item) | (64, 53) | (63, 52) | power |

Elements: up arrow `mekanism:gui/up_arrow.png` at (68, 38) 8×10 · progress `BAR` at (86, 38) 25×9 ·
vertical power bar at (164, 16) → element 6×54, inner fill rect (165, 17, 4, 52) ·
energy tab (26×26) at (−26, 137).

**Chemical Injection Chamber, Osmium Compressor, Purification Chamber** — `GuiAdvancedElectricMachine`

| Slot | item | cell | type |
|---|---|---|---|
| input | (64, 17) | (63, 16) | input |
| secondary (chemical item) | (64, 53) | (63, 52) | extra |
| output | (116, 35) | (115, 34) | output |
| energy item | (39, 35) | (38, 34) | power |

Elements: progress `BAR` (86, 38) 25×9 · chemical bar at (68, 36) w=6 h=12 vertical → element 8×14,
inner (69, 37, 6, 12) · vertical power bar (164, 16) 4×52.

**Metallurgic Infuser** — `GuiMetallurgicInfuser`

| Slot | item | cell | type |
|---|---|---|---|
| infusion (chemical item) | (17, 35) | (16, 34) | extra |
| input | (51, 43) | (50, 42) | input |
| output | (109, 43) | (108, 42) | output |
| energy item | (143, 35) | (142, 34) | power |

Elements: vertical power bar (164, 15) 4×52 → element 6×54, inner (165, 16, 4, 52) ·
progress `RIGHT` at (72, 47) 32×8 · chemical bar at (7, 15) w=4 h=52 vertical → element 6×54,
inner (8, 16, 4, 52) · dump button `mekanism:gui/dump.png` at (16, 59) 21×10.

**Chemical Infuser** — `GuiChemicalInfuser`

| Slot | item | cell | type |
|---|---|---|---|
| left input (chemical item) | (6, 56) | (5, 55) | input |
| right input (chemical item) | (154, 56) | (153, 55) | input_2 |
| center output (chemical item) | (80, 65) | (79, 64) | output |
| energy item | (154, 14) | (153, 13) | power |

Elements: chemical gauges `STANDARD` (16×58 content, element 18×60) at (25, 13), (79, 4), (133, 13)
(inner content rects (26, 14, 16, 58), (80, 5, 16, 58), (134, 14, 16, 58)) ·
horizontal power bar at (115, 75) 52×4 → element 54×6, inner (116, 76, 52, 4) ·
progress `SMALL_RIGHT` (47, 39) 28×8 and `SMALL_LEFT` (101, 39) 28×8 (fills from the right).

**Combiner** — `GuiCombiner`

| Slot | item | cell | type |
|---|---|---|---|
| main input | (64, 17) | (63, 16) | input |
| extra input | (64, 53) | (63, 52) | input |
| output | (116, 35) | (115, 34) | output |
| energy item | (39, 35) | (38, 34) | power |

Elements: up arrow (68, 38) 8×10 · progress `BAR` (86, 38) · vertical power bar (164, 15) 4×52.

**Precision Sawmill** — `GuiPrecisionSawmill`

| Slot | item | cell | type |
|---|---|---|---|
| input | (56, 17) | (55, 16) | input |
| output | (116, 35) | (115, 34) | output |
| secondary output | (132, 35) | (131, 34) | output |
| energy item | (56, 53) | (55, 52) | power |

Elements: up arrow (60, 38) 8×10 · progress `BAR` (78, 38) 25×9 · vertical power bar (164, 15) 4×52 ·
wide output slot overlay `SlotType.OUTPUT_WIDE` (42×26) at (111, 30).

**Smelting / Enriching / Crushing Factory** — `GuiFactory`, `TileEntityItemStackToItemStackFactory`
`TileEntityItemToItemFactory.addSlots`:

* input item `(xPos, 13)`, output item `(xPos, 57)` per process; energy item `(7, 13)`.
* `xPos = baseX + i · baseXMult`, `i = 0..processes−1`.
* progress `DOWN` (8×20, vertical, fills top→bottom) at `(xPos + 4, 33)`.
* vertical power bar at `(imageWidth − 12, 16)`, 4×52 (sawing factory: 73 tall), inner y 17.
* GUI/container offsets per tier:

| Tier | processes | baseX | baseXMult | xPos list | GUI W | inv xOff / yOff | hotbar y |
|---|---|---|---|---|---|---|---|
| Basic | 3 | 55 | 38 | 55, 93, 131 | 176 | 8 / 85 | 143 |
| Advanced | 5 | 35 | 26 | 35, 61, 87, 113, 139 | 176 | 8 / 85 | 143 |
| Elite | 7 | 29 | 19 | 29, 48, 67, 86, 105, 124, 143 | 176 | 8 / 85 | 143 |
| Ultimate | 9 | 27 | 19 | 27, 46, 65, 84, 103, 122, 141, 160, 179 | 210 | 26 / 85 | 143 |

**Chemical factories** (injecting/compressing/purifying) — add: extra chemical item slot `(7, 57)`;
chemical bar at `(7, 76)` w=138 (172 Ultimate) h=4 horizontal → element 140×6 (174×6), inner (8, 77, 138, 4);
dump button at `(148, 76)` (Ultimate `(182, 76)`) 21×10. GUI height 177, inv yOff 95, hotbar 153.
**Sawing factory** — add secondary output item `(xPos, 77)`; GUI height 187, inv yOff 105, hotbar 163;
power bar 73 tall.

**Energy Cube** — `GuiEnergyCube`

> Tier note: there is **no Creative factory tier** in Mekanism 10.7.19.85 — `FactoryTier` is
> BASIC(3) / ADVANCED(5) / ELITE(7) / ULTIMATE(9) only. "Creative" exists for Energy Cube / Fluid Tank
> (and Chemical Tank) blocks, and those use exactly the same 176×166 screen layout as below.

| Element | Position / size |
|---|---|
| discharge slot (item) | (17, 35) → cell (16, 34), `power.png` |
| charge slot (item) | (143, 35) → cell (142, 34), `power.png` |
| energy gauge `WIDE` | element at (55, 18) 66×50; inner content rect (56, 19, 64, 48) |
| armor/offhand side holder (right) | `holder_right.png` at (176, 36) 26×98 |
| armor slots (item) | (180, 41), (180, 59), (180, 77), (180, 95) |
| offhand slot (item) | (180, 113) |
| energy tab | (−26, 137) 26×26 |
| security tab | (176, 6) 26×18 |

**Fluid Tank** — `GuiFluidTank`

| Element | Position / size |
|---|---|
| input slot (item) | (146, 19) → cell (145, 18) |
| output slot (item) | (146, 51) → cell (145, 50) |
| fluid gauge `WIDE` | element at (48, 18) 66×50; inner content rect (49, 19, 64, 48) |
| armor/offhand side holder (left) | `holder_left.png` at (−26, 62) 26×98 |
| armor slots (item) | (−20, 67), (−20, 85), (−20, 103), (−20, 121) |
| offhand slot (item) | (−20, 139) |
| container edit-mode tab | left side, from `TabType` (y depends on tab) |

### 1.5 Element reference (bars, gauges, progress, tabs)

* **Bars** (`mekanism:gui/bar/...`): background = `bar/base.png` (5×5, nine-slice 2 px) drawn over the
  *element* rect = `(x, y, w+2, h+2)`; the content rect is `(x+1, y+1, w, h)`.
  * vertical power: `vertical_power.png` 4×52, fills bottom→up, strip source `(0,0,4,52)` clipped to `displayInt`.
  * horizontal power: `horizontal_power.png` 52×4, fills left→right.
  * chemical / fluid bars: content = tiled atlas sprite (chemical/fluid texture), clipped to
    `progress · (h−2)` (vertical) or `progress · (w−2)` (horizontal), then tinted with the stack color.
  * warnings: bar is drawn with warning background + overlay when the tracked warning is active.
* **Gauges** (`mekanism:gui/gauge/...`): frame `normal.png` (5×5, nine-slice 2 px) over the element rect;
  content = tiled fluid/chemical/energy icon in inner rect `(x+1, y+1, w−2, h−2)` filling bottom→up;
  overlay `wide.png` (64×48) / `standard.png` (16×58) / `small.png` (16×28) / `small_med.png` (16×46) /
  `medium.png` (32×58) drawn on the inner rect.
  `GaugeType.WIDE` = 64×48 → element 66×50. `STANDARD` = 16×58 → element 18×60.
  Energy gauge content = atlas sprite `mekanism:liquid/energy` tiled bottom→up; fluid/chemical gauges = the
  fluid still / chemical sprite, tinted, tiled bottom→up. Fill height = `max(1, floor((h−2)·level))` when non-empty.
* **Progress** (`mekanism:gui/progress/<type>.png`) — texture holds base strip then fill strip then warning strip:
  | Type | size | texture | layout |
  |---|---|---|---|
  | `BAR` | 25×9 | `bar.png` 25×27 | horizontal; fill inset 1 px each side (fill width = progress·23); base v=0, fill v=9, warning v=18 |
  | `RIGHT` | 32×8 | `right.png` 32×24 | horizontal, left→right; base v=0, fill v=8, warning v=16 |
  | `SMALL_RIGHT` | 28×8 | `small_right.png` 28×24 | as RIGHT |
  | `SMALL_LEFT` | 28×8 | `small_left.png` 28×24 | horizontal, fills right→left (`innerOffsetX = 28 − displayInt`) |
  | `DOWN` | 8×20 | `down.png` 24×20 | vertical, top→bottom; base u=0, fill u=8, warning u=16 |
  Base is drawn only when the machine is active; fill is drawn with `progress` (clamped 0..1);
  a warning forces progress to 1 and uses the warning strip.
* **Tabs** (`mekanism:gui/tabs/...`): `GuiTabElementType` = 26×18 at `x = −26` (left) or `x = imageWidth`
  (right), `y` from the `TabType` enum; `energy_info*.png` 26×26 at (−26, 137);
  security tab 26×18 at `(imageWidth, y)`; warning tab 26×18 on the right.
* **Side holders**: `holder_left.png` / `holder_right.png` 26×9 nine-slice with 4 px corners, height as given,
  tinted with the armor-tab color.

---

## 2. AE2 ME Terminal

### 2.1 Textures & composition

| Resource | Size | Role |
|---|---|---|
| `ae2:textures/guis/terminal.png` | 256×256 | the entire terminal background (regions below) |
| `ae2:textures/guis/text_field.png` | 128×128 | search box, 3 rows of 12 px: v=0 normal, v=12 disabled, v=24 focused |
| `ae2:textures/gui/sprites/big_scroller.png` (+`_disabled`) | 12×15 | scrollbar handle (gui sprite) |
| `ae2:textures/guis/states.png` | 256×256 | button/tab icons (16×16 cells, positions in `Icon.java`) |
| `ae2:textures/guis/background.png` | 256×256 | only for `generatedBackground` screens (NOT the terminal) |

The ME terminal background is **only `terminal.png`**, drawn as stacked horizontal slices
(no `background.png`, no 9-slice). The player inventory slot art and the scrollbar track are baked into it.

### 2.2 Size

* width = **195** (`header.srcWidth`).
* height `H = 17 + 18 + max(0, rows−2)·18 + 18 + 99 = 116 + 18·rows` for `rows ≥ 2`
  (`rows = 2 → 152`, `5 → 206`, `10 → 296`).
* `rows = max(2, floor(maxRows · mult / 4))`, where
  `maxRows = floor((windowHeightGui − 2·terminalMargin − 17 − 99) / 18) = floor((h − 166)/18)`.
  `terminalMargin` default **25**. `TerminalStyle` enum: SMALL=1 (client default), MEDIUM=2, TALL=3, FULL=4.
  Examples: 1080p @ GUI scale 3 (h=360) → maxRows 10 → SMALL → 2 rows → **195×152**;
  1080p @ scale 2 (h=540) → maxRows 20 → SMALL → 5 rows → **195×206**;
  1440p @ scale 3 (h=480) → maxRows 17 → SMALL → 4 rows → **195×188**.

### 2.3 Background blit regions (from `terminal.png`, dest at GUI origin)

| Region | src (u, v, w, h) | dest y | notes |
|---|---|---|---|
| header | (0, 0, 195, 17) | 0 | title + search area |
| firstRow | (0, 17, 195, 18) | 17 | contains item-grid row 0 slot art + scrollbar track top |
| row | (0, 35, 195, 18) | 35 + 18·(i−1) | repeated `rows−2` times |
| lastRow | (0, 53, 195, 18) | 17 + 18 + 18·(rows−2) | contains last item row + track bottom |
| bottom | (0, 71, 195, 99) | 53 + 18·(rows−2) | player inventory + panel bottom; **notch**: pixels with x ≥ 176 are transparent for v ≥ 80 |
| pinned-row overlay | (0, 204, 162, 18) | 17 (x=7) | only when a pinned row exists |

For `rows=2`: header@0, firstRow@17, lastRow@35, bottom@53 → 152.
The background's right edge is 195 wide for the top ~80 px (item grid + scrollbar column) and 176 wide
below that (player inventory); the transparent notch is part of the art and must be drawn as-is.

### 2.4 Slots, scrollbar, search, texts

| Element | Coordinates |
|---|---|
| Item grid | cols = 9; **cell** `(7 + 18·col, 17 + 18·row)`; **item** `(8 + 18·col, 18 + 18·row)`; `rows·9` slots. Slot art is baked into the `firstRow`/`row`/`lastRow` regions (no runtime slot sprite) |
| Scrollbar | widget at (175, 18); track height `rows·18 − 2`; baked groove at x 178–183; handle = `big_scroller.png` 12×15 at `(175, 18 + offset)`, offset `= scroll·(height−15)/range`; disabled sprite when range = 0 |
| Search box | visual rect (80, 4, 89, 12). `text_field.png` (128×128): left 1 px at u=0, middle cropped from u=1 width `min(126, w−2)`, right 1 px at u=127; v = 0/12/24 for normal/disabled/focused. Editable text area: inset +2,+2 → box at (82, 6), width `89−4−font.width("_")`, height 8 |
| Player main inventory | **item** `(8 + 18·col, H − 84 + 18·row)` → cell `(7 + 18·col, H − 85 + 18·row)`; slot art baked into `bottom` region (texture y 85/103/121) |
| Hotbar | **item** `(8 + 18·col, H − 26)` → cell `(7 + 18·col, H − 27)`; texture y 143 |
| Inventory label | text at (8, H − 95) |
| Title ("Terminal") | text at (8, 6) |
| Entries-shown counter | right-aligned, right edge x = 169 (=195−26), top y = 8, scale 0.6 |
| Crafting status button | 22×22 at (171, −5) (icon from `states.png`; shown because `supportsAutoCrafting=true` in `terminal.json`) |
| Left toolbar (vertical) | 16×16 icon buttons, right edge at x = 1 → x = −15, y = 3 + 22·i; background sprite `vertical_buttons_bg` drawn behind; icons 16×16 from `states.png` |
| Upgrades panel | anchored right 2, top 0 |

Sanity check for `rows=2` (H=152): main item y = 68, 86, 104; hotbar item y = 126
→ matches the baked slot art in `terminal.png` at texture y 85/103/121 and 143.

### 2.5 Terminal variants (style JSONs, `assets/ae2/screens/terminals/`)

`terminal.json` includes `base_terminal.json` (above) and only changes the title text.
Other terminals include it and override `terminalStyle` textures + add slots, e.g.:
* `crafting_terminal.json`: textures `guis/crafting.png`, `CRAFTING_GRID` left 26 / bottom 158 (3 cols),
  `CRAFTING_RESULT` left 134 / bottom 140, bottom slice 180 tall.
* `pattern_encoding_terminal.json`: `BLANK_PATTERN` left 147 / bottom 165, `ENCODED_PATTERN` left 147 / bottom 118.
Slot positions in these JSONs use `left`/`right`/`top`/`bottom` relative to the screen (`bottom = H − value`),
with grid layouts `BREAK_AFTER_9COLS` (9 cols, 18 px pitch), `HORIZONTAL`, `VERTICAL`, `BREAK_AFTER_3COLS`, etc.

---

## 3. FluxNetworks

### 3.1 Textures & composition

| Resource | Size | Role |
|---|---|---|
| `fluxnetworks:textures/gui/gui_background.png` | 688×688 | panel fill: black, alpha 179/255, rounded corners (outside transparent) |
| `fluxnetworks:textures/gui/gui_frame.png` | 688×688 | white rounded-rect **outline** (alpha 255, interior transparent), drawn tinted by the network color |
| `fluxnetworks:textures/gui/gui_icon.png` | 512×512 | tab icons, switch parts, network bars, lock icon |
| `fluxnetworks:textures/gui/inventory_configuration.png` | 512×512 (2× supersampled; design space 256) | wireless-tab toggle buttons: raw blit with UV = px/256, e.g. `INVENTORY` src (0,0) → dest 112×40, `HOT_BAR` src (112,0) → 112×16 |
| `fluxnetworks:textures/gui/gui_creating_flux_recipe.png` | 256×256 | crafting recipe display |

All three main textures have `*.png.mcmeta = {"texture":{"blur":true}}` → sampled with mipmap blur.

Composition (base `AbstractContainerScreen`, `imageWidth=176, imageHeight=166` only used for centering):
`leftPos=(w−176)/2`, `topPos=(h−166)/2`.

* Panel rect: **172×172** at `(leftPos + 2, topPos + 2)` = `(w/2 − 86, h/2 − 81)`
  (i.e. horizontally centred, vertically centred at `h/2 + 5`).
* Draw `gui_background.png` mapped **whole texture (688×688) → 172×172** (u,v 0..1), then
  `gui_frame.png` mapped whole → 172×172 with `setShaderColor(networkColor)` multiply.
* Icon blits use UV = pixel / 512 (texture treated as 512×512) with explicit dest sizes below.
* **No item slots exist**: `FluxMenu` adds zero slots — there is no player inventory and no slot art
  in any FluxNetworks screen. Everything below is drawn relative to `(leftPos, topPos)`.

### 3.2 Navigation tabs (all tabbed screens)

`NavigationButton` 16×16, icon from `gui_icon.png` at `(64·ordinal, 192, 64, 64)` → dest 16×16.
Position: `x = leftPos + 12 + 18·ordinal`, `y = topPos − 16` (above the panel), except TAB_CREATE at
`leftPos + 148`. Ordinals: HOME 0, SELECTION 1, WIRELESS 2, CONNECTION 3, STATISTICS 4, MEMBER 5,
SETTING 6, CREATE 7 → x = 12, 30, 48, 66, 84, 102, 120, and CREATE 148.
Unselected tabs are shaded 0.7 gray; hover shows the tab name centred above at `y − 10`.

### 3.3 Device home (`GuiFluxDeviceHome`, HOME tab)

| Element | Position / size |
|---|---|
| Network bar | (20, 8) 135×12, `gui_icon.png` src (0, 320, 270, 24); name text at (24, 10) white |
| Name field | `FluxEditBox` at (16, 28) total width 144, height 12 (label "Name: " then input box; fill `0x30000000` + 1 px outline in network color) |
| Priority field | (16, 45) w 144 h 12 |
| Transfer-limit field | (16, 62) w 144 h 12 |
| Transfer info text | (30, 90) and (30, 100); device item icon at (10, 91) 16×16 |
| "Surge Mode" label + switch | label (20, 120); `SwitchButton` 16×8 at (140, 120) |
| "Disable Limit" label + switch | label (20, 132); switch (140, 132) |
| "Chunk Loading" label + switch | label (20, 144); switch (140, 144) (not for storage devices) |
| Network bar click area | x 20..155, y 8..20 → opens Selection tab |

`SwitchButton` (16×8): track `gui_icon.png` src (256, 256, 64, 32) → 16×8; thumb src (256, 288, 32, 32) → 8×8
at `x + 8·checked`; colored fill src (320, 256, 8·offset, 32) → dest `2·offset × 8`.
`FluxEditBox`: box = `(x − headerWidth, y, width + headerWidth, 12)` filled `0x30000000` with a 1 px outline
in the network color (drawn 1 px outside the box); header label drawn at the box top-left `(x − headerWidth, y)`
in the outline color; the editable text sits at `(x + 4, y + (12−8)/2)`.

### 3.4 Network list (`GuiTabSelection`, SELECTION tab)

| Element | Position / size |
|---|---|
| Network bar | (20, 8) 135×12 (same as home) |
| "Sort by: …" text | (19, 24) |
| "Total: N" text | right-aligned at x = 158, y = 24 |
| Batch-disconnect button | 8×8 at (142, 10) (`EditButton`, `gui_icon.png`) |
| List grid | start (15, 36); element 146×12; row pitch 13; 9 per page |
| Row bar | `gui_icon.png` src (0, 352, 292, 24) → 146×12; name text at (x+4, y+2) |
| Lock icon | 10×10 at (x+133, y+1), `gui_icon.png` src (384, 256, 64, 64) (non-public networks) |
| Selection markers | white 1 px fills at x−2..x−1 and x+147..x+148, y..y+12 |
| Page label button | (14, 157) 148×4 (`PageLabelButton`) |

### 3.5 Other tabs (brief)

| Tab | Layout |
|---|---|
| Connections | grid start (15, 22), element 146×18, pitch 19, 7/page; row art `gui_icon.png` src (0, 384, 292, 36); buttons at (146, 9), (118, 9), (132, 9) |
| Members | grid start (15, 36), element 146×12, pitch 13, 9/page; row art src (0, 352, 292, 24); access text right-aligned at x+142 |
| Statistics | network bar (20, 8); labels (12, 24), (12, 36), (82, 24), (82, 36), (12, 48), (12, 60), (12, 72), (12, 84) in network color; line chart origin (40, 103), height 50, axes: horizontal (24..156, y=153), vertical (x=26, y 97..156); average-tick text centred at 0.75 scale at (117, 164) |
| Settings | color swatches 16×16 at `(48 + (i%7)·16, 87 + (i/7)·16)`; custom color button (32, 107); Delete 48×12 at (28, 150), Apply 48×12 at (100, 150) |
| Create | color swatches same grid; Create 48×12 at (64, 150) |
| Wireless | `SwitchButton` at (140, 148); `InventoryButton`s: (24, 28) 52×16, (100, 28) 52×16, (32, 52) 112×40, (32, 100) 112×16, (136, 124) 16×16, (24, 124) 16×16; Apply 48×12 at (64, 126) |
| Admin home | same layout family as device home |

---

## 4. Confidence & open points

* **Mekanism** — high confidence: exact matching source tag; slot coordinates come from tile/container
  sources (`InventorySlotHelper` → `InventoryContainerSlot(x, y)` → `Slot.x/y`), GUI element positions from
  the `Gui*` classes, sizes from `GuiFactory`/`FactoryContainer`.
* **AE2** — high confidence: exact matching tag, `terminal.png` md5-identical to the jar, slot art
  pixel-verified in the texture (slot rows at texture y 17/35/53, player rows 85/103/121, hotbar 143).
  The terminal height is **runtime-dependent** (window height, `terminalMargin`, `TerminalStyle` config) —
  the client must compute `rows` itself (or read it from the open container payload).
* **FluxNetworks** — high confidence for the home/selection layouts; source is the `1.21` branch
  (8.1.0-SNAPSHOT), but the 8.0.0 class constant pools match (512 texture size, tab 16/18/12, field
  coordinates, 172/86 panel geometry) and textures are md5-identical. Minor changes in secondary tabs
  (settings/statistics) are possible between 8.0.0 and 8.1.0.
* Not exhaustive: Mekanism tab y-positions per `TabType`, tooltip texts, text colors/translations,
  button hover shading, and non-listed machines (e.g. PRC, electrolytic separator, QIO, digital miner)
  follow the same element/slot patterns and can be added later.
