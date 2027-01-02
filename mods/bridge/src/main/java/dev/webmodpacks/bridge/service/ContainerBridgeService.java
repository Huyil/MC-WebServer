package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.adapter.FtbChunksBridgeAdapter;
import dev.webmodpacks.bridge.config.BridgeConfig;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.MenuProvider;
import net.minecraft.world.Nameable;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.entity.AbstractFurnaceBlockEntity;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.entity.BrewingStandBlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.neoforged.neoforge.capabilities.Capabilities;
import net.neoforged.neoforge.energy.IEnergyStorage;
import net.neoforged.neoforge.fluids.FluidActionResult;
import net.neoforged.neoforge.fluids.FluidStack;
import net.neoforged.neoforge.fluids.FluidUtil;
import net.neoforged.neoforge.fluids.capability.IFluidHandler;
import net.neoforged.neoforge.items.IItemHandler;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Generic server-side Machine & Container GUI bridge powered by NeoForge 1.21.1 Capabilities
 * (IItemHandler, IEnergyStorage, IFluidHandler) + vanilla Container fallback
 * + soft-dependency Mekanism reflection bridge (IMekanismInventory, IChemicalTank, IEnergyContainer).
 */
public class ContainerBridgeService {
    private static final Set<String> KNOWN_GUI_CLASSES = Set.of(
        "com.github.minecraftschurlimods.bibliocraft.content.shelf.ShelfBlockEntity",
        "com.github.minecraftschurlimods.bibliocraft.content.potionshelf.PotionShelfBlockEntity",
        "me.desht.pneumaticcraft.common.block.entity.utility.TagWorkbenchBlockEntity",
        "me.desht.pneumaticcraft.common.block.entity.drone.ProgrammerBlockEntity",
        "blusunrize.immersiveengineering.common.blocks.wooden.BlueprintShelfBlockEntity",
        "com.mamailes.herbsandharvest.block.entity.CheeseShelfBlockEntity",
        "com.blakebr0.mysticalagriculture.tileentity.EssenceFurnaceTileEntity",
        "com.blakebr0.extendedcrafting.tileentity.CraftingCoreTileEntity"
    );
    private static final Set<String> KNOWN_GUI_BLOCK_IDS = Set.of(
        "minecraft:jukebox",
        "minecraft:decorated_pot",
        "minecraft:chiseled_bookshelf",
        "create:basin"
    );
    // Display hosts with a real energy buffer (AA Display Stand) or a combined
    // display + fluid-container item handler (Reliquary pedestals).
    private static final Set<String> KNOWN_DISPLAY_EXEMPT_CLASSES = Set.of(
        "de.ellpeck.actuallyadditions.mod.tile.TileEntityDisplayStand",
        "reliquary.block.tile.PedestalBlockEntity",
        "reliquary.block.tile.PassivePedestalBlockEntity"
    );
    // Conservative gate: only plausible item-display hosts pay for the reflection/capability
    // probing in isItemDisplayHost. Everything else is rejected from the class alone.
    private static final Set<String> KNOWN_DISPLAY_CLASSES = Set.of(
        "com.hollingsworth.arsnouveau.common.block.tile.ArcanePedestalTile",
        "de.ellpeck.actuallyadditions.mod.tile.TileEntityDisplayStand",
        "me.desht.pneumaticcraft.common.block.entity.utility.DisplayTableBlockEntity",
        "net.mehvahdjukaar.supplementaries.common.block.tiles.ItemShelfBlockTile",
        "net.mehvahdjukaar.supplementaries.common.block.tiles.PedestalBlockTile",
        "net.mehvahdjukaar.supplementaries.common.block.tiles.JarBlockTile",
        "reliquary.block.tile.PedestalBlockEntity",
        "reliquary.block.tile.PassivePedestalBlockEntity",
        "com.stal111.forbidden_arcanus.common.block.entity.PedestalBlockEntity",
        "com.blakebr0.mysticalagriculture.tileentity.AwakeningPedestalTileEntity",
        "com.blakebr0.mysticalagriculture.tileentity.InfusionPedestalTileEntity",
        "com.blakebr0.extendedcrafting.tileentity.PedestalTileEntity",
        "com.brandon3055.draconicevolution.blocks.tileentity.TileDislocatorPedestal",
        "com.github.minecraftschurlimods.bibliocraft.content.swordpedestal.SwordPedestalBlockEntity",
        "com.github.minecraftschurlimods.bibliocraft.content.displaycase.DisplayCaseBlockEntity",
        "net.geforcemods.securitycraft.blockentities.DisplayCaseBlockEntity",
        "net.geforcemods.securitycraft.blockentities.GlowDisplayCaseBlockEntity"
    );
    private static final Set<String> KNOWN_DISPLAY_BLOCK_IDS = Set.of(
        "ars_nouveau:arcane_pedestal",
        "ars_nouveau:arcane_platform",
        "actuallyadditions:display_stand",
        "pneumaticcraft:display_table",
        "pneumaticcraft:display_shelf",
        "supplementaries:item_shelf",
        "supplementaries:pedestal",
        "supplementaries:jar",
        "reliquary:pedestal",
        "reliquary:passive_pedestal",
        "forbidden_arcanus:pedestal",
        "mysticalagriculture:awakening_pedestal",
        "mysticalagriculture:infusion_pedestal",
        "extendedcrafting:pedestal",
        "draconicevolution:dislocator_pedestal",
        "bibliocraft:sword_pedestal",
        "bibliocraft:display_case",
        "securitycraft:display_case",
        "securitycraft:glow_display_case"
    );
    // Whole-word tokens only: "Standard", "Encased", "Platform", "Holder", "Case" etc. must not
    // match, otherwise Create bogeys / PNC assembly platforms / gem cases / lens holders get probed.
    private static final Set<String> DISPLAY_KEYWORDS = Set.of(
        "pedestal", "display", "shelf", "jar", "showcase", "hanger"
    );
    private static final Set<String> DISPLAY_BASE_CLASSES = Set.of(
        "net.mehvahdjukaar.moonlight.api.block.ItemDisplayTile",
        "net.mehvahdjukaar.moonlight.api.block.DynamicRenderedItemDisplayTile"
    );

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private final Map<Class<?>, Boolean> menuProbeCache = new ConcurrentHashMap<>();
    private final Map<Class<?>, Boolean> displayCandidateCache = new ConcurrentHashMap<>();
    private FtbChunksBridgeAdapter chunksAdapter;

    public ContainerBridgeService(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    public void setChunksAdapter(FtbChunksBridgeAdapter chunksAdapter) {
        this.chunksAdapter = chunksAdapter;
    }

    private ServerLevel activeLevel() {
        return playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
    }

    private boolean isMekanismTile(BlockEntity be) {
        if (be == null) return false;
        return be.getClass().getName().startsWith("mekanism.");
    }

    /** Redirects Mekanism TileEntityBoundingBlock positions to their main BlockPos. */
    public BlockPos resolveMainPos(ServerLevel level, BlockPos pos) {
        if (level == null || pos == null) return pos;
        BlockEntity be = level.getBlockEntity(pos);
        if (be == null) return pos;
        if ("mekanism.common.tile.TileEntityBoundingBlock".equals(be.getClass().getName())) {
            try {
                Object mainPos = be.getClass().getMethod("getMainPos").invoke(be);
                if (mainPos instanceof BlockPos bp && !bp.equals(pos)) {
                    return bp;
                }
            } catch (Throwable ignored) {}
        }
        return pos;
    }

    /** Returns the formed Mekanism MultiblockData if the block entity belongs to a formed multiblock. */
    private Object getMekMultiblockData(BlockEntity be) {
        if (!isMekanismTile(be)) return null;
        try {
            Class<?> mbTileCls = Class.forName("mekanism.common.tile.prefab.TileEntityMultiblock");
            Class<?> structTileCls = null;
            try {
                structTileCls = Class.forName("mekanism.common.tile.prefab.TileEntityStructuralMultiblock");
            } catch (Throwable ignored) {}
            if (mbTileCls.isInstance(be) || (structTileCls != null && structTileCls.isInstance(be))) {
                Object mb = be.getClass().getMethod("getMultiblock").invoke(be);
                if (mb != null) {
                    boolean formed = Boolean.TRUE.equals(mb.getClass().getMethod("isFormed").invoke(mb));
                    if (formed) return mb;
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    /** Strict Mekanism GUI check: requires AttributeGui, hasGui() (when present), and formed multiblock if applicable. */
    private boolean mekanismBlockHasGui(BlockState state, BlockEntity be) {
        if (be == null || state == null) return false;
        try {
            if ("mekanism.common.tile.TileEntityBoundingBlock".equals(be.getClass().getName())) {
                return false;
            }
            Class<?> attrCls = Class.forName("mekanism.common.block.attribute.Attribute");
            Class<?> attrGuiCls = Class.forName("mekanism.common.block.attribute.AttributeGui");
            Method hasAttr = attrCls.getMethod("has", Block.class, Class.class);
            boolean hasGuiAttr = Boolean.TRUE.equals(hasAttr.invoke(null, state.getBlock(), attrGuiCls));
            if (!hasGuiAttr) {
                // Structural multiblocks (e.g. Thermal Evaporation Valve / Reactor Glass) may allow GUI access when formed
                try {
                    Class<?> structCls = Class.forName("mekanism.common.tile.prefab.TileEntityStructuralMultiblock");
                    if (structCls.isInstance(be)) {
                        Object mb = getMekMultiblockData(be);
                        if (mb != null) {
                            Method allows = mb.getClass().getMethod("allowsStructuralGuiAccess", structCls);
                            return Boolean.TRUE.equals(allows.invoke(mb, be));
                        }
                    }
                } catch (Throwable ignored) {}
                return false;
            }
            try {
                Method hasGui = be.getClass().getMethod("hasGui");
                if (!Boolean.TRUE.equals(hasGui.invoke(be))) return false;
            } catch (NoSuchMethodException ignored) {}
            Class<?> mbTileCls = Class.forName("mekanism.common.tile.prefab.TileEntityMultiblock");
            if (mbTileCls.isInstance(be)) {
                return getMekMultiblockData(be) != null;
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static final String MEK_DUMP_INTERFACE = "mekanism.common.tile.interfaces.IHasDumpButton";

    private boolean isMekDumpable(BlockEntity be) {
        if (!isMekanismTile(be)) return false;
        try {
            return Class.forName(MEK_DUMP_INTERFACE).isInstance(be);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private String classifyMekSlotRole(Object slotObj) {
        String cn = slotObj.getClass().getSimpleName().toLowerCase();
        if (cn.contains("energy")) return "energy";
        if (cn.contains("output")) return "output";
        if (cn.contains("infusion") || cn.contains("chemical") || cn.contains("gas") || cn.contains("fluid") || cn.contains("extra")) {
            return "extra";
        }
        if (cn.contains("fuel")) return "fuel";
        if (cn.contains("upgrade")) return "upgrade";
        return "input";
    }

    /** Mekanism Upgrade enum constant matching an upgrade item id (e.g. mekanism:upgrade_speed), or null. */
    private Object findMekUpgradeType(String itemId) {
        if (itemId == null || !itemId.startsWith("mekanism:upgrade_")) return null;
        String type = itemId.substring("mekanism:upgrade_".length());
        // Backcompat alias: upgrade_gas was renamed to upgrade_chemical
        if ("gas".equals(type)) type = "chemical";
        try {
            Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
            Object[] constants = upgradeCls.getEnumConstants();
            if (constants == null) return null;
            Method serializedName = null;
            try {
                serializedName = upgradeCls.getMethod("getSerializedName");
            } catch (Throwable ignored) {}
            for (Object c : constants) {
                String name = null;
                if (serializedName != null) {
                    try {
                        Object v = serializedName.invoke(c);
                        if (v instanceof String s) name = s;
                    } catch (Throwable ignored) {}
                }
                if (name == null) name = String.valueOf(c).toLowerCase();
                if (type.equals(name)) return c;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    /** Mekanism TileComponentUpgrade for a block entity (TileEntityMekanism#getComponent), or null. */
    private Object getMekUpgradeComponent(BlockEntity be) {
        if (!isMekanismTile(be)) return null;
        try {
            return be.getClass().getMethod("getComponent").invoke(be);
        } catch (Throwable ignored) {
            return null;
        }
    }

    /** Installed count of a Mekanism upgrade type on a TileComponentUpgrade, or -1 on failure. */
    private int mekUpgradeCount(Object comp, Object upgradeType) {
        try {
            Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
            Method getUpgrades = comp.getClass().getMethod("getUpgrades", upgradeCls);
            Object res = getUpgrades.invoke(comp, upgradeType);
            return res instanceof Number n ? n.intValue() : 0;
        } catch (Throwable ignored) {
            return -1;
        }
    }

    /** Appends Mekanism upgrade counts (id/count/max/supported) to the menu JSON. */
    private void appendMekUpgrades(JsonObject out, BlockEntity be) {
        Object comp = getMekUpgradeComponent(be);
        if (comp == null) return;
        JsonArray upgradesArr = new JsonArray();
        try {
            Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
            Object[] constants = upgradeCls.getEnumConstants();
            if (constants == null) return;
            Method serializedName = upgradeCls.getMethod("getSerializedName");
            Method getMax = upgradeCls.getMethod("getMax");
            Method getUpgrades = comp.getClass().getMethod("getUpgrades", upgradeCls);
            Method supports = comp.getClass().getMethod("supports", upgradeCls);
            for (Object type : constants) {
                String name = String.valueOf(serializedName.invoke(type));
                JsonObject u = new JsonObject();
                u.addProperty("id", "mekanism:upgrade_" + name);
                int count = 0;
                try {
                    Object c = getUpgrades.invoke(comp, type);
                    if (c instanceof Number n) count = n.intValue();
                } catch (Throwable ignored) {}
                int max = 1;
                try {
                    Object m = getMax.invoke(type);
                    if (m instanceof Number n) max = n.intValue();
                } catch (Throwable ignored) {}
                boolean supported = false;
                try {
                    supported = Boolean.TRUE.equals(supports.invoke(comp, type));
                } catch (Throwable ignored) {}
                u.addProperty("count", count);
                u.addProperty("max", Math.max(1, max));
                u.addProperty("supported", supported);
                upgradesArr.add(u);
            }
        } catch (Throwable ignored) {
            return;
        }
        out.add("upgrades", upgradesArr);
    }

    @SuppressWarnings("unchecked")
    private List<Object> getMekInventorySlots(BlockEntity be) {
        if (be == null) return null;
        Object target = getMekMultiblockData(be);
        if (target == null) target = be;
        try {
            Method m = target.getClass().getMethod("getInventorySlots", Direction.class);
            Object res = m.invoke(target, (Object) null);
            if (res instanceof List<?> list) return (List<Object>) list;
        } catch (Throwable ignored) {}
        if (target != be) {
            try {
                Method m = be.getClass().getMethod("getInventorySlots", Direction.class);
                Object res = m.invoke(be, (Object) null);
                if (res instanceof List<?> list) return (List<Object>) list;
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private Object findEnumConstant(String className, String name) {
        if (name == null) return null;
        try {
            Class<?> cls = Class.forName(className);
            Object[] consts = cls.getEnumConstants();
            if (consts != null) {
                for (Object c : consts) {
                    if (c.toString().equalsIgnoreCase(name)) return c;
                    try {
                        Object ser = c.getClass().getMethod("getSerializedName").invoke(c);
                        if (ser instanceof String s && s.equalsIgnoreCase(name)) return c;
                    } catch (Throwable ignored) {}
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static String formatCompactNumber(double v) {
        if (!Double.isFinite(v)) return "0";
        double abs = Math.abs(v);
        if (abs >= 1e12) return String.format("%.2fT", v / 1e12);
        if (abs >= 1e9) return String.format("%.2fG", v / 1e9);
        if (abs >= 1e6) return String.format("%.2fM", v / 1e6);
        if (abs >= 1e3) return String.format("%.1fk", v / 1e3);
        if (Math.abs(v - Math.rint(v)) < 1e-6) return String.valueOf((long) Math.rint(v));
        return String.format("%.2f", v);
    }

    private static void addMbStat(JsonArray stats, String label, String value, String tone) {
        JsonObject s = new JsonObject();
        s.addProperty("label", label);
        s.addProperty("value", value);
        if (tone != null && !tone.equals("normal")) s.addProperty("tone", tone);
        stats.add(s);
    }

    private static void addMbControl(JsonArray controls, String id, String label, boolean active, String tone, String value) {
        JsonObject c = new JsonObject();
        c.addProperty("id", id);
        c.addProperty("label", label);
        c.addProperty("active", active);
        if (tone != null && !tone.equals("normal")) c.addProperty("tone", tone);
        if (value != null) c.addProperty("value", value);
        controls.add(c);
    }

    private static double readDoubleMethodOrField(Object obj, String name, double fallback) {
        if (obj == null) return fallback;
        try {
            Method m = obj.getClass().getMethod(name);
            Object v = m.invoke(obj);
            if (v instanceof Number n) return n.doubleValue();
        } catch (Throwable ignored) {}
        try {
            Field f = obj.getClass().getField(name);
            Object v = f.get(obj);
            if (v instanceof Number n) return n.doubleValue();
        } catch (Throwable ignored) {}
        try {
            Method m = obj.getClass().getDeclaredMethod(name);
            m.setAccessible(true);
            Object v = m.invoke(obj);
            if (v instanceof Number n) return n.doubleValue();
        } catch (Throwable ignored) {}
        return fallback;
    }

    private static Object readObjMethodOrField(Object obj, String name) {
        if (obj == null) return null;
        try { return obj.getClass().getMethod(name).invoke(obj); } catch (Throwable ignored) {}
        try { return obj.getClass().getField(name).get(obj); } catch (Throwable ignored) {}
        return null;
    }

    private JsonObject readMekMultiblock(BlockEntity be, Object mb) {
        if (mb == null) return null;
        JsonObject out = new JsonObject();
        String cls = mb.getClass().getSimpleName();
        String type = cls.replace("MultiblockData", "").toLowerCase();
        out.addProperty("type", type);
        out.addProperty("formed", true);
        int w = (int) readDoubleMethodOrField(mb, "width", 0);
        int h = (int) readDoubleMethodOrField(mb, "height", 0);
        int l = (int) readDoubleMethodOrField(mb, "length", 0);
        int vol = (int) readDoubleMethodOrField(mb, "getVolume", 0);
        if (w > 0) out.addProperty("width", w);
        if (h > 0) out.addProperty("height", h);
        if (l > 0) out.addProperty("length", l);
        if (vol > 0) out.addProperty("volume", vol);

        JsonArray stats = new JsonArray();
        JsonArray controls = new JsonArray();
        try {
            if (cls.contains("Matrix")) {
                out.addProperty("type", "matrix");
                addMbStat(stats, "单元数", String.valueOf((int) readDoubleMethodOrField(mb, "getCellCount", 0)), "normal");
                addMbStat(stats, "供应器", String.valueOf((int) readDoubleMethodOrField(mb, "getProviderCount", 0)), "normal");
                addMbStat(stats, "输入", formatCompactNumber(readDoubleMethodOrField(mb, "getLastInput", 0) / 2.5) + " FE/t", "good");
                addMbStat(stats, "输出", formatCompactNumber(readDoubleMethodOrField(mb, "getLastOutput", 0) / 2.5) + " FE/t", "normal");
                addMbStat(stats, "传输上限", formatCompactNumber(readDoubleMethodOrField(mb, "getTransferCap", 0) / 2.5) + " FE/t", "normal");
            } else if (cls.contains("Tank")) {
                out.addProperty("type", "tank");
                addMbStat(stats, "流体容量", formatCompactNumber(readDoubleMethodOrField(mb, "getTankCapacity", 0)) + " mB", "normal");
                addMbStat(stats, "化学品容量", formatCompactNumber(readDoubleMethodOrField(mb, "getChemicalTankCapacity", 0)) + " mB", "normal");
                Object modeObj = readObjMethodOrField(mb, "editMode");
                String modeStr = modeObj != null ? modeObj.toString() : "BOTH";
                String modeLabel = switch (modeStr.toUpperCase()) {
                    case "FILL" -> "仅填充";
                    case "EMPTY" -> "仅排空";
                    default -> "填充/排空";
                };
                addMbStat(stats, "容器模式", modeLabel, "normal");
                addMbControl(controls, "mek_tank_edit_mode", "模式: " + modeLabel, false, "normal", modeStr.toLowerCase());
            } else if (cls.contains("Turbine")) {
                out.addProperty("type", "turbine");
                addMbStat(stats, "当前发电", formatCompactNumber(readDoubleMethodOrField(mb, "getProductionRate", 0) / 2.5) + " FE/t", "good");
                addMbStat(stats, "最大发电", formatCompactNumber(readDoubleMethodOrField(mb, "getMaxProduction", 0) / 2.5) + " FE/t", "normal");
                addMbStat(stats, "蒸汽流量", formatCompactNumber(readDoubleMethodOrField(mb, "lastSteamInput", 0)) + " / " + formatCompactNumber(readDoubleMethodOrField(mb, "getMaxFlowRate", 0)) + " mB/t", "normal");
                addMbStat(stats, "扇叶/排气", (int) readDoubleMethodOrField(mb, "blades", 0) + " / " + (int) readDoubleMethodOrField(mb, "vents", 0), "normal");
                addMbStat(stats, "线圈/冷凝", (int) readDoubleMethodOrField(mb, "coils", 0) + " / " + (int) readDoubleMethodOrField(mb, "condensers", 0), "normal");
                Object dumpObj = readObjMethodOrField(mb, "dumpMode");
                String dumpStr = dumpObj != null ? dumpObj.toString() : "IDLE";
                String dumpLabel = switch (dumpStr.toUpperCase()) {
                    case "DUMPING_EXCESS" -> "排空过剩";
                    case "DUMPING" -> "全部排空";
                    default -> "保留";
                };
                addMbControl(controls, "mek_turbine_dump_mode", "排气: " + dumpLabel, !"IDLE".equalsIgnoreCase(dumpStr), "warn", dumpStr.toLowerCase());
            } else if (cls.contains("Boiler")) {
                out.addProperty("type", "boiler");
                double boil = readDoubleMethodOrField(mb, "lastBoilRate", 0);
                double maxBoil = readDoubleMethodOrField(mb, "getBoilCapacity", 0);
                Object hc = readObjMethodOrField(mb, "heatCapacitor");
                double temp = readDoubleMethodOrField(hc, "getTemperature", 0);
                addMbStat(stats, "沸腾速率", formatCompactNumber(boil) + " / " + formatCompactNumber(maxBoil) + " mB/t", "good");
                addMbStat(stats, "温度", String.format("%.1f K", temp), temp > 1000 ? "warn" : "normal");
                addMbStat(stats, "加热元件", String.valueOf((int) readDoubleMethodOrField(mb, "superheatingElements", 0)), "normal");
                addMbStat(stats, "水/蒸汽容积", (int) readDoubleMethodOrField(mb, "getWaterVolume", 0) + " / " + (int) readDoubleMethodOrField(mb, "getSteamVolume", 0), "normal");
            } else if (cls.contains("Evaporation")) {
                out.addProperty("type", "evaporation");
                double temp = readDoubleMethodOrField(mb, "getTemperature", 0);
                addMbStat(stats, "温度", String.format("%.1f K", temp), temp > 350 ? "good" : "normal");
                addMbStat(stats, "高度", String.valueOf(h), "normal");
                addMbStat(stats, "太阳能板", String.valueOf((int) readDoubleMethodOrField(mb, "getActiveSolars", 0)), "normal");
                addMbStat(stats, "流体上限", formatCompactNumber(readDoubleMethodOrField(mb, "getMaxFluid", 0)) + " mB", "normal");
            } else if (cls.contains("SPS")) {
                out.addProperty("type", "sps");
                addMbStat(stats, "处理速率", String.format("%.2f mB/t", readDoubleMethodOrField(mb, "getProcessRate", 0)), "good");
                addMbStat(stats, "进度", String.format("%.1f%%", readDoubleMethodOrField(mb, "getScaledProgress", 0) * 100.0), "normal");
                addMbStat(stats, "输入能耗", formatCompactNumber(readDoubleMethodOrField(mb, "lastReceivedEnergy", 0) / 2.5) + " FE/t", "normal");
                int coils = (int) readDoubleMethodOrField(mb, "getCoils", -1);
                if (coils >= 0) addMbStat(stats, "增压线圈", String.valueOf(coils), "normal");
            } else if (cls.contains("Fission")) {
                out.addProperty("type", "fission");
                boolean active = Boolean.TRUE.equals(readObjMethodOrField(mb, "isActive"));
                double burn = readDoubleMethodOrField(mb, "lastBurnRate", 0);
                double limit = readDoubleMethodOrField(mb, "rateLimit", 0);
                double maxBurn = readDoubleMethodOrField(mb, "getMaxBurnRate", 0);
                long dmg = (long) readDoubleMethodOrField(mb, "getDamagePercent", 0);
                Object hc = readObjMethodOrField(mb, "heatCapacitor");
                double temp = readDoubleMethodOrField(hc, "getTemperature", 0);
                Object assembliesObj = readObjMethodOrField(mb, "assemblies");
                int assemblies = assembliesObj instanceof java.util.Collection<?> col ? col.size() : 0;
                addMbStat(stats, "状态", active ? "运行中" : "已停堆", active ? "good" : "warn");
                addMbStat(stats, "燃耗率", String.format("%.1f / %.1f (上限 %.0f)", burn, limit, maxBurn), "normal");
                addMbStat(stats, "堆温", String.format("%.1f K", temp), temp >= 1200 ? "danger" : temp >= 900 ? "warn" : "normal");
                addMbStat(stats, "损伤", dmg + "%", dmg >= 50 ? "danger" : dmg > 0 ? "warn" : "good");
                addMbStat(stats, "沸腾效率", String.format("%.1f%%", readDoubleMethodOrField(mb, "getBoilEfficiency", 0) * 100.0), "normal");
                if (assemblies > 0) addMbStat(stats, "燃料组件", String.valueOf(assemblies), "normal");
                if (active) {
                    addMbControl(controls, "mek_fission_scram", "紧急停堆 (SCRAM)", true, "danger", null);
                } else {
                    addMbControl(controls, "mek_fission_activate", "启动反应堆", false, "good", null);
                }
                addMbControl(controls, "mek_fission_burn_delta", "燃耗 -1", false, "normal", "-1");
                addMbControl(controls, "mek_fission_burn_delta", "燃耗 +1", false, "normal", "1");
            } else if (cls.contains("Fusion")) {
                out.addProperty("type", "fusion");
                boolean burning = Boolean.TRUE.equals(readObjMethodOrField(mb, "isBurning"));
                addMbStat(stats, "状态", burning ? "点火运行" : "未点火", burning ? "good" : "warn");
                addMbStat(stats, "等离子温度", formatCompactNumber(readDoubleMethodOrField(mb, "getPlasmaTemp", 0)) + " K", "warn");
                addMbStat(stats, "外壳温度", formatCompactNumber(readDoubleMethodOrField(mb, "getCaseTemp", 0)) + " K", "normal");
                addMbStat(stats, "注入速率", String.valueOf((int) readDoubleMethodOrField(mb, "getInjectionRate", 0)), "normal");
                try {
                    Method m = mb.getClass().getMethod("getPassiveGeneration", boolean.class, boolean.class);
                    Object gen = m.invoke(mb, false, true);
                    if (gen instanceof Number n) {
                        addMbStat(stats, "被动发电", formatCompactNumber(n.doubleValue() / 2.5) + " FE/t", "good");
                    }
                } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}

        out.add("stats", stats);
        if (!controls.isEmpty()) out.add("controls", controls);
        return out;
    }

    private JsonObject readMekConfig(BlockEntity be) {
        if (!isMekanismTile(be)) return null;
        try {
            Class<?> sideCfgCls = Class.forName("mekanism.common.tile.interfaces.ISideConfiguration");
            if (!sideCfgCls.isInstance(be)) return null;
            Object config = sideCfgCls.getMethod("getConfig").invoke(be);
            if (config == null) return null;

            JsonObject out = new JsonObject();
            try {
                Object dir = sideCfgCls.getMethod("getDirection").invoke(be);
                if (dir instanceof Direction d) out.addProperty("facing", d.getName());
            } catch (Throwable ignored) {}

            Object txListObj = config.getClass().getMethod("getTransmissions").invoke(config);
            if (!(txListObj instanceof List<?> txList) || txList.isEmpty()) return null;

            Class<?> relSideCls = Class.forName("mekanism.api.RelativeSide");
            Object[] relSides = relSideCls.getEnumConstants();
            Class<?> transCls = Class.forName("mekanism.common.lib.transmitter.TransmissionType");
            Method getConfig = config.getClass().getMethod("getConfig", transCls);

            JsonArray txArr = new JsonArray();
            for (Object tx : txList) {
                Object info = getConfig.invoke(config, tx);
                if (info == null) continue;
                JsonObject txObj = new JsonObject();
                String txName = tx.toString().toLowerCase();
                try {
                    Object s = tx.getClass().getMethod("getSerializedName").invoke(tx);
                    if (s instanceof String str) txName = str.toLowerCase();
                } catch (Throwable ignored) {}
                txObj.addProperty("type", txName);

                JsonObject sidesObj = new JsonObject();
                JsonArray enabledArr = new JsonArray();
                Method getDataType = info.getClass().getMethod("getDataType", relSideCls);
                Method isSideEnabled = info.getClass().getMethod("isSideEnabled", relSideCls);
                for (Object rs : relSides) {
                    String rsName = rs.toString().toLowerCase();
                    Object dt = getDataType.invoke(info, rs);
                    sidesObj.addProperty(rsName, dt != null ? dt.toString().toLowerCase() : "none");
                    if (Boolean.TRUE.equals(isSideEnabled.invoke(info, rs))) {
                        enabledArr.add(rsName);
                    }
                }
                txObj.add("sides", sidesObj);
                txObj.add("enabledSides", enabledArr);

                JsonArray modesArr = new JsonArray();
                Object sup = info.getClass().getMethod("getSupportedDataTypes").invoke(info);
                if (sup instanceof java.util.Collection<?> modes) {
                    for (Object m : modes) modesArr.add(m.toString().toLowerCase());
                }
                txObj.add("supportedModes", modesArr);

                boolean canEject = Boolean.TRUE.equals(info.getClass().getMethod("canEject").invoke(info));
                boolean ejecting = Boolean.TRUE.equals(info.getClass().getMethod("isEjecting").invoke(info));
                txObj.addProperty("canEject", canEject);
                txObj.addProperty("ejecting", ejecting);
                txArr.add(txObj);
            }
            if (txArr.isEmpty()) return null;
            out.add("transmissions", txArr);

            try {
                Object ejector = sideCfgCls.getMethod("getEjector").invoke(be);
                if (ejector != null) {
                    boolean strict = Boolean.TRUE.equals(ejector.getClass().getMethod("hasStrictInput").invoke(ejector));
                    out.addProperty("strictInput", strict);
                    Object col = ejector.getClass().getMethod("getOutputColor").invoke(ejector);
                    if (col != null) {
                        out.addProperty("outputColor", col.toString().toLowerCase());
                    }
                }
            } catch (Throwable ignored) {}
            return out;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private JsonObject readMekFactory(BlockEntity be) {
        if (!isMekanismTile(be)) return null;
        try {
            Class<?> facCls = Class.forName("mekanism.common.tile.factory.TileEntityFactory");
            if (!facCls.isInstance(be)) return null;
            JsonObject out = new JsonObject();
            boolean sorting = Boolean.TRUE.equals(facCls.getMethod("isSorting").invoke(be));
            Object fType = facCls.getMethod("getFactoryType").invoke(be);
            Object tier = facCls.getField("tier").get(be);
            out.addProperty("sorting", sorting);
            out.addProperty("factoryType", fType != null ? fType.toString().toLowerCase() : "unknown");
            out.addProperty("tier", tier != null ? tier.toString().toLowerCase() : "basic");
            try {
                Object progField = facCls.getField("progress").get(be);
                if (progField instanceof int[] progArr) {
                    Method getScaled = facCls.getMethod("getScaledProgress", int.class, int.class);
                    JsonArray pArr = new JsonArray();
                    for (int i = 0; i < progArr.length; i++) {
                        double scaled = ((Number) getScaled.invoke(be, i, 100)).doubleValue();
                        double ratio = Math.max(0.0, Math.min(1.0, scaled / 100.0));
                        pArr.add(ratio);
                    }
                    out.add("processProgress", pArr);
                }
            } catch (Throwable ignored) {}
            return out;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private JsonObject readMekRedstone(BlockEntity be) {
        if (!isMekanismTile(be)) return null;
        try {
            Class<?> rsCls = Class.forName("mekanism.common.tile.interfaces.IRedstoneControl");
            if (!rsCls.isInstance(be)) return null;
            Object cur = rsCls.getMethod("getControlType").invoke(be);
            if (cur == null) return null;
            JsonObject out = new JsonObject();
            out.addProperty("mode", cur.toString().toLowerCase());
            try {
                out.addProperty("powered", Boolean.TRUE.equals(rsCls.getMethod("isPowered").invoke(be)));
            } catch (Throwable ignored) {}
            JsonArray modesArr = new JsonArray();
            Class<?> rcEnum = Class.forName("mekanism.common.tile.interfaces.IRedstoneControl$RedstoneControl");
            Method supports = rsCls.getMethod("supportsMode", rcEnum);
            Object[] values = rcEnum.getEnumConstants();
            if (values != null) {
                for (Object v : values) {
                    if (Boolean.TRUE.equals(supports.invoke(be, v))) {
                        modesArr.add(v.toString().toLowerCase());
                    }
                }
            }
            out.add("supportedModes", modesArr);
            return out;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /** Returns true for explicit Web-side container UIs (e.g. Create Basin, AE2 internal tiles, AE2 cable-bus parts, AE2 Interface/PatternProvider, Functional Storage, Flux, known block IDs). */
    public boolean isExplicitWebGui(ServerLevel level, BlockPos pos, Direction face) {
        pos = resolveMainPos(level, pos);
        BlockState state = level.getBlockState(pos);
        if (state.isAir()) return false;
        String blockId = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
        if (KNOWN_GUI_BLOCK_IDS.contains(blockId)) return true;
        BlockEntity be = level.getBlockEntity(pos);
        if (be == null) return false;
        if (isAe2InternalGuiTile(be)) return true;
        if (isAe2ConfigurableBlockEntity(be)) return true;
        if (isFunctionalDrawer(be)) return true;
        if (isAe2CableBus(be)) {
            Object part = face != null ? resolveAe2CablePartStrict(be, face) : null;
            return isAe2GuiPart(part);
        }
        String cn = be.getClass().getName();
        if (cn.startsWith("sonar.fluxnetworks.")) return true;
        return KNOWN_GUI_CLASSES.contains(cn);
    }

    /** Strict check: does this block actually have a player-openable GUI (never based solely on capabilities)? */
    public boolean hasRealGui(ServerLevel level, BlockPos pos, Direction face) {
        pos = resolveMainPos(level, pos);
        BlockState state = level.getBlockState(pos);
        if (state.isAir()) return false;
        BlockEntity be = level.getBlockEntity(pos);
        if (be != null && isItemDisplayHost(level, be)) return false;
        if (isMekanismTile(be)) {
            return mekanismBlockHasGui(state, be);
        }
        if (isExplicitWebGui(level, pos, face)) return true;
        if (be instanceof MenuProvider) return true;
        try {
            if (state.getMenuProvider(level, pos) != null) return true;
        } catch (Throwable ignored) {}
        return false;
    }

    /** True if buildMenuState can produce a meaningful menu payload (typically called after a real menu opened). */
    public boolean canBuildMenu(ServerLevel level, BlockPos pos, Direction face) {
        pos = resolveMainPos(level, pos);
        BlockState state = level.getBlockState(pos);
        if (state.isAir()) return false;
        BlockEntity be = level.getBlockEntity(pos);
        if (be != null && isItemDisplayHost(level, be)) return false;
        if (isMekanismTile(be)) return mekanismBlockHasGui(state, be);
        if (isExplicitWebGui(level, pos, face)) return true;
        if (be == null) return state.getMenuProvider(level, pos) != null;
        if (be instanceof Container || be instanceof MenuProvider) return true;
        if (resolveItemHandler(level, pos, face) != null) return true;
        if (resolveEnergy(level, pos) != null) return true;
        return resolveFluids(level, pos) != null;
    }

    public boolean isDefinitelyGui(ServerLevel level, BlockPos pos, Direction face) {
        return hasRealGui(level, pos, face);
    }

    private boolean isKnownGuiBlock(ServerLevel level, BlockPos pos, BlockEntity be) {
        if (be == null) return false;
        if (isMekanismTile(be)) return mekanismBlockHasGui(be.getBlockState(), be);
        if (isAe2InternalGuiTile(be)) return true;
        String cn = be.getClass().getName();
        if (cn.startsWith("sonar.fluxnetworks.")) return true;
        if (cn.startsWith("me.desht.pneumaticcraft.") && be instanceof MenuProvider) return true;
        if (KNOWN_GUI_CLASSES.contains(cn)) return true;
        String blockId = BuiltInRegistries.BLOCK.getKey(be.getBlockState().getBlock()).toString();
        return KNOWN_GUI_BLOCK_IDS.contains(blockId);
    }

    private boolean hasRealMenu(BlockEntity be) {
        if (!(be instanceof net.minecraft.world.MenuProvider provider)) return false;
        if (Boolean.TRUE.equals(menuProbeCache.get(be.getClass()))) return true;
        try {
            ServerLevel level = be.getLevel() instanceof ServerLevel sl ? sl : activeLevel();
            ServerPlayer player = playerService.resolvePlayer(level);
            if (provider.createMenu(0, player.getInventory(), player) != null) {
                // Only cache positives: a failed probe (e.g. FakePlayer not ready yet) must be retried later.
                menuProbeCache.put(be.getClass(), Boolean.TRUE);
                return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private boolean hasRealEnergy(ServerLevel level, BlockPos pos) {
        IEnergyStorage energy = resolveEnergy(level, pos);
        if (energy == null) return false;
        try {
            return energy.getMaxEnergyStored() > 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean hasRealFluid(ServerLevel level, BlockPos pos) {
        IFluidHandler fluids = resolveFluids(level, pos);
        if (fluids == null) return false;
        try {
            int tanks = fluids.getTanks();
            for (int i = 0; i < tanks; i++) {
                if (fluids.getTankCapacity(i) > 0) return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private boolean isDisplayCandidate(BlockEntity be, String blockId) {
        Class<?> cls = be.getClass();
        Boolean cached = displayCandidateCache.get(cls);
        if (cached != null) return cached;
        boolean candidate = computeDisplayCandidate(cls, blockId);
        displayCandidateCache.put(cls, candidate);
        return candidate;
    }

    private static boolean computeDisplayCandidate(Class<?> cls, String blockId) {
        if (KNOWN_DISPLAY_CLASSES.contains(cls.getName())) return true;
        if (KNOWN_DISPLAY_BLOCK_IDS.contains(blockId)) return true;
        for (Class<?> cur = cls; cur != null && cur != Object.class; cur = cur.getSuperclass()) {
            if (DISPLAY_BASE_CLASSES.contains(cur.getName())) return true;
        }
        if (containsDisplayKeyword(cls.getSimpleName(), true)) return true;
        int colon = blockId.indexOf(':');
        String path = colon >= 0 ? blockId.substring(colon + 1) : blockId;
        return containsDisplayKeyword(path, false);
    }

    private static boolean containsDisplayKeyword(String name, boolean camelCase) {
        if (name == null || name.isEmpty()) return false;
        StringBuilder token = new StringBuilder();
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (!Character.isLetterOrDigit(c)) {
                if (isDisplayKeyword(token)) return true;
                token.setLength(0);
                continue;
            }
            if (camelCase && Character.isUpperCase(c) && token.length() > 0) {
                if (isDisplayKeyword(token)) return true;
                token.setLength(0);
            }
            token.append(Character.toLowerCase(c));
        }
        return isDisplayKeyword(token);
    }

    private static boolean isDisplayKeyword(StringBuilder token) {
        return token.length() > 0 && DISPLAY_KEYWORDS.contains(token.toString());
    }

    public boolean isItemDisplayHost(ServerLevel level, BlockEntity be) {
        if (be == null || level == null) return false;
        String blockId = BuiltInRegistries.BLOCK.getKey(be.getBlockState().getBlock()).toString();
        if (blockId.startsWith("minecraft:")) return false;
        if (!isDisplayCandidate(be, blockId)) return false;
        if (isKnownGuiBlock(level, be.getBlockPos(), be)) return false;
        if (hasRealMenu(be)) return false;
        boolean exempt = KNOWN_DISPLAY_EXEMPT_CLASSES.contains(be.getClass().getName());
        if (!exempt) {
            if (be instanceof Container container) {
                try {
                    if (container.getContainerSize() > 1) return false;
                } catch (Throwable ignored) {}
            }
            if (hasRealEnergy(level, be.getBlockPos())) return false;
            if (hasRealFluid(level, be.getBlockPos())) return false;
            if (containerSlotCount(level, be) > 1) return false;
        }
        return readDisplayedStack(level, be) != null;
    }

    public ItemStack readDisplayedStack(ServerLevel level, BlockEntity be) {
        if (be == null) return null;
        ItemStack stack = tryStackMethod(be, "getDisplayedItem");
        if (stack != null) return stack;
        stack = tryStackMethod(be, "getDisplayedStack");
        if (stack != null) return stack;
        stack = tryStackMethod(be, "getStack");
        if (stack != null) return stack;
        stack = tryStackMethod(be, "getTheItem");
        if (stack != null) return stack;
        stack = tryStackMethod(be, "getItem");
        if (stack != null && ((level != null && containerSlotCount(level, be) > 0) || KNOWN_DISPLAY_EXEMPT_CLASSES.contains(be.getClass().getName()))) {
            return stack;
        }
        stack = tryIntStackMethod(be, "getItem", 0);
        if (stack != null) return stack;
        stack = tryIntStackMethod(be, "getStackInSlot", 0);
        if (stack != null) return stack;
        stack = firstStackFromHandler(invokeNoArg(be, "getInventory"));
        if (stack != null) return stack;
        stack = firstStackFromHandler(invokeNoArg(be, "getItemHandler"));
        if (stack != null) return stack;
        stack = firstStackFromHandler(invokeWithDirection(be, "getItemHandler"));
        if (stack != null) return stack;
        if (level != null) {
            try {
                stack = firstStackFromHandler(resolveItemHandler(level, be.getBlockPos(), null));
                if (stack != null) return stack;
            } catch (Throwable ignored) {}
        }
        for (String name : new String[] { "displayedStack", "stack", "heldItem" }) {
            stack = readItemStackField(be, name);
            if (stack != null) return stack;
        }
        for (String name : new String[] { "itemHandler", "handler", "inventory" }) {
            stack = firstStackFromHandler(readField(be, name));
            if (stack != null) return stack;
        }
        return null;
    }

    private int containerSlotCount(ServerLevel level, BlockEntity be) {
        int max = 0;
        try {
            if (be instanceof Container container) max = Math.max(max, container.getContainerSize());
        } catch (Throwable ignored) {}
        try {
            IItemHandler handler = resolveItemHandler(level, be.getBlockPos(), null);
            if (handler != null) max = Math.max(max, handler.getSlots());
        } catch (Throwable ignored) {}
        max = Math.max(max, handlerSlots(invokeNoArg(be, "getItemHandler")));
        max = Math.max(max, handlerSlots(invokeWithDirection(be, "getItemHandler")));
        max = Math.max(max, handlerSlots(invokeNoArg(be, "getInventory")));
        max = Math.max(max, handlerSlots(readField(be, "itemHandler")));
        max = Math.max(max, handlerSlots(readField(be, "handler")));
        max = Math.max(max, handlerSlots(readField(be, "inventory")));
        return max;
    }

    private static int handlerSlots(Object obj) {
        if (obj == null) return 0;
        if (obj instanceof IItemHandler handler) {
            try {
                return handler.getSlots();
            } catch (Throwable ignored) {
                return 0;
            }
        }
        if (obj instanceof Container container) {
            try {
                return container.getContainerSize();
            } catch (Throwable ignored) {
                return 0;
            }
        }
        try {
            Object slots = obj.getClass().getMethod("getSlots").invoke(obj);
            if (slots instanceof Number n) return n.intValue();
        } catch (Throwable ignored) {}
        try {
            Object size = obj.getClass().getMethod("getContainerSize").invoke(obj);
            if (size instanceof Number n) return n.intValue();
        } catch (Throwable ignored) {}
        return 0;
    }

    private static ItemStack firstStackFromHandler(Object obj) {
        if (obj == null) return null;
        if (obj instanceof IItemHandler handler) {
            try {
                if (handler.getSlots() == 1) return handler.getStackInSlot(0);
            } catch (Throwable ignored) {
                return null;
            }
        }
        if (obj instanceof Container container) {
            try {
                if (container.getContainerSize() == 1) return container.getItem(0);
            } catch (Throwable ignored) {
                return null;
            }
        }
        try {
            Object slots = obj.getClass().getMethod("getSlots").invoke(obj);
            if (slots instanceof Number n && n.intValue() == 1) {
                Object value = obj.getClass().getMethod("getStackInSlot", int.class).invoke(obj, 0);
                if (value instanceof ItemStack stack) return stack;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static ItemStack tryStackMethod(BlockEntity be, String name) {
        try {
            Method method = be.getClass().getMethod(name);
            if (!ItemStack.class.isAssignableFrom(method.getReturnType())) return null;
            Object value = method.invoke(be);
            return value instanceof ItemStack stack ? stack : ItemStack.EMPTY;
        } catch (NoSuchMethodException e) {
            return null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static ItemStack tryIntStackMethod(BlockEntity be, String name, int index) {
        try {
            Method method = be.getClass().getMethod(name, int.class);
            if (!ItemStack.class.isAssignableFrom(method.getReturnType())) return null;
            Object value = method.invoke(be, index);
            return value instanceof ItemStack stack ? stack : ItemStack.EMPTY;
        } catch (NoSuchMethodException e) {
            return null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static Object invokeNoArg(Object target, String name) {
        if (target == null) return null;
        try {
            return target.getClass().getMethod(name).invoke(target);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static Object invokeWithDirection(Object target, String name) {
        if (target == null) return null;
        Method method;
        try {
            method = target.getClass().getMethod(name, Direction.class);
        } catch (Throwable ignored) {
            return null;
        }
        try {
            Object value = method.invoke(target, (Object) null);
            if (value != null) return value;
        } catch (Throwable ignored) {}
        for (Direction direction : Direction.values()) {
            try {
                Object value = method.invoke(target, direction);
                if (value != null) return value;
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private static Object readField(Object target, String name) {
        if (target == null) return null;
        for (Class<?> cls = target.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
            try {
                Field field = cls.getDeclaredField(name);
                field.setAccessible(true);
                return field.get(target);
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                return null;
            }
        }
        return null;
    }

    private static ItemStack readItemStackField(BlockEntity be, String name) {
        for (Class<?> cls = be.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
            try {
                Field field = cls.getDeclaredField(name);
                if (!ItemStack.class.isAssignableFrom(field.getType())) continue;
                field.setAccessible(true);
                Object value = field.get(be);
                return value instanceof ItemStack stack ? stack : ItemStack.EMPTY;
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                return null;
            }
        }
        return null;
    }

    private boolean isAe2InternalGuiTile(BlockEntity be) {
        if (be == null) return false;
        String cn = be.getClass().getName();
        return cn.endsWith(".DriveBlockEntity")
            || cn.contains("DriveBlockEntity")
            || cn.endsWith(".MEChestBlockEntity")
            || cn.endsWith(".InscriberBlockEntity")
            || cn.contains("InscriberBlockEntity");
    }

    private boolean isAe2CableBus(BlockEntity be) {
        return be != null && be.getClass().getName().endsWith(".CableBusBlockEntity");
    }

    private Object resolveAe2CablePartStrict(BlockEntity be, Direction face) {
        if (!isAe2CableBus(be) || face == null) return null;
        try {
            return be.getClass().getMethod("getPart", Direction.class).invoke(be, face);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private Object resolveAe2CablePart(BlockEntity be, Direction face) {
        if (!isAe2CableBus(be)) return null;
        try {
            Method getPart = be.getClass().getMethod("getPart", Direction.class);
            if (face != null) {
                return getPart.invoke(be, face);
            }
            for (Direction d : Direction.values()) {
                Object p = getPart.invoke(be, d);
                if (p != null) return p;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private String getAe2PartItemId(Object part) {
        if (part == null) return "";
        try {
            Object pi = part.getClass().getMethod("getPartItem").invoke(part);
            if (pi != null) {
                Object itemObj = pi.getClass().getMethod("asItem").invoke(pi);
                if (itemObj instanceof Item it) {
                    return BuiltInRegistries.ITEM.getKey(it).toString();
                }
            }
        } catch (Throwable ignored) {}
        return "";
    }

    private String getAe2PartDisplayName(Object part) {
        if (part == null) return "AE2 Part";
        try {
            Object pi = part.getClass().getMethod("getPartItem").invoke(part);
            if (pi != null) {
                Object itemObj = pi.getClass().getMethod("asItem").invoke(pi);
                if (itemObj instanceof Item it) {
                    return it.getDescription().getString();
                }
            }
        } catch (Throwable ignored) {}
        return "AE2 " + part.getClass().getSimpleName().replace("Part", "");
    }

    private Object getAe2InterfaceLogic(Object target) {
        if (target == null) return null;
        try {
            return target.getClass().getMethod("getInterfaceLogic").invoke(target);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private Object getAe2PatternProviderLogic(Object target) {
        if (target == null) return null;
        try {
            Object logic = target.getClass().getMethod("getLogic").invoke(target);
            if (logic != null) {
                logic.getClass().getMethod("getPatternInv");
                return logic;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private boolean isAe2ConfigurableBlockEntity(BlockEntity be) {
        if (be == null) return false;
        return getAe2InterfaceLogic(be) != null || getAe2PatternProviderLogic(be) != null;
    }

    private Object resolveAe2GuiHost(BlockEntity be, Direction face) {
        if (be == null) return null;
        if (isAe2CableBus(be)) {
            Object part = resolveAe2CablePart(be, face);
            return isAe2GuiPart(part) ? part : null;
        }
        if (isAe2ConfigurableBlockEntity(be)) return be;
        return null;
    }

    private Object getAe2ConfigInventory(Object part) {
        if (part == null) return null;
        try {
            Object cfg = part.getClass().getMethod("getConfig").invoke(part);
            if (cfg != null) return cfg;
        } catch (Throwable ignored) {}
        Object il = getAe2InterfaceLogic(part);
        if (il != null) {
            try {
                Object cfg = il.getClass().getMethod("getConfig").invoke(il);
                if (cfg != null) return cfg;
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private Object getAe2UpgradeInventory(Object part) {
        if (part == null) return null;
        try {
            Object upg = part.getClass().getMethod("getUpgrades").invoke(part);
            if (upg != null) {
                int sz = ((Number) upg.getClass().getMethod("size").invoke(upg)).intValue();
                if (sz > 0) return upg;
            }
        } catch (Throwable ignored) {}
        Object il = getAe2InterfaceLogic(part);
        if (il != null) {
            try {
                Object upg = il.getClass().getMethod("getUpgrades").invoke(il);
                if (upg != null) {
                    int sz = ((Number) upg.getClass().getMethod("size").invoke(upg)).intValue();
                    if (sz > 0) return upg;
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private Object getAe2ConfigManager(Object part) {
        if (part == null) return null;
        try {
            Object cm = part.getClass().getMethod("getConfigManager").invoke(part);
            if (cm != null) return cm;
        } catch (Throwable ignored) {}
        Object il = getAe2InterfaceLogic(part);
        if (il != null) {
            try {
                Object cm = il.getClass().getMethod("getConfigManager").invoke(il);
                if (cm != null) return cm;
            } catch (Throwable ignored) {}
        }
        Object ppl = getAe2PatternProviderLogic(part);
        if (ppl != null) {
            try {
                Object cm = ppl.getClass().getMethod("getConfigManager").invoke(ppl);
                if (cm != null) return cm;
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private boolean isAe2GuiPart(Object part) {
        if (part == null) return false;
        String cn = part.getClass().getName();
        if (cn.contains("CablePart") || cn.contains("QuartzFiber") || cn.contains("CableAnchor")) return false;
        return getAe2ConfigInventory(part) != null
            || getAe2UpgradeInventory(part) != null
            || getAe2InterfaceLogic(part) != null
            || getAe2PatternProviderLogic(part) != null
            || unwrapAe2Inventory(part) != null;
    }

    private int getAe2ConfigSize(Object configInv) {
        if (configInv == null) return 0;
        try {
            Object sz = configInv.getClass().getMethod("size").invoke(configInv);
            return sz instanceof Number n ? Math.max(0, n.intValue()) : 0;
        } catch (Throwable ignored) {
            return 0;
        }
    }

    private int getAe2AvailableConfigSlots(Object part, Object configInv, int total) {
        if (total <= 0) return 0;
        for (Class<?> cur = part.getClass(); cur != null && cur != Object.class; cur = cur.getSuperclass()) {
            try {
                Method m = cur.getDeclaredMethod("availableSlots");
                m.setAccessible(true);
                Object res = m.invoke(part);
                if (res instanceof Number n) {
                    return Math.max(1, Math.min(total, n.intValue()));
                }
            } catch (NoSuchMethodException ignored) {
            } catch (Throwable ignored) {
                break;
            }
        }
        // StorageBusPart / addon buses with Capacity Cards when availableSlots() isn't declared
        if (total > 18) {
            Object upg = getAe2UpgradeInventory(part);
            if (upg != null) {
                try {
                    Class<?> aeItems = Class.forName("appeng.core.definitions.AEItems");
                    Object capDef = aeItems.getField("CAPACITY_CARD").get(null);
                    int capCards = ((Number) upg.getClass().getMethod("getInstalledUpgrades", net.minecraft.world.level.ItemLike.class).invoke(upg, capDef)).intValue();
                    return Math.max(18, Math.min(total, 18 + capCards * 9));
                } catch (Throwable ignored) {}
            }
        }
        return total;
    }

    private String classifyAe2PartKind(Object part, String itemId) {
        String s = (part.getClass().getSimpleName() + " " + itemId).toLowerCase();
        if (s.contains("export_bus") || s.contains("exportbus")) return "export_bus";
        if (s.contains("import_bus") || s.contains("importbus")) return "import_bus";
        if (s.contains("storage_bus") || s.contains("storagebus")) return "storage_bus";
        if (s.contains("pattern_provider") || s.contains("patternprovider")) return "pattern_provider";
        if (s.contains("interface")) return "interface";
        if (s.contains("level_emitter") || s.contains("levelemitter")) return "level_emitter";
        if (s.contains("formation_plane") || s.contains("formationplane")) return "formation_plane";
        return "generic";
    }

    private boolean ae2PartHasPriority(Object part) {
        if (part == null) return false;
        try {
            part.getClass().getMethod("getPriority");
            part.getClass().getMethod("setPriority", int.class);
            return true;
        } catch (Throwable ignored) {}
        Object il = getAe2InterfaceLogic(part);
        if (il != null) return true;
        Object ppl = getAe2PatternProviderLogic(part);
        return ppl != null;
    }

    private JsonObject readAe2ConfigSlotItem(Object configInv, int index) {
        if (configInv == null) return null;
        try {
            Object gs = configInv.getClass().getMethod("getStack", int.class).invoke(configInv, index);
            if (gs == null) return null;
            Object what = gs.getClass().getMethod("what").invoke(gs);
            if (what == null) return null;
            Object idObj = what.getClass().getMethod("getId").invoke(what);
            if (idObj == null) return null;
            long amt = 1L;
            try {
                Object a = gs.getClass().getMethod("amount").invoke(gs);
                if (a instanceof Number n) amt = Math.max(1L, n.longValue());
            } catch (Throwable ignored) {}
            JsonObject it = new JsonObject();
            it.addProperty("id", idObj.toString());
            it.addProperty("count", (int) Math.min(Integer.MAX_VALUE, amt));
            return it;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void setAe2ConfigSlot(Object configInv, int slotIndex, String itemId) {
        setAe2ConfigSlot(configInv, slotIndex, itemId, 1L);
    }

    private void setAe2ConfigSlot(Object configInv, int slotIndex, String itemId, long amount) {
        if (configInv == null) throw new IllegalStateException("该部件不支持过滤配置");
        int size = getAe2ConfigSize(configInv);
        if (slotIndex < 0 || slotIndex >= size) throw new IllegalArgumentException("无效的过滤槽位 #" + slotIndex);
        long safeAmt = Math.max(1L, Math.min(64L * 1024L, amount));
        try {
            Class<?> gsCls = Class.forName("appeng.api.stacks.GenericStack");
            Class<?> aeKeyCls = Class.forName("appeng.api.stacks.AEKey");
            Method setStack = configInv.getClass().getMethod("setStack", int.class, gsCls);
            if (itemId == null || itemId.isBlank()) {
                setStack.invoke(configInv, slotIndex, (Object) null);
                return;
            }
            ResourceLocation rl = ResourceLocation.tryParse(itemId);
            if (rl == null) throw new IllegalArgumentException("无效的物品/流体 ID：" + itemId);
            Object gs = null;
            var itemOpt = BuiltInRegistries.ITEM.getOptional(rl);
            if (itemOpt.isPresent() && itemOpt.get() != Items.AIR) {
                Class<?> itemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
                Object ik = itemKeyCls.getMethod("of", ItemStack.class).invoke(null, new ItemStack(itemOpt.get(), 1));
                if (ik != null) {
                    long maxAmt = safeAmt;
                    try {
                        Object m = configInv.getClass().getMethod("getMaxAmount", aeKeyCls).invoke(configInv, ik);
                        if (m instanceof Number n && n.longValue() > 0) {
                            maxAmt = Math.min(safeAmt, n.longValue());
                        }
                    } catch (Throwable ignored) {}
                    gs = gsCls.getConstructor(aeKeyCls, long.class).newInstance(ik, Math.max(1L, maxAmt));
                }
            } else {
                var fluidOpt = BuiltInRegistries.FLUID.getOptional(rl);
                if (fluidOpt.isPresent()) {
                    Class<?> fluidKeyCls = Class.forName("appeng.api.stacks.AEFluidKey");
                    Object fk = fluidKeyCls.getMethod("of", net.minecraft.world.level.material.Fluid.class).invoke(null, fluidOpt.get());
                    if (fk != null) {
                        long fluidAmt = amount > 1L ? safeAmt : 1000L;
                        gs = gsCls.getConstructor(aeKeyCls, long.class).newInstance(fk, fluidAmt);
                    }
                }
            }
            if (gs == null) throw new IllegalArgumentException("找不到物品或流体：" + itemId);
            setStack.invoke(configInv, slotIndex, gs);
        } catch (IllegalArgumentException | IllegalStateException e) {
            throw e;
        } catch (Throwable t) {
            Throwable cause = t.getCause() != null ? t.getCause() : t;
            throw new IllegalStateException("设置过滤槽失败：" + (cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName()));
        }
    }

    private JsonArray readAe2Settings(Object part) {
        JsonArray arr = new JsonArray();
        Object cm = getAe2ConfigManager(part);
        if (cm == null) return arr;
        try {
            Object settingsObj = cm.getClass().getMethod("getSettings").invoke(cm);
            if (!(settingsObj instanceof java.util.Collection<?> settings)) return arr;
            Class<?> settingCls = Class.forName("appeng.api.config.Setting");
            Method getSetting = cm.getClass().getMethod("getSetting", settingCls);
            Method getName = settingCls.getMethod("getName");
            Method getValues = settingCls.getMethod("getValues");
            for (Object s : settings) {
                if (s == null) continue;
                String key = String.valueOf(getName.invoke(s));
                Object cur = getSetting.invoke(cm, s);
                if (cur == null) continue;
                JsonObject so = new JsonObject();
                so.addProperty("key", key);
                so.addProperty("value", cur.toString());
                JsonArray opts = new JsonArray();
                Object valsObj = getValues.invoke(s);
                if (valsObj instanceof java.util.Collection<?> vals) {
                    for (Object v : vals) {
                        if (v != null) opts.add(v.toString());
                    }
                }
                so.add("options", opts);
                arr.add(so);
            }
        } catch (Throwable ignored) {}
        return arr;
    }

    private IItemHandler wrapInternalInventoryReflectively(final Object internalInv) {
        try {
            final Method sizeM = internalInv.getClass().getMethod("size");
            final Method getStackM = internalInv.getClass().getMethod("getStackInSlot", int.class);
            final Method insertM = internalInv.getClass().getMethod("insertItem", int.class, ItemStack.class, boolean.class);
            final Method extractM = internalInv.getClass().getMethod("extractItem", int.class, int.class, boolean.class);
            final Method limitM = internalInv.getClass().getMethod("getSlotLimit", int.class);
            final Method validM = internalInv.getClass().getMethod("isItemValid", int.class, ItemStack.class);
            int slots = ((Number) sizeM.invoke(internalInv)).intValue();
            if (slots <= 0) return null;
            return new IItemHandler() {
                @Override
                public int getSlots() {
                    try {
                        return ((Number) sizeM.invoke(internalInv)).intValue();
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 InternalInventory.size() failed: {}", t.toString());
                        return 0;
                    }
                }

                @Override
                public ItemStack getStackInSlot(int slot) {
                    try {
                        Object res = getStackM.invoke(internalInv, slot);
                        return res instanceof ItemStack is ? is : ItemStack.EMPTY;
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 InternalInventory.getStackInSlot({}) failed: {}", slot, t.toString());
                        return ItemStack.EMPTY;
                    }
                }

                @Override
                public ItemStack insertItem(int slot, ItemStack stack, boolean simulate) {
                    try {
                        Object res = insertM.invoke(internalInv, slot, stack, simulate);
                        return res instanceof ItemStack is ? is : stack;
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 InternalInventory.insertItem({}) failed: {}", slot, t.toString());
                        return stack;
                    }
                }

                @Override
                public ItemStack extractItem(int slot, int amount, boolean simulate) {
                    try {
                        Object res = extractM.invoke(internalInv, slot, amount, simulate);
                        return res instanceof ItemStack is ? is : ItemStack.EMPTY;
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 InternalInventory.extractItem({}) failed: {}", slot, t.toString());
                        return ItemStack.EMPTY;
                    }
                }

                @Override
                public int getSlotLimit(int slot) {
                    try {
                        return ((Number) limitM.invoke(internalInv, slot)).intValue();
                    } catch (Throwable t) {
                        return 64;
                    }
                }

                @Override
                public boolean isItemValid(int slot, ItemStack stack) {
                    try {
                        return Boolean.TRUE.equals(validM.invoke(internalInv, slot, stack));
                    } catch (Throwable t) {
                        return false;
                    }
                }
            };
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to wrap AE2 InternalInventory {}: {}", internalInv.getClass().getName(), t.toString());
            return null;
        }
    }

    private IItemHandler internalInvToHandler(Object internalInv) {
        if (internalInv == null) return null;
        try {
            Object handler = internalInv.getClass().getMethod("toItemHandler").invoke(internalInv);
            if (handler instanceof IItemHandler ih && ih.getSlots() > 0) {
                return ih;
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 InternalInventory.toItemHandler() failed on {}: {}", internalInv.getClass().getName(), t.toString());
        }
        return wrapInternalInventoryReflectively(internalInv);
    }

    private IItemHandler wrapGenericStackInvAsItemHandler(final Object genericInv) {
        if (genericInv == null) return null;
        try {
            final Method sizeM = genericInv.getClass().getMethod("size");
            final Method getStackM = genericInv.getClass().getMethod("getStack", int.class);
            final Class<?> aeKeyCls = Class.forName("appeng.api.stacks.AEKey");
            final Class<?> aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
            final Class<?> actionableCls = Class.forName("appeng.api.config.Actionable");
            final Object actModulate = actionableCls.getField("MODULATE").get(null);
            final Object actSimulate = actionableCls.getField("SIMULATE").get(null);
            final Method itemKeyOf = aeItemKeyCls.getMethod("of", ItemStack.class);
            final Method itemKeyToStack = aeItemKeyCls.getMethod("toStack", int.class);
            final Method insertM = genericInv.getClass().getMethod("insert", int.class, aeKeyCls, long.class, actionableCls);
            final Method extractM = genericInv.getClass().getMethod("extract", int.class, aeKeyCls, long.class, actionableCls);
            final Method gsWhatM = Class.forName("appeng.api.stacks.GenericStack").getMethod("what");
            final Method gsAmtM = Class.forName("appeng.api.stacks.GenericStack").getMethod("amount");
            int slots = ((Number) sizeM.invoke(genericInv)).intValue();
            if (slots <= 0) return null;
            return new IItemHandler() {
                @Override
                public int getSlots() {
                    try { return ((Number) sizeM.invoke(genericInv)).intValue(); } catch (Throwable t) { return 0; }
                }

                @Override
                public ItemStack getStackInSlot(int slot) {
                    try {
                        Object gs = getStackM.invoke(genericInv, slot);
                        if (gs == null) return ItemStack.EMPTY;
                        Object what = gsWhatM.invoke(gs);
                        if (!aeItemKeyCls.isInstance(what)) return ItemStack.EMPTY;
                        long amt = ((Number) gsAmtM.invoke(gs)).longValue();
                        if (amt <= 0) return ItemStack.EMPTY;
                        Object st = itemKeyToStack.invoke(what, (int) Math.min(Integer.MAX_VALUE, amt));
                        return st instanceof ItemStack is ? is : ItemStack.EMPTY;
                    } catch (Throwable t) {
                        return ItemStack.EMPTY;
                    }
                }

                @Override
                public ItemStack insertItem(int slot, ItemStack stack, boolean simulate) {
                    if (stack.isEmpty()) return ItemStack.EMPTY;
                    try {
                        Object key = itemKeyOf.invoke(null, stack);
                        if (key == null) return stack;
                        long inserted = ((Number) insertM.invoke(genericInv, slot, key, (long) stack.getCount(), simulate ? actSimulate : actModulate)).longValue();
                        if (inserted <= 0) return stack;
                        if (inserted >= stack.getCount()) return ItemStack.EMPTY;
                        return stack.copyWithCount(stack.getCount() - (int) inserted);
                    } catch (Throwable t) {
                        return stack;
                    }
                }

                @Override
                public ItemStack extractItem(int slot, int amount, boolean simulate) {
                    if (amount <= 0) return ItemStack.EMPTY;
                    try {
                        Object gs = getStackM.invoke(genericInv, slot);
                        if (gs == null) return ItemStack.EMPTY;
                        Object what = gsWhatM.invoke(gs);
                        if (!aeItemKeyCls.isInstance(what)) return ItemStack.EMPTY;
                        long extracted = ((Number) extractM.invoke(genericInv, slot, what, (long) amount, simulate ? actSimulate : actModulate)).longValue();
                        if (extracted <= 0) return ItemStack.EMPTY;
                        Object st = itemKeyToStack.invoke(what, (int) Math.min(Integer.MAX_VALUE, extracted));
                        return st instanceof ItemStack is ? is : ItemStack.EMPTY;
                    } catch (Throwable t) {
                        return ItemStack.EMPTY;
                    }
                }

                @Override
                public int getSlotLimit(int slot) {
                    return 64;
                }

                @Override
                public boolean isItemValid(int slot, ItemStack stack) {
                    return !stack.isEmpty();
                }
            };
        } catch (Throwable t) {
            return null;
        }
    }

    private IItemHandler unwrapAe2Inventory(Object target) {
        if (target == null) return null;
        String cn = target.getClass().getName();
        // Pattern Providers (AE2, ExtendedAE, AdvancedAE, MEGA Cells): expose logic.getPatternInv()!
        Object ppLogic = getAe2PatternProviderLogic(target);
        if (ppLogic != null) {
            try {
                Object patInv = ppLogic.getClass().getMethod("getPatternInv").invoke(ppLogic);
                IItemHandler ih = internalInvToHandler(patInv);
                if (ih != null) return ih;
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 getPatternInv() failed on {}: {}", cn, t.toString());
            }
        }
        // ME Interfaces (AE2, ExtendedAE, Oversize, MEGA Cells): expose interfaceLogic.getStorage()!
        Object ifaceLogic = getAe2InterfaceLogic(target);
        if (ifaceLogic != null) {
            try {
                Object storageInv = ifaceLogic.getClass().getMethod("getStorage").invoke(ifaceLogic);
                IItemHandler ih = wrapGenericStackInvAsItemHandler(storageInv);
                if (ih != null) return ih;
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 InterfaceLogic.getStorage() failed on {}: {}", cn, t.toString());
            }
        }
        // MEChestBlockEntity: getInternalInventory() is CombinedInternalInventory([inputInventory, cellInventory]).
        // Expose ONLY the true cell bay slot (slot 1 / exposed front inventory) as slot 0.
        if (cn.endsWith(".MEChestBlockEntity")) {
            try {
                Method getFront = target.getClass().getMethod("getFront");
                Object front = getFront.invoke(target);
                Method getExposed = target.getClass().getDeclaredMethod("getExposedInventoryForSide", Direction.class);
                getExposed.setAccessible(true);
                Object cellInv = getExposed.invoke(target, front);
                IItemHandler ih = internalInvToHandler(cellInv);
                if (ih != null) return ih;
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] MEChest getExposedInventoryForSide failed: {}", t.toString());
            }
            try {
                Object combined = target.getClass().getMethod("getInternalInventory").invoke(target);
                if (combined != null) {
                    Object cellSub = combined.getClass().getMethod("getSlotInv", int.class).invoke(combined, 1);
                    IItemHandler ih = internalInvToHandler(cellSub);
                    if (ih != null) return ih;
                }
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] MEChest getSlotInv(1) failed: {}", t.toString());
            }
        }
        try {
            Method getInv = target.getClass().getMethod("getInternalInventory");
            Object internalInv = getInv.invoke(target);
            IItemHandler ih = internalInvToHandler(internalInv);
            if (ih != null) return ih;
        } catch (NoSuchMethodException ignored) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] AE2 {} has no getInternalInventory()", cn);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 getInternalInventory() failed on {}: {}", cn, t.toString());
        }
        try {
            Object logic = target.getClass().getMethod("getLogic").invoke(target);
            if (logic != null) {
                Object internalInv = logic.getClass().getMethod("getInternalInventory").invoke(logic);
                IItemHandler ih = internalInvToHandler(internalInv);
                if (ih != null) return ih;
            }
        } catch (NoSuchMethodException ignored) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] AE2 {} has no getLogic().getInternalInventory()", cn);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] AE2 getLogic().getInternalInventory() failed on {}: {}", cn, t.toString());
        }
        return null;
    }

    public JsonObject buildMenuState(ServerLevel level, BlockPos pos) {
        return buildMenuState(level, pos, null);
    }

    public JsonObject buildMenuState(ServerLevel level, BlockPos pos, Direction face) {
        pos = resolveMainPos(level, pos);
        BlockState state = level.getBlockState(pos);
        BlockEntity be = level.getBlockEntity(pos);
        String blockId = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();

        String title = state.getBlock().getName().getString();
        if (be instanceof Nameable nameable && nameable.hasCustomName()) {
            title = nameable.getDisplayName().getString();
        }
        Object ae2PartObj = null;
        String ae2PartItemId = "";
        if (isAe2CableBus(be)) {
            ae2PartObj = resolveAe2CablePart(be, face);
            if (ae2PartObj != null) {
                ae2PartItemId = getAe2PartItemId(ae2PartObj);
                if (!ae2PartItemId.isBlank()) {
                    blockId = ae2PartItemId;
                }
                title = getAe2PartDisplayName(ae2PartObj);
            }
        }
        Object ae2GuiHost = (ae2PartObj != null && isAe2GuiPart(ae2PartObj))
            ? ae2PartObj
            : (isAe2ConfigurableBlockEntity(be) ? be : null);

        JsonObject posObj = new JsonObject();
        posObj.addProperty("x", pos.getX());
        posObj.addProperty("y", pos.getY());
        posObj.addProperty("z", pos.getZ());

        JsonObject out = new JsonObject();
        out.add("pos", posObj);
        out.addProperty("blockId", blockId);
        out.addProperty("title", title);
        if (face != null) out.addProperty("face", face.getName());
        boolean isMek = isMekanismTile(be);
        Object mekMb = isMek ? getMekMultiblockData(be) : null;
        Object mekDataSource = mekMb != null ? mekMb : be;
        out.addProperty("uiStyle", isMek ? "mekanism" : "generic");

        IEnergyStorage energy = resolveEnergy(level, pos);
        if (energy != null && energy.getMaxEnergyStored() > 0) {
            JsonObject eObj = new JsonObject();
            eObj.addProperty("stored", energy.getEnergyStored());
            eObj.addProperty("capacity", energy.getMaxEnergyStored());
            eObj.addProperty("unit", "FE");
            out.add("energy", eObj);
        } else if (isMek) {
            try {
                Method m = mekDataSource.getClass().getMethod("getEnergyContainers", Direction.class);
                Object res = m.invoke(mekDataSource, (Object) null);
                if (res instanceof List<?> containers && !containers.isEmpty()) {
                    Object ec = containers.get(0);
                    double storedJ = ((Number) ec.getClass().getMethod("getEnergy").invoke(ec)).doubleValue();
                    double maxJ = ((Number) ec.getClass().getMethod("getMaxEnergy").invoke(ec)).doubleValue();
                    if (maxJ > 0) {
                        JsonObject eObj = new JsonObject();
                        eObj.addProperty("stored", Math.round(storedJ / 2.5));
                        eObj.addProperty("capacity", Math.round(maxJ / 2.5));
                        eObj.addProperty("unit", "FE");
                        out.add("energy", eObj);
                    }
                }
            } catch (Throwable ignored) {}
        }

        if (isMek) {
            try {
                Method m = mekDataSource.getClass().getMethod("getChemicalTanks", Direction.class);
                Object res = m.invoke(mekDataSource, (Object) null);
                if (res instanceof List<?> tanks && !tanks.isEmpty()) {
                    JsonArray cArr = new JsonArray();
                    int cIdx = 0;
                    for (Object tank : tanks) {
                        long cap = ((Number) tank.getClass().getMethod("getCapacity").invoke(tank)).longValue();
                        if (cap <= 0) continue;
                        long stored = ((Number) tank.getClass().getMethod("getStored").invoke(tank)).longValue();
                        Object type = tank.getClass().getMethod("getType").invoke(tank);
                        String chemId = "mekanism:empty";
                        String chemName = "空槽";
                        String hexColor = "#7c4dff";
                        if (stored > 0 && type != null) {
                            try {
                                Object rn = type.getClass().getMethod("getRegistryName").invoke(type);
                                if (rn != null) chemId = rn.toString();
                            } catch (Throwable ignored) {}
                            try {
                                Object comp = type.getClass().getMethod("getTextComponent").invoke(type);
                                if (comp != null) chemName = comp.toString();
                                if (comp instanceof net.minecraft.network.chat.Component c) chemName = c.getString();
                            } catch (Throwable ignored) {}
                            try {
                                int tint = ((Number) type.getClass().getMethod("getTint").invoke(type)).intValue();
                                hexColor = String.format("#%06x", tint & 0xFFFFFF);
                            } catch (Throwable ignored) {}
                        }
                        JsonObject cObj = new JsonObject();
                        cObj.addProperty("id", chemId);
                        cObj.addProperty("name", chemName);
                        cObj.addProperty("amount", stored);
                        cObj.addProperty("capacity", cap);
                        cObj.addProperty("color", hexColor);
                        cObj.addProperty("index", cIdx++);
                        cArr.add(cObj);
                    }
                    if (!cArr.isEmpty()) out.add("chemicals", cArr);
                }
            } catch (Throwable ignored) {}
        }

        IFluidHandler fluids = resolveFluids(level, pos);
        if (fluids != null && fluids.getTanks() > 0) {
            JsonArray fArr = new JsonArray();
            for (int t = 0; t < fluids.getTanks(); t++) {
                FluidStack fs = fluids.getFluidInTank(t);
                int cap = fluids.getTankCapacity(t);
                if (cap <= 0) continue;
                JsonObject fObj = new JsonObject();
                fObj.addProperty("id", fs.isEmpty() ? "minecraft:empty" : BuiltInRegistries.FLUID.getKey(fs.getFluid()).toString());
                fObj.addProperty("amount", fs.getAmount());
                fObj.addProperty("capacity", cap);
                fArr.add(fObj);
            }
            if (!fArr.isEmpty()) out.add("fluids", fArr);
        } else if (mekMb != null) {
            try {
                Method m = mekMb.getClass().getMethod("getFluidTanks", Direction.class);
                Object res = m.invoke(mekMb, (Object) null);
                if (res instanceof List<?> tanks && !tanks.isEmpty()) {
                    JsonArray fArr = new JsonArray();
                    for (Object tank : tanks) {
                        int cap = ((Number) tank.getClass().getMethod("getCapacity").invoke(tank)).intValue();
                        if (cap <= 0) continue;
                        Object fsObj = tank.getClass().getMethod("getFluid").invoke(tank);
                        if (fsObj instanceof FluidStack fs) {
                            JsonObject fObj = new JsonObject();
                            fObj.addProperty("id", fs.isEmpty() ? "minecraft:empty" : BuiltInRegistries.FLUID.getKey(fs.getFluid()).toString());
                            fObj.addProperty("amount", fs.getAmount());
                            fObj.addProperty("capacity", cap);
                            fArr.add(fObj);
                        }
                    }
                    if (!fArr.isEmpty()) out.add("fluids", fArr);
                }
            } catch (Throwable ignored) {}
        }

        if (be != null) {
            try {
                if (isMek) {
                    try {
                        int cur = ((Number) be.getClass().getMethod("getOperatingTicks").invoke(be)).intValue();
                        int max = ((Number) be.getClass().getMethod("getTicksRequired").invoke(be)).intValue();
                        if (max > 0) {
                            JsonObject prog = new JsonObject();
                            prog.addProperty("current", cur);
                            prog.addProperty("max", max);
                            out.add("progress", prog);
                        }
                    } catch (Throwable ignored) {}
                }
                if (!out.has("progress") && be.getClass().getName().endsWith(".InscriberBlockEntity")) {
                    try {
                        int cur = ((Number) be.getClass().getMethod("getProcessingTime").invoke(be)).intValue();
                        JsonObject prog = new JsonObject();
                        prog.addProperty("current", Math.max(0, Math.min(100, cur)));
                        prog.addProperty("max", 100);
                        out.add("progress", prog);
                    } catch (Throwable ignored) {}
                }
                if (!out.has("progress")) {
                    CompoundTag tag = be.saveWithoutMetadata(level.registryAccess());
                    if (tag.contains("CookTime") && tag.contains("CookTimeTotal")) {
                        int max = Math.max(1, tag.getInt("CookTimeTotal"));
                        JsonObject prog = new JsonObject();
                        prog.addProperty("current", tag.getInt("CookTime"));
                        prog.addProperty("max", max);
                        out.add("progress", prog);
                    }
                    if (tag.contains("LitTime") && tag.contains("LitDuration")) {
                        int max = Math.max(0, tag.getInt("LitDuration"));
                        if (max > 0) {
                            JsonObject burn = new JsonObject();
                            burn.addProperty("current", Math.max(0, tag.getInt("LitTime")));
                            burn.addProperty("max", max);
                            out.add("burn", burn);
                        }
                    } else if (tag.contains("BurnTime")) {
                        int cur = Math.max(0, tag.getInt("BurnTime"));
                        if (cur > 0) {
                            JsonObject burn = new JsonObject();
                            burn.addProperty("current", cur);
                            burn.addProperty("max", Math.max(cur, 200));
                            out.add("burn", burn);
                        }
                    }
                }
            } catch (Exception ignored) {}
        }

        JsonArray slotsArr = new JsonArray();
        List<Object> mekSlots = isMek ? getMekInventorySlots(be) : null;
        if (ae2GuiHost != null) {
            Object cfgInv = getAe2ConfigInventory(ae2GuiHost);
            Object upgInv = getAe2UpgradeInventory(ae2GuiHost);
            IItemHandler partStorage = unwrapAe2Inventory(ae2GuiHost);
            int cfgTotal = getAe2ConfigSize(cfgInv);
            int cfgAvail = getAe2AvailableConfigSlots(ae2GuiHost, cfgInv, cfgTotal);
            int cfgDisplay = cfgTotal > 0
                ? Math.min(cfgTotal, Math.min(63, cfgAvail + (cfgAvail < cfgTotal ? 9 : 0)))
                : 0;
            for (int i = 0; i < cfgDisplay; i++) {
                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", i);
                sObj.addProperty("x", (i % 9) * 18);
                sObj.addProperty("y", (i / 9) * 18);
                JsonObject it = readAe2ConfigSlotItem(cfgInv, i);
                if (it == null) sObj.add("item", JsonNull.INSTANCE);
                else sObj.add("item", it);
                sObj.addProperty("role", "filter");
                if (i >= cfgAvail) sObj.addProperty("locked", true);
                slotsArr.add(sObj);
            }
            int storageCount = partStorage != null ? Math.min(partStorage.getSlots(), 72) : 0;
            for (int j = 0; j < storageCount; j++) {
                ItemStack stack = partStorage.getStackInSlot(j);
                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", cfgTotal + j);
                sObj.addProperty("x", (j % 9) * 18);
                sObj.addProperty("y", (j / 9) * 18);
                if (stack.isEmpty()) {
                    sObj.add("item", JsonNull.INSTANCE);
                } else {
                    JsonObject it = new JsonObject();
                    it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    it.addProperty("count", stack.getCount());
                    JsonObject pat = dev.webmodpacks.bridge.adapter.Ae2PatternMetadata.describe(stack, level);
                    if (pat != null) it.add("pattern", pat);
                    sObj.add("item", it);
                }
                sObj.addProperty("role", "storage");
                slotsArr.add(sObj);
            }
            int upgradeBase = cfgTotal + storageCount;
            int upgradeCount = 0;
            if (upgInv != null) {
                IItemHandler upgHandler = internalInvToHandler(upgInv);
                if (upgHandler != null) {
                    upgradeCount = Math.min(upgHandler.getSlots(), 8);
                    for (int u = 0; u < upgradeCount; u++) {
                        ItemStack stack = upgHandler.getStackInSlot(u);
                        JsonObject sObj = new JsonObject();
                        sObj.addProperty("index", upgradeBase + u);
                        sObj.addProperty("x", 0);
                        sObj.addProperty("y", u * 18);
                        if (stack.isEmpty()) {
                            sObj.add("item", JsonNull.INSTANCE);
                        } else {
                            JsonObject it = new JsonObject();
                            it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                            it.addProperty("count", stack.getCount());
                            sObj.add("item", it);
                        }
                        sObj.addProperty("role", "upgrade");
                        slotsArr.add(sObj);
                    }
                }
            }
            JsonObject ae2PartInfo = new JsonObject();
            String effectivePartId = !ae2PartItemId.isBlank() ? ae2PartItemId : blockId;
            ae2PartInfo.addProperty("partItemId", effectivePartId);
            ae2PartInfo.addProperty("partKind", classifyAe2PartKind(ae2GuiHost, effectivePartId));
            if (face != null && ae2PartObj != null) ae2PartInfo.addProperty("side", face.getName());
            ae2PartInfo.addProperty("availableConfigSlots", cfgAvail);
            ae2PartInfo.addProperty("totalConfigSlots", cfgTotal);
            ae2PartInfo.addProperty("upgradeSlots", upgradeCount);
            ae2PartInfo.addProperty("hasPriority", ae2PartHasPriority(ae2GuiHost));
            ae2PartInfo.addProperty("configIsFilter", true);
            if (getAe2InterfaceLogic(ae2GuiHost) != null) {
                ae2PartInfo.addProperty("supportsConfigAmount", true);
            }
            JsonArray settingsArr = readAe2Settings(ae2GuiHost);
            if (!settingsArr.isEmpty()) ae2PartInfo.add("settings", settingsArr);
            out.add("ae2Part", ae2PartInfo);
        } else if (isFunctionalDrawer(be)) {
            JsonObject drawerInfo = buildFunctionalDrawerJson(be);
            if (drawerInfo != null) out.add("drawer", drawerInfo);
            IItemHandler storage = getFunctionalDrawerStorage(be);
            int storageCount = storage != null ? Math.min(storage.getSlots(), 16) : 0;
            for (int i = 0; i < storageCount; i++) {
                ItemStack stack = storage.getStackInSlot(i);
                int limit = 0;
                try { limit = storage.getSlotLimit(i); } catch (Throwable ignored) {}
                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", i);
                sObj.addProperty("x", (i % 9) * 18);
                sObj.addProperty("y", (i / 9) * 18);
                if (limit > 0) sObj.addProperty("limit", limit);
                if (stack.isEmpty()) {
                    sObj.add("item", JsonNull.INSTANCE);
                } else {
                    JsonObject it = new JsonObject();
                    it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    it.addProperty("count", stack.getCount());
                    sObj.add("item", it);
                }
                sObj.addProperty("role", "storage");
                slotsArr.add(sObj);
            }
            IItemHandler storageUpgrades = getFunctionalDrawerUpgrades(be, "getStorageUpgrades");
            int sUpgCount = storageUpgrades != null ? Math.min(storageUpgrades.getSlots(), 8) : 0;
            for (int u = 0; u < sUpgCount; u++) {
                ItemStack stack = storageUpgrades.getStackInSlot(u);
                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", storageCount + u);
                sObj.addProperty("x", u * 18);
                sObj.addProperty("y", 0);
                if (stack.isEmpty()) sObj.add("item", JsonNull.INSTANCE);
                else {
                    JsonObject it = new JsonObject();
                    it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    it.addProperty("count", stack.getCount());
                    sObj.add("item", it);
                }
                sObj.addProperty("role", "upgrade");
                slotsArr.add(sObj);
            }
            IItemHandler utilUpgrades = getFunctionalDrawerUpgrades(be, "getUtilityUpgrades");
            int uUpgCount = utilUpgrades != null ? Math.min(utilUpgrades.getSlots(), 8) : 0;
            for (int u = 0; u < uUpgCount; u++) {
                ItemStack stack = utilUpgrades.getStackInSlot(u);
                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", storageCount + sUpgCount + u);
                sObj.addProperty("x", u * 18);
                sObj.addProperty("y", 18);
                if (stack.isEmpty()) sObj.add("item", JsonNull.INSTANCE);
                else {
                    JsonObject it = new JsonObject();
                    it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    it.addProperty("count", stack.getCount());
                    sObj.add("item", it);
                }
                sObj.addProperty("role", "extra");
                slotsArr.add(sObj);
            }
        } else if (mekSlots != null && !mekSlots.isEmpty()) {
            int count = Math.min(mekSlots.size(), 108);
            for (int i = 0; i < count; i++) {
                Object mekSlot = mekSlots.get(i);
                ItemStack stack = ItemStack.EMPTY;
                try {
                    Object stObj = mekSlot.getClass().getMethod("getStack").invoke(mekSlot);
                    if (stObj instanceof ItemStack is) stack = is;
                } catch (Throwable ignored) {}

                int sx = (i % 9) * 18;
                int sy = (i / 9) * 18;
                try {
                    Object cSlot = mekSlot.getClass().getMethod("createContainerSlot").invoke(mekSlot);
                    if (cSlot instanceof net.minecraft.world.inventory.Slot vs) {
                        sx = vs.x;
                        sy = vs.y;
                    }
                } catch (Throwable ignored) {}

                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", i);
                sObj.addProperty("x", sx);
                sObj.addProperty("y", sy);
                if (stack.isEmpty()) {
                    sObj.add("item", JsonNull.INSTANCE);
                } else {
                    JsonObject it = new JsonObject();
                    it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    it.addProperty("count", stack.getCount());
                    JsonObject pat = dev.webmodpacks.bridge.adapter.Ae2PatternMetadata.describe(stack, level);
                    if (pat != null) it.add("pattern", pat);
                    sObj.add("item", it);
                }
                sObj.addProperty("role", classifyMekSlotRole(mekSlot));
                slotsArr.add(sObj);
            }
        } else {
            IItemHandler handler = resolveItemHandler(level, pos, face);
            // Universal AbstractContainerMenu fallback: for modded machines whose real Menu exposes
            // slots hidden from IItemHandler (e.g. upgrade/catalyst/output slots or custom containers),
            // read the server's real AbstractContainerMenu non-player slots with real (x, y) coordinates!
            JsonArray menuSlots = probeRealMenuSlots(level, pos, state, be, blockId);
            int capSlots = handler != null ? Math.min(handler.getSlots(), 108)
                : (be instanceof Container cont ? Math.min(cont.getContainerSize(), 108) : 0);
            boolean useRealMenu = menuSlots != null && !menuSlots.isEmpty()
                && (capSlots == 0 || (menuSlots.size() > capSlots && !blockId.startsWith("minecraft:")));
            if (useRealMenu) {
                slotsArr = menuSlots;
                out.addProperty("menuBacked", true);
            } else if (handler != null) {
                int count = Math.min(handler.getSlots(), 108);
                for (int i = 0; i < count; i++) {
                    ItemStack stack = handler.getStackInSlot(i);
                    JsonObject sObj = new JsonObject();
                    sObj.addProperty("index", i);
                    sObj.addProperty("x", (i % 9) * 18);
                    sObj.addProperty("y", (i / 9) * 18);
                    if (stack.isEmpty()) {
                        sObj.add("item", JsonNull.INSTANCE);
                    } else {
                        JsonObject it = new JsonObject();
                        it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                        it.addProperty("count", stack.getCount());
                        JsonObject pat = dev.webmodpacks.bridge.adapter.Ae2PatternMetadata.describe(stack, level);
                        if (pat != null) it.add("pattern", pat);
                        sObj.add("item", it);
                    }
                    sObj.addProperty("role", classifyGenericSlotRole(be, blockId, i, count));
                    slotsArr.add(sObj);
                }
            } else if (be instanceof Container cont) {
                int count = Math.min(cont.getContainerSize(), 108);
                for (int i = 0; i < count; i++) {
                    ItemStack stack = cont.getItem(i);
                    JsonObject sObj = new JsonObject();
                    sObj.addProperty("index", i);
                    sObj.addProperty("x", (i % 9) * 18);
                    sObj.addProperty("y", (i / 9) * 18);
                    if (stack.isEmpty()) {
                        sObj.add("item", JsonNull.INSTANCE);
                    } else {
                        JsonObject it = new JsonObject();
                        it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                        it.addProperty("count", stack.getCount());
                        JsonObject pat = dev.webmodpacks.bridge.adapter.Ae2PatternMetadata.describe(stack, level);
                        if (pat != null) it.add("pattern", pat);
                        sObj.add("item", it);
                    }
                    sObj.addProperty("role", classifyGenericSlotRole(be, blockId, i, count));
                    slotsArr.add(sObj);
                }
            }
        }
        out.add("slots", slotsArr);
        if (isMek) {
            appendMekUpgrades(out, be);
            JsonObject mekConfig = readMekConfig(be);
            if (mekConfig != null) out.add("mekConfig", mekConfig);
            JsonObject mekFactory = readMekFactory(be);
            if (mekFactory != null) out.add("mekFactory", mekFactory);
            JsonObject mekRedstone = readMekRedstone(be);
            if (mekRedstone != null) out.add("mekRedstone", mekRedstone);
            if (mekMb != null) {
                JsonObject mekMultiblock = readMekMultiblock(be, mekMb);
                if (mekMultiblock != null) out.add("mekMultiblock", mekMultiblock);
            }
            if (isMekDumpable(be)) {
                JsonArray actions = new JsonArray();
                JsonObject dump = new JsonObject();
                dump.addProperty("id", "dump_chemical");
                dump.addProperty("label", "清空化学品槽");
                dump.addProperty("tankIndex", 0);
                actions.add(dump);
                out.add("actions", actions);
            }
        }
        return out;
    }

    private String classifyGenericSlotRole(BlockEntity be, String blockId, int index, int total) {
        String id = blockId.toLowerCase();
        String cn = be != null ? be.getClass().getName() : "";
        if (id.equals("ae2:drive")
            || id.equals("ae2:chest")
            || id.contains("ex_drive")
            || cn.endsWith(".DriveBlockEntity")
            || cn.contains("DriveBlockEntity")
            || cn.endsWith(".MEChestBlockEntity")) {
            return "cell";
        }
        if (id.equals("ae2:inscriber") || cn.endsWith(".InscriberBlockEntity")) {
            if (index == 0 || index == 1) return "extra";
            if (index == 2) return "input";
            if (index == 3) return "output";
        }
        if (be instanceof BrewingStandBlockEntity) {
            if (index <= 2) return "output";
            if (index == 3) return "input";
            if (index == 4) return "fuel";
        }
        if (be instanceof AbstractFurnaceBlockEntity || ((id.contains("furnace") || id.contains("smoker") || id.contains("blast_furnace")) && total >= 3 && total <= 8)) {
            if (index == 0) return "input";
            if (index == 1) return "fuel";
            if (index == 2) return "output";
            return "upgrade";
        }
        if (id.contains("furnator") && total == 2) {
            return index == 0 ? "energy" : "fuel";
        }
        return "storage";
    }

    private ItemStack invokeMekInsert(Object mekSlot, ItemStack stack, Object actionExec, Object autoManual, Object autoInternal) {
        try {
            Class<?> slotIface = Class.forName("mekanism.api.inventory.IInventorySlot");
            Class<?> actionCls = actionExec.getClass();
            Class<?> autoCls = autoManual.getClass();
            Method insert = slotIface.getMethod("insertItem", ItemStack.class, actionCls, autoCls);
            Object res = insert.invoke(mekSlot, stack, actionExec, autoManual);
            ItemStack rem = (res instanceof ItemStack r) ? r : stack;
            if (rem.getCount() == stack.getCount() && autoInternal != null) {
                // Retry with INTERNAL for infusion/chemical conversion slots (e.g. redstone extra slot)
                Method isValid = slotIface.getMethod("isItemValid", ItemStack.class);
                boolean valid = Boolean.TRUE.equals(isValid.invoke(mekSlot, stack));
                if (valid) {
                    Object res2 = insert.invoke(mekSlot, stack, actionExec, autoInternal);
                    if (res2 instanceof ItemStack r2) return r2;
                }
            }
            return rem;
        } catch (Throwable ignored) {
            return stack;
        }
    }

    private ItemStack invokeMekExtract(Object mekSlot, int amount, Object actionExec, Object autoManual, Object autoInternal) {
        try {
            Class<?> slotIface = Class.forName("mekanism.api.inventory.IInventorySlot");
            Method extract = slotIface.getMethod("extractItem", int.class, actionExec.getClass(), autoManual.getClass());
            Object res = extract.invoke(mekSlot, amount, actionExec, autoManual);
            if (res instanceof ItemStack extracted && !extracted.isEmpty()) return extracted;
            if (autoInternal != null) {
                Object res2 = extract.invoke(mekSlot, amount, actionExec, autoInternal);
                if (res2 instanceof ItemStack extracted2 && !extracted2.isEmpty()) return extracted2;
            }
        } catch (Throwable ignored) {}
        return ItemStack.EMPTY;
    }

    private ItemStack extractFromBlock(BlockEntity be, List<Object> mekSlots, IItemHandler handler, int slotIdx, int amount) {
        if (mekSlots != null && slotIdx >= 0 && slotIdx < mekSlots.size()) {
            Object actionExec = findEnumConstant("mekanism.api.Action", "EXECUTE");
            Object autoManual = findEnumConstant("mekanism.api.AutomationType", "MANUAL");
            Object autoInternal = findEnumConstant("mekanism.api.AutomationType", "INTERNAL");
            if (actionExec != null && autoManual != null) {
                return invokeMekExtract(mekSlots.get(slotIdx), amount, actionExec, autoManual, autoInternal);
            }
            return ItemStack.EMPTY;
        }
        if (handler != null && slotIdx >= 0 && slotIdx < handler.getSlots()) {
            return handler.extractItem(slotIdx, amount, false);
        }
        if (be instanceof Container cont && slotIdx >= 0 && slotIdx < cont.getContainerSize()) {
            ItemStack extracted = cont.removeItem(slotIdx, amount);
            if (!extracted.isEmpty()) cont.setChanged();
            return extracted;
        }
        return ItemStack.EMPTY;
    }

    private ItemStack insertIntoBlock(BlockEntity be, List<Object> mekSlots, IItemHandler handler, ItemStack stack, int targetSlot) {
        ItemStack remaining = stack.copy();
        if (remaining.isEmpty()) return ItemStack.EMPTY;

        if (mekSlots != null && !mekSlots.isEmpty()) {
            Object actionExec = findEnumConstant("mekanism.api.Action", "EXECUTE");
            Object autoManual = findEnumConstant("mekanism.api.AutomationType", "MANUAL");
            Object autoInternal = findEnumConstant("mekanism.api.AutomationType", "INTERNAL");
            if (actionExec != null && autoManual != null) {
                if (targetSlot >= 0 && targetSlot < mekSlots.size()) {
                    remaining = invokeMekInsert(mekSlots.get(targetSlot), remaining, actionExec, autoManual, autoInternal);
                } else {
                    for (int i = 0; i < mekSlots.size() && !remaining.isEmpty(); i++) {
                        Object mekSlot = mekSlots.get(i);
                        if ("output".equals(classifyMekSlotRole(mekSlot))) continue;
                        remaining = invokeMekInsert(mekSlot, remaining, actionExec, autoManual, autoInternal);
                    }
                }
            }
        } else if (handler != null) {
            if (targetSlot >= 0 && targetSlot < handler.getSlots()) {
                remaining = handler.insertItem(targetSlot, remaining, false);
            } else {
                for (int i = 0; i < handler.getSlots() && !remaining.isEmpty(); i++) {
                    remaining = handler.insertItem(i, remaining, false);
                }
            }
        } else if (be instanceof Container cont) {
            if (targetSlot >= 0 && targetSlot < cont.getContainerSize()) {
                if (cont.canPlaceItem(targetSlot, remaining)) {
                    ItemStack cur = cont.getItem(targetSlot);
                    int maxStack = Math.min(remaining.getMaxStackSize(), cont.getMaxStackSize());
                    if (cur.isEmpty()) {
                        int put = Math.min(remaining.getCount(), maxStack);
                        cont.setItem(targetSlot, remaining.copyWithCount(put));
                        remaining.shrink(put);
                        cont.setChanged();
                    } else if (ItemStack.isSameItemSameComponents(cur, remaining)) {
                        int space = Math.min(cur.getMaxStackSize(), cont.getMaxStackSize()) - cur.getCount();
                        if (space > 0) {
                            int add = Math.min(space, remaining.getCount());
                            cur.grow(add);
                            remaining.shrink(add);
                            cont.setChanged();
                        }
                    }
                }
            } else {
                // Pass 1: merge into existing matching stacks
                for (int i = 0; i < cont.getContainerSize() && !remaining.isEmpty(); i++) {
                    ItemStack cur = cont.getItem(i);
                    if (!cur.isEmpty() && ItemStack.isSameItemSameComponents(cur, remaining) && cont.canPlaceItem(i, remaining)) {
                        int space = Math.min(cur.getMaxStackSize(), cont.getMaxStackSize()) - cur.getCount();
                        if (space > 0) {
                            int add = Math.min(space, remaining.getCount());
                            cur.grow(add);
                            remaining.shrink(add);
                            cont.setChanged();
                        }
                    }
                }
                // Pass 2: place into empty slots
                for (int i = 0; i < cont.getContainerSize() && !remaining.isEmpty(); i++) {
                    ItemStack cur = cont.getItem(i);
                    if (cur.isEmpty() && cont.canPlaceItem(i, remaining)) {
                        int maxStack = Math.min(remaining.getMaxStackSize(), cont.getMaxStackSize());
                        int put = Math.min(remaining.getCount(), maxStack);
                        cont.setItem(i, remaining.copyWithCount(put));
                        remaining.shrink(put);
                        cont.setChanged();
                    }
                }
            }
        }
        return remaining;
    }

    private void restoreToBlockSlot(ServerPlayer player, BlockEntity be, List<Object> mekSlots, IItemHandler handler, ItemStack stack, int slotIdx) {
        if (stack.isEmpty()) return;
        ItemStack rem = stack.copy();
        if (mekSlots != null && slotIdx >= 0 && slotIdx < mekSlots.size()) {
            Object actionExec = findEnumConstant("mekanism.api.Action", "EXECUTE");
            Object autoInternal = findEnumConstant("mekanism.api.AutomationType", "INTERNAL");
            if (actionExec != null && autoInternal != null) {
                try {
                    Class<?> slotIface = Class.forName("mekanism.api.inventory.IInventorySlot");
                    Method insert = slotIface.getMethod("insertItem", ItemStack.class, actionExec.getClass(), autoInternal.getClass());
                    Object res = insert.invoke(mekSlots.get(slotIdx), rem, actionExec, autoInternal);
                    if (res instanceof ItemStack r) rem = r;
                } catch (Throwable ignored) {}
            }
        }
        if (!rem.isEmpty()) {
            rem = insertIntoBlock(be, mekSlots, handler, rem, slotIdx);
        }
        if (!rem.isEmpty()) {
            rem = insertIntoBlock(be, mekSlots, handler, rem, -1);
        }
        if (!rem.isEmpty()) {
            playerService.insertNoDrop(player.getInventory(), rem, true);
        }
    }

    public JsonObject openOrState(JsonObject params) {
        ServerLevel level = activeLevel();
        BlockPos pos = resolveMainPos(level, new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt()));
        Direction face = params.has("face") && !params.get("face").isJsonNull()
            ? Direction.byName(params.get("face").getAsString()) : null;
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
            if (deny != null) throw new SecurityException(deny);
        }
        return buildMenuState(level, pos, face);
    }

    /** Explicit, whitelisted machine actions (Mekanism dump, side config, auto-eject, strict input, factory sort, redstone, upgrades, multiblock controls). */
    public JsonObject action(JsonObject params) {
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        BlockPos pos = resolveMainPos(level, new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt()));
        Direction face = params.has("face") && !params.get("face").isJsonNull()
            ? Direction.byName(params.get("face").getAsString()) : null;
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
            if (deny != null) throw new SecurityException(deny);
        }
        String action = params.has("action") && !params.get("action").isJsonNull() ? params.get("action").getAsString() : "";
        BlockEntity be = level.getBlockEntity(pos);
        if (be == null) throw new IllegalStateException("目标方块实体不存在");

        try {
            switch (action) {
                case "dump_chemical" -> {
                    if (!isMekDumpable(be)) throw new IllegalStateException("该机器没有可清空的化学品槽");
                    Class.forName(MEK_DUMP_INTERFACE).getMethod("dump").invoke(be);
                }
                case "mek_side_config" -> {
                    String txStr = params.has("transmission") ? params.get("transmission").getAsString() : "item";
                    String sideStr = params.has("side") ? params.get("side").getAsString() : "front";
                    String dirStr = params.has("direction") ? params.get("direction").getAsString() : "next";
                    Class<?> sideCfgCls = Class.forName("mekanism.common.tile.interfaces.ISideConfiguration");
                    if (!sideCfgCls.isInstance(be)) throw new IllegalStateException("该机器不支持接口配置");
                    Object config = sideCfgCls.getMethod("getConfig").invoke(be);
                    Object tx = findEnumConstant("mekanism.common.lib.transmitter.TransmissionType", txStr);
                    Object rs = findEnumConstant("mekanism.api.RelativeSide", sideStr);
                    if (tx == null || rs == null) throw new IllegalArgumentException("无效的传输类型或面");
                    Class<?> transCls = Class.forName("mekanism.common.lib.transmitter.TransmissionType");
                    Class<?> relSideCls = Class.forName("mekanism.api.RelativeSide");
                    Object info = config.getClass().getMethod("getConfig", transCls).invoke(config, tx);
                    if (info == null) throw new IllegalStateException("该机器不支持该传输类型");
                    if ("clear".equals(dirStr)) {
                        Object none = findEnumConstant("mekanism.common.tile.component.config.DataType", "NONE");
                        Class<?> dtCls = Class.forName("mekanism.common.tile.component.config.DataType");
                        info.getClass().getMethod("setDataType", dtCls, relSideCls).invoke(info, none, rs);
                    } else if ("prev".equals(dirStr)) {
                        info.getClass().getMethod("decrementDataType", relSideCls).invoke(info, rs);
                    } else if ("set".equals(dirStr) && params.has("value")) {
                        Object dt = findEnumConstant("mekanism.common.tile.component.config.DataType", params.get("value").getAsString());
                        Class<?> dtCls = Class.forName("mekanism.common.tile.component.config.DataType");
                        if (dt != null) info.getClass().getMethod("setDataType", dtCls, relSideCls).invoke(info, dt, rs);
                    } else {
                        info.getClass().getMethod("incrementDataType", relSideCls).invoke(info, rs);
                    }
                    config.getClass().getMethod("sideChanged", transCls, relSideCls).invoke(config, tx, rs);
                }
                case "mek_side_clear_all" -> {
                    String txStr = params.has("transmission") ? params.get("transmission").getAsString() : "item";
                    Class<?> sideCfgCls = Class.forName("mekanism.common.tile.interfaces.ISideConfiguration");
                    if (!sideCfgCls.isInstance(be)) throw new IllegalStateException("该机器不支持接口配置");
                    Object config = sideCfgCls.getMethod("getConfig").invoke(be);
                    Object tx = findEnumConstant("mekanism.common.lib.transmitter.TransmissionType", txStr);
                    if (tx == null) throw new IllegalArgumentException("无效的传输类型");
                    Class<?> transCls = Class.forName("mekanism.common.lib.transmitter.TransmissionType");
                    Class<?> relSideCls = Class.forName("mekanism.api.RelativeSide");
                    Class<?> dtCls = Class.forName("mekanism.common.tile.component.config.DataType");
                    Object none = findEnumConstant("mekanism.common.tile.component.config.DataType", "NONE");
                    Object info = config.getClass().getMethod("getConfig", transCls).invoke(config, tx);
                    if (info == null) throw new IllegalStateException("该机器不支持该传输类型");
                    Method isSideEnabled = info.getClass().getMethod("isSideEnabled", relSideCls);
                    Method setDataType = info.getClass().getMethod("setDataType", dtCls, relSideCls);
                    Method sideChanged = config.getClass().getMethod("sideChanged", transCls, relSideCls);
                    for (Object rs : relSideCls.getEnumConstants()) {
                        if (Boolean.TRUE.equals(isSideEnabled.invoke(info, rs))) {
                            setDataType.invoke(info, none, rs);
                            sideChanged.invoke(config, tx, rs);
                        }
                    }
                }
                case "mek_auto_eject" -> {
                    String txStr = params.has("transmission") ? params.get("transmission").getAsString() : "item";
                    Class<?> sideCfgCls = Class.forName("mekanism.common.tile.interfaces.ISideConfiguration");
                    if (!sideCfgCls.isInstance(be)) throw new IllegalStateException("该机器不支持自动输出");
                    Object config = sideCfgCls.getMethod("getConfig").invoke(be);
                    Object tx = findEnumConstant("mekanism.common.lib.transmitter.TransmissionType", txStr);
                    if (tx == null) throw new IllegalArgumentException("无效的传输类型");
                    Class<?> transCls = Class.forName("mekanism.common.lib.transmitter.TransmissionType");
                    Object info = config.getClass().getMethod("getConfig", transCls).invoke(config, tx);
                    if (info == null) throw new IllegalStateException("该机器不支持该传输类型");
                    boolean canEject = Boolean.TRUE.equals(info.getClass().getMethod("canEject").invoke(info));
                    if (!canEject) throw new IllegalStateException("该传输类型不支持自动输出");
                    boolean cur = Boolean.TRUE.equals(info.getClass().getMethod("isEjecting").invoke(info));
                    info.getClass().getMethod("setEjecting", boolean.class).invoke(info, !cur);
                }
                case "mek_strict_input" -> {
                    Class<?> sideCfgCls = Class.forName("mekanism.common.tile.interfaces.ISideConfiguration");
                    if (!sideCfgCls.isInstance(be)) throw new IllegalStateException("该机器不支持严格输入");
                    Object ejector = sideCfgCls.getMethod("getEjector").invoke(be);
                    if (ejector == null) throw new IllegalStateException("该机器不支持严格输入");
                    boolean cur = Boolean.TRUE.equals(ejector.getClass().getMethod("hasStrictInput").invoke(ejector));
                    ejector.getClass().getMethod("setStrictInput", boolean.class).invoke(ejector, !cur);
                }
                case "mek_auto_sort" -> {
                    Class<?> facCls = Class.forName("mekanism.common.tile.factory.TileEntityFactory");
                    if (!facCls.isInstance(be)) throw new IllegalStateException("仅工厂机器支持自动均分");
                    facCls.getMethod("toggleSorting").invoke(be);
                }
                case "mek_redstone_mode" -> {
                    Class<?> rsCls = Class.forName("mekanism.common.tile.interfaces.IRedstoneControl");
                    if (!rsCls.isInstance(be)) throw new IllegalStateException("该机器不支持红石控制");
                    Class<?> rcEnum = Class.forName("mekanism.common.tile.interfaces.IRedstoneControl$RedstoneControl");
                    Object[] vals = rcEnum.getEnumConstants();
                    Object cur = rsCls.getMethod("getControlType").invoke(be);
                    Method supports = rsCls.getMethod("supportsMode", rcEnum);
                    int curIdx = 0;
                    for (int i = 0; i < vals.length; i++) {
                        if (vals[i] == cur) { curIdx = i; break; }
                    }
                    Object next = cur;
                    for (int step = 1; step <= vals.length; step++) {
                        Object cand = vals[(curIdx + step) % vals.length];
                        if (Boolean.TRUE.equals(supports.invoke(be, cand))) {
                            next = cand;
                            break;
                        }
                    }
                    rsCls.getMethod("setControlType", rcEnum).invoke(be, next);
                }
                case "mek_upgrade_install" -> {
                    String upgradeId = params.has("upgradeId") ? params.get("upgradeId").getAsString() : "";
                    int reqAmt = params.has("amount") ? params.get("amount").getAsInt() : 1;
                    Object upgradeType = findMekUpgradeType(upgradeId);
                    if (upgradeType == null) throw new IllegalArgumentException("无效的升级类型：" + upgradeId);
                    Object upgradeComp = getMekUpgradeComponent(be);
                    if (upgradeComp == null) throw new IllegalStateException("该机器没有升级槽位");
                    Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
                    if (!Boolean.TRUE.equals(upgradeComp.getClass().getMethod("supports", upgradeCls).invoke(upgradeComp, upgradeType))) {
                        throw new IllegalStateException("该机器不支持此升级类型");
                    }
                    int max = ((Number) upgradeCls.getMethod("getMax").invoke(upgradeType)).intValue();
                    int installed = mekUpgradeCount(upgradeComp, upgradeType);
                    int space = Math.max(0, max - installed);
                    if (space <= 0) throw new IllegalStateException("该升级已达到安装上限");
                    int target = reqAmt <= 0 ? space : Math.min(space, reqAmt);
                    int totalInInv = 0;
                    for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                        ItemStack st = playerService.getInventoryItem(player, i);
                        if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(upgradeId)) {
                            totalInInv += st.getCount();
                        }
                    }
                    if (totalInInv <= 0) throw new IllegalStateException("背包中没有 " + upgradeId);
                    int toInstall = Math.min(target, totalInInv);
                    int added = ((Number) upgradeComp.getClass().getMethod("addUpgrades", upgradeCls, int.class).invoke(upgradeComp, upgradeType, toInstall)).intValue();
                    if (added <= 0) throw new IllegalStateException("该升级已达到安装上限");
                    int remToConsume = added;
                    for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS && remToConsume > 0; i++) {
                        ItemStack st = playerService.getInventoryItem(player, i);
                        if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(upgradeId)) {
                            int take = Math.min(remToConsume, st.getCount());
                            st.shrink(take);
                            if (st.isEmpty()) playerService.setInventoryItem(player, i, ItemStack.EMPTY);
                            remToConsume -= take;
                        }
                    }
                }
                case "mek_upgrade_uninstall" -> {
                    String upgradeId = params.has("upgradeId") ? params.get("upgradeId").getAsString() : "";
                    int reqAmt = params.has("amount") ? params.get("amount").getAsInt() : 1;
                    Object upgradeType = findMekUpgradeType(upgradeId);
                    if (upgradeType == null) throw new IllegalArgumentException("无效的升级类型：" + upgradeId);
                    Object upgradeComp = getMekUpgradeComponent(be);
                    if (upgradeComp == null) throw new IllegalStateException("该机器没有升级槽位");
                    int installed = mekUpgradeCount(upgradeComp, upgradeType);
                    if (installed <= 0) throw new IllegalStateException("没有已安装的该类型升级");
                    int toRemove = reqAmt <= 0 ? installed : Math.min(installed, reqAmt);
                    Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
                    Method removeUpgrade = upgradeComp.getClass().getMethod("removeUpgrade", upgradeCls, boolean.class);
                    for (int k = 0; k < toRemove; k++) {
                        removeUpgrade.invoke(upgradeComp, upgradeType, false);
                    }
                    Object outSlot = upgradeComp.getClass().getMethod("getUpgradeOutputSlot").invoke(upgradeComp);
                    Object actionExec = findEnumConstant("mekanism.api.Action", "EXECUTE");
                    Object autoManual = findEnumConstant("mekanism.api.AutomationType", "MANUAL");
                    Object autoInternal = findEnumConstant("mekanism.api.AutomationType", "INTERNAL");
                    if (outSlot != null && actionExec != null && autoManual != null) {
                        ItemStack outStack = invokeMekExtract(outSlot, 64, actionExec, autoManual, autoInternal);
                        if (!outStack.isEmpty()) {
                            ItemStack give = outStack.copy();
                            playerService.insertNoDrop(player.getInventory(), give, true);
                            if (!give.isEmpty()) {
                                Class<?> slotIface = Class.forName("mekanism.api.inventory.IInventorySlot");
                                Method insert = slotIface.getMethod("insertItem", ItemStack.class, actionExec.getClass(), autoManual.getClass());
                                insert.invoke(outSlot, give, actionExec, autoInternal != null ? autoInternal : autoManual);
                            }
                        }
                    }
                }
                case "mek_fission_activate" -> {
                    Object mb = getMekMultiblockData(be);
                    if (mb == null) throw new IllegalStateException("多方块未成型");
                    mb.getClass().getMethod("setActive", boolean.class).invoke(mb, true);
                }
                case "mek_fission_scram" -> {
                    Object mb = getMekMultiblockData(be);
                    if (mb == null) throw new IllegalStateException("多方块未成型");
                    mb.getClass().getMethod("setActive", boolean.class).invoke(mb, false);
                }
                case "mek_fission_burn_delta" -> {
                    Object mb = getMekMultiblockData(be);
                    if (mb == null) throw new IllegalStateException("多方块未成型");
                    double delta = params.has("delta") ? params.get("delta").getAsDouble() : (params.has("value") ? params.get("value").getAsDouble() : 0);
                    double cur = readDoubleMethodOrField(mb, "rateLimit", 0.1);
                    double max = readDoubleMethodOrField(mb, "getMaxBurnRate", 1.0);
                    double next = Math.max(0.1, Math.min(Math.max(0.1, max), Math.round((cur + delta) * 10.0) / 10.0));
                    mb.getClass().getMethod("setRateLimit", double.class).invoke(mb, next);
                }
                case "mek_turbine_dump_mode" -> {
                    Object mb = getMekMultiblockData(be);
                    if (mb == null) throw new IllegalStateException("多方块未成型");
                    Object cur = readObjMethodOrField(mb, "dumpMode");
                    Class<?> gasModeCls = Class.forName("mekanism.common.tile.TileEntityChemicalTank$GasMode");
                    Object[] vals = gasModeCls.getEnumConstants();
                    int idx = 0;
                    for (int i = 0; i < vals.length; i++) if (vals[i] == cur) { idx = i; break; }
                    Object next = vals[(idx + 1) % vals.length];
                    mb.getClass().getMethod("setDumpMode", gasModeCls).invoke(mb, next);
                }
                case "mek_tank_edit_mode" -> {
                    Object mb = getMekMultiblockData(be);
                    if (mb == null) throw new IllegalStateException("多方块未成型");
                    Object cur = readObjMethodOrField(mb, "editMode");
                    Class<?> modeCls = Class.forName("mekanism.common.tile.interfaces.IFluidContainerManager$ContainerEditMode");
                    Object[] vals = modeCls.getEnumConstants();
                    int idx = 0;
                    for (int i = 0; i < vals.length; i++) if (vals[i] == cur) { idx = i; break; }
                    Object next = vals[(idx + 1) % vals.length];
                    mb.getClass().getMethod("setContainerEditMode", modeCls).invoke(mb, next);
                }
                case "ae2_config_set" -> {
                    Object host = resolveAe2GuiHost(be, face);
                    Object cfgInv = getAe2ConfigInventory(host);
                    if (cfgInv == null) throw new IllegalStateException("该 AE2 设备没有过滤配置槽");
                    int slotIndex = params.has("slotIndex") ? params.get("slotIndex").getAsInt() : -1;
                    int cfgTotal = getAe2ConfigSize(cfgInv);
                    int cfgAvail = getAe2AvailableConfigSlots(host, cfgInv, cfgTotal);
                    if (slotIndex < 0 || slotIndex >= cfgAvail) {
                        throw new IllegalStateException("该过滤槽位尚未解锁（需安装容量卡）");
                    }
                    String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
                        ? params.get("itemId").getAsString() : null;
                    long reqAmt = params.has("amount") && !params.get("amount").isJsonNull()
                        ? params.get("amount").getAsLong() : 1L;
                    setAe2ConfigSlot(cfgInv, slotIndex, itemId, reqAmt);
                }
                case "ae2_config_clear_all" -> {
                    Object host = resolveAe2GuiHost(be, face);
                    Object cfgInv = getAe2ConfigInventory(host);
                    if (cfgInv == null) throw new IllegalStateException("该 AE2 设备没有过滤配置槽");
                    cfgInv.getClass().getMethod("clear").invoke(cfgInv);
                }
                case "ae2_setting_cycle" -> {
                    Object host = resolveAe2GuiHost(be, face);
                    Object cm = getAe2ConfigManager(host);
                    if (cm == null) throw new IllegalStateException("该 AE2 设备不支持参数配置");
                    String key = params.has("settingKey") ? params.get("settingKey").getAsString() : "";
                    String explicitVal = params.has("value") && !params.get("value").isJsonNull()
                        ? params.get("value").getAsString() : null;
                    Class<?> settingCls = Class.forName("appeng.api.config.Setting");
                    Object settingsObj = cm.getClass().getMethod("getSettings").invoke(cm);
                    if (!(settingsObj instanceof java.util.Collection<?> settings)) {
                        throw new IllegalStateException("无法读取 AE2 设备配置项");
                    }
                    Object targetSetting = null;
                    Method getName = settingCls.getMethod("getName");
                    for (Object s : settings) {
                        if (s != null && key.equalsIgnoreCase(String.valueOf(getName.invoke(s)))) {
                            targetSetting = s;
                            break;
                        }
                    }
                    if (targetSetting == null) throw new IllegalArgumentException("不支持的配置项：" + key);
                    Class<?> cmIface = Class.forName("appeng.api.util.IConfigManager");
                    Method setFromString = settingCls.getMethod("setFromString", cmIface, String.class);
                    if (explicitVal != null && !explicitVal.isBlank()) {
                        setFromString.invoke(targetSetting, cm, explicitVal);
                    } else {
                        Object cur = cm.getClass().getMethod("getSetting", settingCls).invoke(cm, targetSetting);
                        Object valsObj = settingCls.getMethod("getValues").invoke(targetSetting);
                        if (valsObj instanceof java.util.Collection<?> vals && !vals.isEmpty()) {
                            java.util.List<Object> list = new java.util.ArrayList<>(vals);
                            int curIdx = 0;
                            for (int i = 0; i < list.size(); i++) {
                                if (list.get(i) == cur || String.valueOf(list.get(i)).equals(String.valueOf(cur))) {
                                    curIdx = i;
                                    break;
                                }
                            }
                            Object nextVal = list.get((curIdx + 1) % list.size());
                            setFromString.invoke(targetSetting, cm, nextVal.toString());
                        }
                    }
                }
                case "drawer_toggle_lock" -> {
                    if (!isFunctionalDrawer(be)) throw new IllegalStateException("该方块不是 Functional Storage 抽屉");
                    be.getClass().getMethod("toggleLocking").invoke(be);
                }
                case "drawer_insert_all" -> {
                    if (!isFunctionalDrawer(be)) throw new IllegalStateException("该方块不是 Functional Storage 抽屉");
                    IItemHandler storage = getFunctionalDrawerStorage(be);
                    if (storage == null) throw new IllegalStateException("该抽屉没有物品存储槽");
                    int targetDrawerSlot = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
                        ? params.get("slotIndex").getAsInt() : -1;
                    for (int pi = 0; pi < PlayerContextService.TOTAL_INVENTORY_SLOTS; pi++) {
                        ItemStack pStack = playerService.getInventoryItem(player, pi);
                        if (pStack.isEmpty()) continue;
                        ItemStack rem = pStack.copy();
                        if (targetDrawerSlot >= 0 && targetDrawerSlot < storage.getSlots()) {
                            rem = storage.insertItem(targetDrawerSlot, rem, false);
                        } else {
                            for (int s = 0; s < storage.getSlots() && !rem.isEmpty(); s++) {
                                // Only insert into non-empty or matching locked slots during insert-all
                                ItemStack cur = storage.getStackInSlot(s);
                                if (!cur.isEmpty() && ItemStack.isSameItemSameComponents(cur, rem)) {
                                    rem = storage.insertItem(s, rem, false);
                                }
                            }
                        }
                        if (rem.getCount() != pStack.getCount()) {
                            playerService.setInventoryItem(player, pi, rem.isEmpty() ? ItemStack.EMPTY : rem);
                        }
                    }
                }
                default -> throw new IllegalArgumentException("不支持的机器动作：" + action);
            }
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw e;
        } catch (Throwable t) {
            Throwable cause = t.getCause() != null ? t.getCause() : t;
            throw new IllegalStateException("执行机器动作失败：" + (cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName()));
        }

        be.setChanged();
        BlockState st = level.getBlockState(pos);
        level.sendBlockUpdated(pos, st, st, 3);
        JsonObject out = new JsonObject();
        out.add("menu", buildMenuState(level, pos, face));
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    private JsonObject transferAe2CableBusPart(
        ServerLevel level,
        ServerPlayer player,
        BlockPos pos,
        Direction face,
        BlockEntity be,
        Object part,
        JsonObject params,
        String direction,
        int amount
    ) {
        Object cfgInv = getAe2ConfigInventory(part);
        Object upgInv = getAe2UpgradeInventory(part);
        IItemHandler partStorage = unwrapAe2Inventory(part);
        IItemHandler upgHandler = upgInv != null ? internalInvToHandler(upgInv) : null;

        int cfgTotal = getAe2ConfigSize(cfgInv);
        int cfgAvail = getAe2AvailableConfigSlots(part, cfgInv, cfgTotal);
        int storageCount = partStorage != null ? Math.min(partStorage.getSlots(), 72) : 0;
        int upgradeBase = cfgTotal + storageCount;
        int upgradeCount = upgHandler != null ? Math.min(upgHandler.getSlots(), 8) : 0;

        int slotIndex = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
            ? params.get("slotIndex").getAsInt() : -1;

        if ("to_player".equals(direction)) {
            if (slotIndex >= 0 && slotIndex < cfgTotal && cfgInv != null) {
                // Filter/config slot: clearing a ghost filter never gives free items
                setAe2ConfigSlot(cfgInv, slotIndex, null);
            } else if (slotIndex >= cfgTotal && slotIndex < upgradeBase && partStorage != null) {
                ItemStack extracted = partStorage.extractItem(slotIndex - cfgTotal, amount, false);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                }
            } else if (slotIndex >= upgradeBase && slotIndex < upgradeBase + upgradeCount && upgHandler != null) {
                ItemStack extracted = upgHandler.extractItem(slotIndex - upgradeBase, amount, false);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                }
            }
        } else if ("to_machine".equals(direction)) {
            String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
                ? params.get("itemId").getAsString() : "";
            int prefPlayerSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull()
                ? params.get("playerSlot").getAsInt() : -1;

            // Filter/config slot: ghost set directly (does not consume player items)
            if (slotIndex >= 0 && slotIndex < cfgTotal && cfgInv != null) {
                if (slotIndex >= cfgAvail) {
                    throw new IllegalStateException("该过滤槽位尚未解锁（需安装容量卡）");
                }
                setAe2ConfigSlot(cfgInv, slotIndex, itemId);
            } else {
                // Real inventory slot (upgrade card or part storage)
                int foundSlot = -1;
                if (prefPlayerSlot >= 0 && prefPlayerSlot < PlayerContextService.TOTAL_INVENTORY_SLOTS) {
                    ItemStack cand = playerService.getInventoryItem(player, prefPlayerSlot);
                    if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                        foundSlot = prefPlayerSlot;
                    }
                }
                if (foundSlot < 0) {
                    for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                        ItemStack cand = playerService.getInventoryItem(player, i);
                        if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                            foundSlot = i;
                            break;
                        }
                    }
                }

                if (slotIndex >= upgradeBase && slotIndex < upgradeBase + upgradeCount && upgHandler != null) {
                    if (foundSlot < 0) throw new IllegalStateException("背包中没有 " + itemId);
                    ItemStack src = playerService.getInventoryItem(player, foundSlot);
                    ItemStack single = src.copyWithCount(1);
                    int uIdx = slotIndex - upgradeBase;
                    ItemStack rem = upgHandler.insertItem(uIdx, single, false);
                    if (rem.getCount() >= single.getCount()) {
                        throw new IllegalStateException("该升级槽不支持此物品或已达升级上限");
                    }
                    src.shrink(1);
                    if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                } else if (slotIndex >= cfgTotal && slotIndex < upgradeBase && partStorage != null) {
                    if (foundSlot < 0) throw new IllegalStateException("背包中没有 " + itemId);
                    ItemStack src = playerService.getInventoryItem(player, foundSlot);
                    int toMove = Math.min(amount, src.getCount());
                    ItemStack rem = partStorage.insertItem(slotIndex - cfgTotal, src.copyWithCount(toMove), false);
                    int moved = toMove - rem.getCount();
                    if (moved > 0) {
                        src.shrink(moved);
                        if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                    }
                } else if (slotIndex < 0) {
                    // Generic drop: try upgrade card first, then storage, then first empty filter slot
                    boolean handled = false;
                    if (upgHandler != null && foundSlot >= 0) {
                        ItemStack src = playerService.getInventoryItem(player, foundSlot);
                        ItemStack single = src.copyWithCount(1);
                        for (int u = 0; u < upgradeCount; u++) {
                            if (upgHandler.getStackInSlot(u).isEmpty() && upgHandler.isItemValid(u, single)) {
                                ItemStack rem = upgHandler.insertItem(u, single, false);
                                if (rem.isEmpty()) {
                                    src.shrink(1);
                                    if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                                    handled = true;
                                    break;
                                }
                            }
                        }
                    }
                    if (!handled && partStorage != null && foundSlot >= 0) {
                        ItemStack src = playerService.getInventoryItem(player, foundSlot);
                        int toMove = Math.min(amount, src.getCount());
                        ItemStack rem = insertIntoBlock(be, null, partStorage, src.copyWithCount(toMove), -1);
                        int moved = toMove - rem.getCount();
                        if (moved > 0) {
                            src.shrink(moved);
                            if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                            handled = true;
                        }
                    }
                    if (!handled && cfgInv != null && !itemId.isBlank()) {
                        for (int i = 0; i < cfgAvail; i++) {
                            if (readAe2ConfigSlotItem(cfgInv, i) == null) {
                                setAe2ConfigSlot(cfgInv, i, itemId);
                                handled = true;
                                break;
                            }
                        }
                        if (!handled) {
                            throw new IllegalStateException("可用过滤槽已满（可安装容量卡扩容）");
                        }
                    }
                }
            }
        } else if ("machine_to_machine".equals(direction)) {
            // Reordering or copying filter slots inside the same bus
            int srcSlot = params.has("srcSlot") ? params.get("srcSlot").getAsInt() : -1;
            if (cfgInv != null && srcSlot >= 0 && srcSlot < cfgTotal && slotIndex >= 0 && slotIndex < cfgAvail) {
                JsonObject srcIt = readAe2ConfigSlotItem(cfgInv, srcSlot);
                if (srcIt != null && srcIt.has("id")) {
                    setAe2ConfigSlot(cfgInv, slotIndex, srcIt.get("id").getAsString());
                }
            }
        }

        be.setChanged();
        try {
            be.getClass().getMethod("markForUpdate").invoke(be);
        } catch (Throwable ignored) {}
        BlockState st = level.getBlockState(pos);
        level.sendBlockUpdated(pos, st, st, 3);
        JsonObject out = new JsonObject();
        out.add("menu", buildMenuState(level, pos, face));
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    public JsonObject transfer(JsonObject params) {
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        BlockPos pos = resolveMainPos(level, new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt()));
        Direction face = params.has("face") && !params.get("face").isJsonNull()
            ? Direction.byName(params.get("face").getAsString()) : null;
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
            if (deny != null) throw new SecurityException(deny);
        }
        String direction = params.has("direction") ? params.get("direction").getAsString() : "to_player";
        int amount = params.has("amount") ? Math.max(1, Math.min(64, params.get("amount").getAsInt())) : 64;

        BlockEntity be = level.getBlockEntity(pos);
        Object ae2Host = resolveAe2GuiHost(be, face);
        if (ae2Host != null) {
            return transferAe2CableBusPart(level, player, pos, face, be, ae2Host, params, direction, amount);
        }
        if (isFunctionalDrawer(be)) {
            return transferFunctionalDrawer(level, player, pos, face, be, params, direction, amount);
        }
        List<Object> mekSlots = isMekanismTile(be) ? getMekInventorySlots(be) : null;
        IItemHandler handler = resolveItemHandler(level, pos, face);
        if (mekSlots == null && be != null && !isAe2InternalGuiTile(be) && ("to_player".equals(direction) || "to_machine".equals(direction))) {
            int reqSlot = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
                ? params.get("slotIndex").getAsInt() : -1;
            int capSlots = handler != null ? handler.getSlots() : (be instanceof Container c ? c.getContainerSize() : 0);
            if (capSlots == 0 || (reqSlot >= capSlots)) {
                BlockState st = level.getBlockState(pos);
                String itemId = params.has("itemId") && !params.get("itemId").isJsonNull() ? params.get("itemId").getAsString() : null;
                int prefPlayerSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull() ? params.get("playerSlot").getAsInt() : -1;
                if (transferViaRealMenu(level, player, pos, st, be, direction, reqSlot, amount, itemId, prefPlayerSlot)) {
                    be.setChanged();
                    level.sendBlockUpdated(pos, st, st, 3);
                    JsonObject out = new JsonObject();
                    out.add("menu", buildMenuState(level, pos, face));
                    out.add("player", playerService.getPlayerStateJson());
                    return out;
                }
            }
        }

        if ("fluid_interact".equals(direction)) {
            IFluidHandler fluidHandler = resolveFluids(level, pos);
            if (fluidHandler == null) {
                throw new IllegalStateException("该机器没有可交互的流体储罐");
            }
            if (params.has("srcX") && params.has("srcSlot") && !params.get("srcSlot").isJsonNull()) {
                int srcX = params.get("srcX").getAsInt();
                int srcY = params.has("srcY") ? params.get("srcY").getAsInt() : pos.getY();
                int srcZ = params.has("srcZ") ? params.get("srcZ").getAsInt() : pos.getZ();
                int srcSlot = params.get("srcSlot").getAsInt();
                BlockPos srcPos = new BlockPos(srcX, srcY, srcZ);
                BlockEntity srcBe = level.getBlockEntity(srcPos);
                List<Object> srcMekSlots = isMekanismTile(srcBe) ? getMekInventorySlots(srcBe) : null;
                IItemHandler srcHandler = resolveItemHandler(level, srcPos);
                ItemStack single = extractFromBlock(srcBe, srcMekSlots, srcHandler, srcSlot, 1);
                if (single.isEmpty()) {
                    throw new IllegalStateException("源槽位没有流体容器");
                }
                FluidActionResult far = FluidUtil.tryEmptyContainer(single, fluidHandler, Integer.MAX_VALUE, player, true);
                if (!far.isSuccess()) {
                    far = FluidUtil.tryFillContainer(single, fluidHandler, Integer.MAX_VALUE, player, true);
                }
                if (!far.isSuccess()) {
                    restoreToBlockSlot(player, srcBe, srcMekSlots, srcHandler, single, srcSlot);
                    if (srcBe != null) srcBe.setChanged();
                    throw new IllegalStateException("容器与该流体槽无法交互（流体不匹配或已满/为空）");
                }
                ItemStack resultStack = far.getResult();
                if (!resultStack.isEmpty()) {
                    restoreToBlockSlot(player, srcBe, srcMekSlots, srcHandler, resultStack.copy(), srcSlot);
                }
                if (be != null) {
                    be.setChanged();
                    BlockState st = level.getBlockState(pos);
                    level.sendBlockUpdated(pos, st, st, 3);
                }
                if (srcBe != null && srcBe != be) {
                    srcBe.setChanged();
                    BlockState sst = level.getBlockState(srcPos);
                    level.sendBlockUpdated(srcPos, sst, sst, 3);
                }
                JsonObject out = new JsonObject();
                out.add("menu", buildMenuState(level, pos, face));
                if (!srcPos.equals(pos)) {
                    out.add("srcMenu", buildMenuState(level, srcPos));
                }
                out.add("player", playerService.getPlayerStateJson());
                return out;
            }
            String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
                ? params.get("itemId").getAsString() : playerService.getSelectedItemId(player);
            if (itemId == null || itemId.isBlank()) {
                throw new IllegalStateException("请先拖入或选中流体容器（水桶/储罐）");
            }
            net.minecraft.world.entity.player.Inventory inv = player.getInventory();
            int foundSlot = -1;
            for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                ItemStack st = playerService.getInventoryItem(player, i);
                if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                    foundSlot = i;
                    break;
                }
            }
            if (foundSlot < 0) {
                throw new IllegalStateException("背包中没有 " + itemId);
            }
            ItemStack src = playerService.getInventoryItem(player, foundSlot);
            ItemStack single = src.copyWithCount(1);
            FluidActionResult far = FluidUtil.tryEmptyContainer(single, fluidHandler, Integer.MAX_VALUE, player, true);
            if (!far.isSuccess()) {
                far = FluidUtil.tryFillContainer(single, fluidHandler, Integer.MAX_VALUE, player, true);
            }
            if (!far.isSuccess()) {
                throw new IllegalStateException("容器与该流体槽无法交互（流体不匹配或已满/为空）");
            }
            src.shrink(1);
            if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
            ItemStack resultStack = far.getResult();
            if (!resultStack.isEmpty()) {
                playerService.insertNoDrop(inv, resultStack.copy(), true);
            }
            if (be != null) {
                be.setChanged();
                BlockState st = level.getBlockState(pos);
                level.sendBlockUpdated(pos, st, st, 3);
            }
            JsonObject out = new JsonObject();
            out.add("menu", buildMenuState(level, pos, face));
            out.add("player", playerService.getPlayerStateJson());
            return out;
        }

        if ("machine_to_machine".equals(direction)) {
            int srcX = params.has("srcX") ? params.get("srcX").getAsInt() : pos.getX();
            int srcY = params.has("srcY") ? params.get("srcY").getAsInt() : pos.getY();
            int srcZ = params.has("srcZ") ? params.get("srcZ").getAsInt() : pos.getZ();
            BlockPos srcPos = new BlockPos(srcX, srcY, srcZ);
            int srcSlot = params.get("srcSlot").getAsInt();
            int targetSlot = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
                ? params.get("slotIndex").getAsInt() : -1;

            if (srcPos.equals(pos) && targetSlot >= 0 && srcSlot == targetSlot) {
                JsonObject out = new JsonObject();
                out.add("menu", buildMenuState(level, pos, face));
                out.add("player", playerService.getPlayerStateJson());
                return out;
            }

            BlockEntity srcBe = level.getBlockEntity(srcPos);
            List<Object> srcMekSlots = isMekanismTile(srcBe) ? getMekInventorySlots(srcBe) : null;
            IItemHandler srcHandler = resolveItemHandler(level, srcPos);

            ItemStack extracted = extractFromBlock(srcBe, srcMekSlots, srcHandler, srcSlot, amount);
            if (!extracted.isEmpty()) {
                ItemStack remaining = insertIntoBlock(be, mekSlots, handler, extracted, targetSlot);
                if (targetSlot >= 0 && remaining.getCount() == extracted.getCount()) {
                    ItemStack dstExisting = extractFromBlock(be, mekSlots, handler, targetSlot, 64);
                    if (!dstExisting.isEmpty()) {
                        ItemStack remDst = insertIntoBlock(be, mekSlots, handler, extracted, targetSlot);
                        if (remDst.isEmpty()) {
                            ItemStack remSrc = insertIntoBlock(srcBe, srcMekSlots, srcHandler, dstExisting, srcSlot);
                            if (!remSrc.isEmpty()) {
                                restoreToBlockSlot(player, srcBe, srcMekSlots, srcHandler, remSrc, srcSlot);
                            }
                            remaining = ItemStack.EMPTY;
                        } else {
                            restoreToBlockSlot(player, be, mekSlots, handler, dstExisting, targetSlot);
                            restoreToBlockSlot(player, srcBe, srcMekSlots, srcHandler, remDst, srcSlot);
                            remaining = ItemStack.EMPTY;
                        }
                    }
                }
                if (!remaining.isEmpty()) {
                    restoreToBlockSlot(player, srcBe, srcMekSlots, srcHandler, remaining, srcSlot);
                }
            }
            if (be != null) {
                be.setChanged();
                BlockState st = level.getBlockState(pos);
                level.sendBlockUpdated(pos, st, st, 3);
            }
            if (srcBe != null && srcBe != be) {
                srcBe.setChanged();
                BlockState sst = level.getBlockState(srcPos);
                level.sendBlockUpdated(srcPos, sst, sst, 3);
            }

            JsonObject out = new JsonObject();
            out.add("menu", buildMenuState(level, pos, face));
            if (!srcPos.equals(pos)) {
                out.add("srcMenu", buildMenuState(level, srcPos));
            }
            out.add("player", playerService.getPlayerStateJson());
            return out;
        }

        if ("to_player".equals(direction)) {
            int slotIndex = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
                ? params.get("slotIndex").getAsInt() : -1;
            String reqItemId = params.has("itemId") && !params.get("itemId").isJsonNull()
                ? params.get("itemId").getAsString() : null;
            Object uninstallType = slotIndex < 0 ? findMekUpgradeType(reqItemId) : null;
            Object uninstallComp = uninstallType != null ? getMekUpgradeComponent(be) : null;
            if (uninstallType != null && uninstallComp != null) {
                // Uninstall Mekanism upgrades back into the player's inventory
                int installed = mekUpgradeCount(uninstallComp, uninstallType);
                int toRemove = Math.min(amount, Math.max(0, installed));
                try {
                    Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
                    Method removeUpgrade = uninstallComp.getClass().getMethod("removeUpgrade", upgradeCls, boolean.class);
                    for (int k = 0; k < toRemove; k++) {
                        removeUpgrade.invoke(uninstallComp, uninstallType, false);
                    }
                    Object outSlot = uninstallComp.getClass().getMethod("getUpgradeOutputSlot").invoke(uninstallComp);
                    Object actionExec = findEnumConstant("mekanism.api.Action", "EXECUTE");
                    Object autoManual = findEnumConstant("mekanism.api.AutomationType", "MANUAL");
                    Object autoInternal = findEnumConstant("mekanism.api.AutomationType", "INTERNAL");
                    if (outSlot != null && actionExec != null && autoManual != null) {
                        ItemStack outStack = invokeMekExtract(outSlot, 64, actionExec, autoManual, autoInternal);
                        if (!outStack.isEmpty()) {
                            ItemStack give = outStack.copy();
                            playerService.insertNoDrop(player.getInventory(), give, true);
                            if (!give.isEmpty()) {
                                // Player inventory full: put the leftovers back into the machine's upgrade output slot
                                try {
                                    Class<?> slotIface = Class.forName("mekanism.api.inventory.IInventorySlot");
                                    Method insert = slotIface.getMethod("insertItem", ItemStack.class, actionExec.getClass(), autoManual.getClass());
                                    insert.invoke(outSlot, give, actionExec, autoInternal != null ? autoInternal : autoManual);
                                } catch (Throwable ignored) {}
                            }
                        }
                    }
                } catch (Throwable t) {
                    Throwable cause = t.getCause() != null ? t.getCause() : t;
                    throw new IllegalStateException("卸载升级失败：" + cause.getMessage());
                }
                int removed = Math.max(0, installed - mekUpgradeCount(uninstallComp, uninstallType));
                if (removed <= 0) {
                    throw new IllegalStateException("没有已安装的该类型升级");
                }
            } else if (uninstallType != null && isMekanismTile(be) && slotIndex < 0) {
                throw new IllegalStateException("该机器没有升级槽位");
            } else if (mekSlots != null && slotIndex >= 0 && slotIndex < mekSlots.size()) {
                Object mekSlot = mekSlots.get(slotIndex);
                Object actionExec = findEnumConstant("mekanism.api.Action", "EXECUTE");
                Object autoManual = findEnumConstant("mekanism.api.AutomationType", "MANUAL");
                Object autoInternal = findEnumConstant("mekanism.api.AutomationType", "INTERNAL");
                if (actionExec != null && autoManual != null) {
                    ItemStack extracted = invokeMekExtract(mekSlot, amount, actionExec, autoManual, autoInternal);
                    if (!extracted.isEmpty()) {
                        playerService.insertNoDrop(player.getInventory(), extracted, true);
                    }
                }
            } else if (handler != null && slotIndex >= 0 && slotIndex < handler.getSlots()) {
                ItemStack extracted = handler.extractItem(slotIndex, amount, false);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                }
            } else if (be instanceof Container cont && slotIndex >= 0 && slotIndex < cont.getContainerSize()) {
                ItemStack extracted = cont.removeItem(slotIndex, amount);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                    cont.setChanged();
                }
            }
        } else if ("to_machine".equals(direction)) {
            String itemId = params.get("itemId").getAsString();
            int targetSlot = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
                ? params.get("slotIndex").getAsInt() : -1;
            int prefPlayerSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull()
                ? params.get("playerSlot").getAsInt() : -1;

            net.minecraft.world.entity.player.Inventory inv = player.getInventory();
            int foundSlot = -1;
            if (prefPlayerSlot >= 0 && prefPlayerSlot < PlayerContextService.TOTAL_INVENTORY_SLOTS) {
                ItemStack cand = playerService.getInventoryItem(player, prefPlayerSlot);
                if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                    foundSlot = prefPlayerSlot;
                }
            }
            if (foundSlot < 0) {
                for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                    ItemStack cand = playerService.getInventoryItem(player, i);
                    if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                        foundSlot = i;
                        break;
                    }
                }
            }
            if (foundSlot < 0) {
                throw new IllegalStateException("Player inventory does not have " + itemId);
            }

            // Preserve FULL ItemStack DataComponents (critical for AE2 storage cells, tools, enchanted items!)
            ItemStack srcStack = playerService.getInventoryItem(player, foundSlot);
            int toMove = Math.min(amount, srcStack.getCount());

            // Mekanism upgrade items install directly into the machine's upgrade component
            Object upgradeType = findMekUpgradeType(itemId);
            if (upgradeType != null && isMekanismTile(be)) {
                Object upgradeComp = getMekUpgradeComponent(be);
                if (upgradeComp == null) {
                    throw new IllegalStateException("该机器没有升级槽位");
                }
                int added = 0;
                try {
                    Class<?> upgradeCls = Class.forName("mekanism.api.Upgrade");
                    Method supports = upgradeComp.getClass().getMethod("supports", upgradeCls);
                    if (!Boolean.TRUE.equals(supports.invoke(upgradeComp, upgradeType))) {
                        throw new IllegalStateException("该机器不支持此升级类型");
                    }
                    Method addUpgrades = upgradeComp.getClass().getMethod("addUpgrades", upgradeCls, int.class);
                    Object addedObj = addUpgrades.invoke(upgradeComp, upgradeType, toMove);
                    if (addedObj instanceof Number n) added = n.intValue();
                } catch (IllegalStateException ise) {
                    throw ise;
                } catch (Throwable t) {
                    Throwable cause = t.getCause() != null ? t.getCause() : t;
                    throw new IllegalStateException("安装升级失败：" + cause.getMessage());
                }
                if (added <= 0) {
                    throw new IllegalStateException("该升级已达到安装上限");
                }
                srcStack.shrink(added);
                if (srcStack.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                if (be != null) {
                    be.setChanged();
                    BlockState st = level.getBlockState(pos);
                    level.sendBlockUpdated(pos, st, st, 3);
                }
                JsonObject out = new JsonObject();
                out.add("menu", buildMenuState(level, pos, face));
                out.add("player", playerService.getPlayerStateJson());
                return out;
            }

            ItemStack remaining = insertIntoBlock(be, mekSlots, handler, srcStack.copyWithCount(toMove), targetSlot);
            int inserted = toMove - remaining.getCount();
            if (inserted > 0) {
                srcStack.shrink(inserted);
                if (srcStack.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
            } else if (be != null && (be.getClass().getName().contains("DriveBlockEntity") || be.getClass().getName().endsWith(".MEChestBlockEntity"))) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Rejected cell insert into {} slot={} item={}x{}", be.getClass().getName(), targetSlot, toMove, itemId);
                throw new IllegalStateException("该槽位仅支持放入 AE2 存储元件（硬盘），或槽位已满");
            }
        }

        if (be != null) {
            be.setChanged();
            BlockState st = level.getBlockState(pos);
            level.sendBlockUpdated(pos, st, st, 3);
        }
        JsonObject out = new JsonObject();
        out.add("menu", buildMenuState(level, pos, face));
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    // --- Functional Storage Drawer Bridge ---

    public boolean isFunctionalDrawer(BlockEntity be) {
        if (be == null) return false;
        String cn = be.getClass().getName();
        if (!cn.startsWith("com.buuz135.functionalstorage.block.tile.")) return false;
        if (cn.contains("Controller") || cn.contains("Armory")) return false;
        try {
            be.getClass().getMethod("getStorageUpgrades");
            return true;
        } catch (Throwable ignored) {}
        return false;
    }

    public IItemHandler getFunctionalDrawerStorage(BlockEntity be) {
        if (be == null) return null;
        try {
            Object st = be.getClass().getMethod("getStorage").invoke(be);
            if (st instanceof IItemHandler ih) return ih;
        } catch (Throwable ignored) {}
        return null;
    }

    private IItemHandler getFunctionalDrawerUpgrades(BlockEntity be, String methodName) {
        if (be == null) return null;
        try {
            Object upg = be.getClass().getMethod(methodName).invoke(be);
            if (upg instanceof IItemHandler ih) return ih;
        } catch (Throwable ignored) {}
        return null;
    }

    public JsonObject buildFunctionalDrawerJson(BlockEntity be) {
        if (!isFunctionalDrawer(be)) return null;
        JsonObject out = new JsonObject();
        String cn = be.getClass().getSimpleName();
        String drawerType = "X_1";
        try {
            Object dt = be.getClass().getMethod("getDrawerType").invoke(be);
            if (dt != null) drawerType = dt.toString();
        } catch (Throwable ignored) {
            if (cn.contains("SimpleCompacting")) drawerType = "SIMPLE_COMPACTING";
            else if (cn.contains("Compacting")) drawerType = "COMPACTING";
            else if (cn.contains("Fluid")) drawerType = "FLUID";
            else if (cn.contains("Ender")) drawerType = "ENDER";
        }
        out.addProperty("drawerType", drawerType);
        try {
            Object facing = be.getClass().getMethod("getFacingDirection").invoke(be);
            if (facing instanceof Direction d) out.addProperty("facing", d.getName());
        } catch (Throwable ignored) {}
        boolean locked = false;
        try { locked = Boolean.TRUE.equals(be.getClass().getMethod("isLocked").invoke(be)); } catch (Throwable ignored) {}
        boolean voidUpg = false;
        try { voidUpg = Boolean.TRUE.equals(be.getClass().getMethod("isVoid").invoke(be)); } catch (Throwable ignored) {}
        boolean creative = false;
        try { creative = Boolean.TRUE.equals(be.getClass().getMethod("isCreative").invoke(be)); } catch (Throwable ignored) {}
        float mult = 1.0f;
        try {
            Object m = be.getClass().getMethod("getStorageMultiplier").invoke(be);
            if (m instanceof Number n && Float.isFinite(n.floatValue())) mult = n.floatValue();
        } catch (Throwable ignored) {}
        out.addProperty("locked", locked);
        out.addProperty("voidUpgrade", voidUpg);
        out.addProperty("creative", creative);
        out.addProperty("multiplier", mult);

        JsonArray slotList = new JsonArray();
        IItemHandler storage = getFunctionalDrawerStorage(be);
        if (storage != null) {
            List<?> bigStacks = null;
            List<?> compactResults = null;
            try {
                Object bs = storage.getClass().getMethod("getStoredStacks").invoke(storage);
                if (bs instanceof List<?> list) bigStacks = list;
            } catch (Throwable ignored) {}
            try {
                Object cr = storage.getClass().getMethod("getResultList").invoke(storage);
                if (cr instanceof List<?> list) compactResults = list;
            } catch (Throwable ignored) {}
            int n = Math.min(storage.getSlots(), 8);
            for (int i = 0; i < n; i++) {
                ItemStack stack = storage.getStackInSlot(i);
                int count = stack.isEmpty() ? 0 : stack.getCount();
                String itemId = stack.isEmpty() ? "" : BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
                if (bigStacks != null && i < bigStacks.size()) {
                    Object bsObj = bigStacks.get(i);
                    if (bsObj != null) {
                        try {
                            Object amtObj = bsObj.getClass().getMethod("getAmount").invoke(bsObj);
                            if (amtObj instanceof Number num) count = Math.max(0, num.intValue());
                            if (itemId.isEmpty()) {
                                Object stObj = bsObj.getClass().getMethod("getStack").invoke(bsObj);
                                if (stObj instanceof ItemStack is && !is.isEmpty()) {
                                    itemId = BuiltInRegistries.ITEM.getKey(is.getItem()).toString();
                                }
                            }
                        } catch (Throwable ignored) {}
                    }
                } else if (compactResults != null && i < compactResults.size() && itemId.isEmpty()) {
                    Object crObj = compactResults.get(i);
                    if (crObj != null) {
                        try {
                            Object stObj = crObj.getClass().getMethod("getResult").invoke(crObj);
                            if (stObj instanceof ItemStack is && !is.isEmpty()) {
                                itemId = BuiltInRegistries.ITEM.getKey(is.getItem()).toString();
                            }
                        } catch (Throwable ignored) {}
                    }
                }
                int limit = 0;
                try { limit = storage.getSlotLimit(i); } catch (Throwable ignored) {}
                JsonObject so = new JsonObject();
                so.addProperty("index", i);
                so.addProperty("itemId", itemId);
                so.addProperty("count", count);
                so.addProperty("limit", limit);
                slotList.add(so);
            }
        } else {
            // Fluid Drawer
            try {
                Object fh = be.getClass().getMethod("getFluidHandler").invoke(be);
                if (fh instanceof IFluidHandler fluids) {
                    FluidStack[] filters = null;
                    try {
                        Object fsObj = fh.getClass().getMethod("getFilterStack").invoke(fh);
                        if (fsObj instanceof FluidStack[] arr) filters = arr;
                    } catch (Throwable ignored) {}
                    int tanks = Math.min(fluids.getTanks(), 8);
                    for (int i = 0; i < tanks; i++) {
                        FluidStack fs = fluids.getFluidInTank(i);
                        int cap = fluids.getTankCapacity(i);
                        String fid = !fs.isEmpty() ? BuiltInRegistries.FLUID.getKey(fs.getFluid()).toString() : "";
                        if (fid.isEmpty() && filters != null && i < filters.length && filters[i] != null && !filters[i].isEmpty()) {
                            fid = BuiltInRegistries.FLUID.getKey(filters[i].getFluid()).toString();
                        }
                        JsonObject so = new JsonObject();
                        so.addProperty("index", i);
                        so.addProperty("itemId", fid);
                        so.addProperty("count", fs.getAmount());
                        so.addProperty("limit", cap);
                        so.addProperty("fluid", true);
                        slotList.add(so);
                    }
                }
            } catch (Throwable ignored) {}
        }
        out.add("slots", slotList);
        IItemHandler sUpg = getFunctionalDrawerUpgrades(be, "getStorageUpgrades");
        IItemHandler uUpg = getFunctionalDrawerUpgrades(be, "getUtilityUpgrades");
        out.addProperty("storageUpgradeSlots", sUpg != null ? sUpg.getSlots() : 0);
        out.addProperty("utilityUpgradeSlots", uUpg != null ? uUpg.getSlots() : 0);
        return out;
    }

    private JsonObject transferFunctionalDrawer(
        ServerLevel level,
        ServerPlayer player,
        BlockPos pos,
        Direction face,
        BlockEntity be,
        JsonObject params,
        String direction,
        int amount
    ) {
        IItemHandler storage = getFunctionalDrawerStorage(be);
        IItemHandler sUpg = getFunctionalDrawerUpgrades(be, "getStorageUpgrades");
        IItemHandler uUpg = getFunctionalDrawerUpgrades(be, "getUtilityUpgrades");
        int storageCount = storage != null ? Math.min(storage.getSlots(), 16) : 0;
        int sUpgCount = sUpg != null ? Math.min(sUpg.getSlots(), 8) : 0;
        int uUpgBase = storageCount + sUpgCount;
        int uUpgCount = uUpg != null ? Math.min(uUpg.getSlots(), 8) : 0;

        int slotIndex = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
            ? params.get("slotIndex").getAsInt() : -1;
        boolean upgradeChanged = false;

        if ("to_player".equals(direction)) {
            if (slotIndex >= 0 && slotIndex < storageCount && storage != null) {
                ItemStack extracted = storage.extractItem(slotIndex, amount, false);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                }
            } else if (slotIndex >= storageCount && slotIndex < uUpgBase && sUpg != null) {
                ItemStack extracted = sUpg.extractItem(slotIndex - storageCount, amount, false);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                    upgradeChanged = true;
                }
            } else if (slotIndex >= uUpgBase && slotIndex < uUpgBase + uUpgCount && uUpg != null) {
                ItemStack extracted = uUpg.extractItem(slotIndex - uUpgBase, amount, false);
                if (!extracted.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), extracted, true);
                    upgradeChanged = true;
                }
            }
        } else if ("to_machine".equals(direction)) {
            String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
                ? params.get("itemId").getAsString() : "";
            int prefPlayerSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull()
                ? params.get("playerSlot").getAsInt() : -1;
            int foundSlot = -1;
            if (prefPlayerSlot >= 0 && prefPlayerSlot < PlayerContextService.TOTAL_INVENTORY_SLOTS) {
                ItemStack cand = playerService.getInventoryItem(player, prefPlayerSlot);
                if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                    foundSlot = prefPlayerSlot;
                }
            }
            if (foundSlot < 0) {
                for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                    ItemStack cand = playerService.getInventoryItem(player, i);
                    if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                        foundSlot = i;
                        break;
                    }
                }
            }
            if (foundSlot < 0) throw new IllegalStateException("背包中没有 " + itemId);
            ItemStack src = playerService.getInventoryItem(player, foundSlot);
            int toMove = Math.min(amount, src.getCount());

            if (slotIndex >= storageCount && slotIndex < uUpgBase && sUpg != null) {
                ItemStack rem = sUpg.insertItem(slotIndex - storageCount, src.copyWithCount(1), false);
                if (rem.getCount() >= 1) throw new IllegalStateException("该槽位仅支持 Functional Storage 存储升级插件");
                src.shrink(1);
                if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                upgradeChanged = true;
            } else if (slotIndex >= uUpgBase && slotIndex < uUpgBase + uUpgCount && uUpg != null) {
                ItemStack rem = uUpg.insertItem(slotIndex - uUpgBase, src.copyWithCount(1), false);
                if (rem.getCount() >= 1) throw new IllegalStateException("该槽位仅支持 Functional Storage 功能插件（虚空/拉取/推送/红石等）");
                src.shrink(1);
                if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                upgradeChanged = true;
            } else if (slotIndex >= 0 && slotIndex < storageCount && storage != null) {
                ItemStack rem = storage.insertItem(slotIndex, src.copyWithCount(toMove), false);
                int moved = toMove - rem.getCount();
                if (moved > 0) {
                    src.shrink(moved);
                    if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                }
            } else if (slotIndex < 0 && storage != null) {
                ItemStack rem = insertIntoBlock(be, null, storage, src.copyWithCount(toMove), -1);
                int moved = toMove - rem.getCount();
                if (moved > 0) {
                    src.shrink(moved);
                    if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                }
            }
        }

        if (upgradeChanged) {
            try { be.getClass().getMethod("recalculateUpgrades").invoke(be); } catch (Throwable ignored) {}
        }
        be.setChanged();
        try { be.getClass().getMethod("markForUpdate").invoke(be); } catch (Throwable ignored) {}
        BlockState st = level.getBlockState(pos);
        level.sendBlockUpdated(pos, st, st, 3);
        JsonObject out = new JsonObject();
        out.add("menu", buildMenuState(level, pos, face));
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    // --- Universal AbstractContainerMenu Fallback ---

    private MenuProvider resolveMenuProvider(ServerLevel level, BlockPos pos, BlockState state, BlockEntity be) {
        if (be instanceof MenuProvider mp) return mp;
        try {
            return state.getMenuProvider(level, pos);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private String classifyRealMenuSlotRole(net.minecraft.world.inventory.Slot slot) {
        String cn = slot.getClass().getSimpleName().toLowerCase();
        if (cn.contains("result") || cn.contains("output")) return "output";
        if (cn.contains("fuel")) return "fuel";
        if (cn.contains("upgrade") || cn.contains("augment")) return "upgrade";
        if (cn.contains("energy") || cn.contains("battery") || cn.contains("charge")) return "energy";
        if (cn.contains("fluid") || cn.contains("bucket") || cn.contains("tank") || cn.contains("catalyst")) return "extra";
        if (cn.contains("filter") || cn.contains("ghost") || cn.contains("fake")) return "filter";
        if (cn.contains("input")) return "input";
        try {
            if (!slot.mayPlace(new ItemStack(Items.STONE))) return "output";
        } catch (Throwable ignored) {}
        return "storage";
    }

    private JsonArray probeRealMenuSlots(ServerLevel level, BlockPos pos, BlockState state, BlockEntity be, String blockId) {
        MenuProvider provider = resolveMenuProvider(level, pos, state, be);
        if (provider == null) return null;
        ServerPlayer player = playerService.resolvePlayer(level);
        net.minecraft.world.inventory.AbstractContainerMenu menu = null;
        try {
            menu = provider.createMenu(0, player.getInventory(), player);
            if (menu == null || menu.slots == null || menu.slots.isEmpty()) return null;
            JsonArray arr = new JsonArray();
            int idx = 0;
            for (net.minecraft.world.inventory.Slot s : menu.slots) {
                if (s == null || s.container instanceof net.minecraft.world.entity.player.Inventory) continue;
                if (idx >= 108) break;
                ItemStack stack = s.getItem();
                JsonObject sObj = new JsonObject();
                sObj.addProperty("index", idx);
                sObj.addProperty("x", s.x);
                sObj.addProperty("y", s.y);
                if (stack == null || stack.isEmpty()) {
                    sObj.add("item", JsonNull.INSTANCE);
                } else {
                    JsonObject it = new JsonObject();
                    it.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    it.addProperty("count", stack.getCount());
                    JsonObject pat = dev.webmodpacks.bridge.adapter.Ae2PatternMetadata.describe(stack, level);
                    if (pat != null) it.add("pattern", pat);
                    sObj.add("item", it);
                }
                sObj.addProperty("role", classifyRealMenuSlotRole(s));
                arr.add(sObj);
                idx++;
            }
            return arr;
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (menu != null) {
                try { menu.removed(player); } catch (Throwable ignored) {}
            }
        }
    }

    private boolean transferViaRealMenu(
        ServerLevel level,
        ServerPlayer player,
        BlockPos pos,
        BlockState state,
        BlockEntity be,
        String direction,
        int slotIndex,
        int amount,
        String itemId,
        int prefPlayerSlot
    ) {
        MenuProvider provider = resolveMenuProvider(level, pos, state, be);
        if (provider == null) return false;
        net.minecraft.world.inventory.AbstractContainerMenu menu = null;
        try {
            menu = provider.createMenu(0, player.getInventory(), player);
            if (menu == null || menu.slots == null) return false;
            java.util.List<net.minecraft.world.inventory.Slot> machineSlots = new java.util.ArrayList<>();
            for (net.minecraft.world.inventory.Slot s : menu.slots) {
                if (s != null && !(s.container instanceof net.minecraft.world.entity.player.Inventory)) {
                    machineSlots.add(s);
                }
            }
            if (machineSlots.isEmpty()) return false;
            if ("to_player".equals(direction)) {
                if (slotIndex < 0 || slotIndex >= machineSlots.size()) return false;
                net.minecraft.world.inventory.Slot target = machineSlots.get(slotIndex);
                if (!target.hasItem() || !target.mayPickup(player)) return false;
                ItemStack taken = target.safeTake(amount, Integer.MAX_VALUE, player);
                if (!taken.isEmpty()) {
                    playerService.insertNoDrop(player.getInventory(), taken, true);
                    target.setChanged();
                    menu.broadcastChanges();
                    return true;
                }
                return false;
            }
            if ("to_machine".equals(direction) && itemId != null && !itemId.isBlank()) {
                int foundSlot = -1;
                if (prefPlayerSlot >= 0 && prefPlayerSlot < PlayerContextService.TOTAL_INVENTORY_SLOTS) {
                    ItemStack cand = playerService.getInventoryItem(player, prefPlayerSlot);
                    if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                        foundSlot = prefPlayerSlot;
                    }
                }
                if (foundSlot < 0) {
                    for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                        ItemStack cand = playerService.getInventoryItem(player, i);
                        if (!cand.isEmpty() && BuiltInRegistries.ITEM.getKey(cand.getItem()).toString().equals(itemId)) {
                            foundSlot = i;
                            break;
                        }
                    }
                }
                if (foundSlot < 0) return false;
                ItemStack src = playerService.getInventoryItem(player, foundSlot);
                int toMove = Math.min(amount, src.getCount());
                ItemStack moving = src.copyWithCount(toMove);
                if (slotIndex >= 0 && slotIndex < machineSlots.size()) {
                    net.minecraft.world.inventory.Slot target = machineSlots.get(slotIndex);
                    if (!target.mayPlace(moving)) return false;
                    ItemStack rem = target.safeInsert(moving, toMove);
                    int moved = toMove - rem.getCount();
                    if (moved > 0) {
                        src.shrink(moved);
                        if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                        target.setChanged();
                        menu.broadcastChanges();
                        return true;
                    }
                    return false;
                }
                int totalMoved = 0;
                for (net.minecraft.world.inventory.Slot target : machineSlots) {
                    if (moving.isEmpty()) break;
                    if (!target.mayPlace(moving)) continue;
                    int before = moving.getCount();
                    moving = target.safeInsert(moving, before);
                    int moved = before - moving.getCount();
                    if (moved > 0) {
                        totalMoved += moved;
                        target.setChanged();
                    }
                }
                if (totalMoved > 0) {
                    src.shrink(totalMoved);
                    if (src.isEmpty()) playerService.setInventoryItem(player, foundSlot, ItemStack.EMPTY);
                    menu.broadcastChanges();
                    return true;
                }
            }
            return false;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (menu != null) {
                try { menu.removed(player); } catch (Throwable ignored) {}
            }
        }
    }

    private IItemHandler resolveItemHandler(ServerLevel level, BlockPos pos) {
        return resolveItemHandler(level, pos, null);
    }

    private IItemHandler resolveItemHandler(ServerLevel level, BlockPos pos, Direction face) {
        BlockEntity be = level.getBlockEntity(pos);
        // AE2 Drive / ME Chest / Inscriber: ALWAYS prefer getInternalInventory() FIRST!
        // (On ae2:chest the block capability exposes cell *contents* instead of the cell bay slot!)
        if (isAe2InternalGuiTile(be)) {
            IItemHandler ih = unwrapAe2Inventory(be);
            if (ih != null) return ih;
        }
        // AE2 Cable Bus multipart: resolve inventory for the clicked face's part
        if (isAe2CableBus(be)) {
            Object part = resolveAe2CablePart(be, face);
            IItemHandler ih = unwrapAe2Inventory(part);
            if (ih != null) return ih;
        }
        // Menus mirror the in-game GUI, which always exposes the block's full inventory.
        // Sided wrappers hide slots (vanilla furnace: UP={input}, DOWN={output,fuel}, sides={fuel}),
        // so the unsided capability must win and the clicked face is only a fallback.
        IItemHandler h = level.getCapability(Capabilities.ItemHandler.BLOCK, pos, null);
        if (h != null) return h;
        if (face != null) {
            IItemHandler hf = level.getCapability(Capabilities.ItemHandler.BLOCK, pos, face);
            if (hf != null) return hf;
        }
        for (Direction d : Direction.values()) {
            h = level.getCapability(Capabilities.ItemHandler.BLOCK, pos, d);
            if (h != null) return h;
        }
        // Generic AE2 fallback
        if (be != null && be.getClass().getName().startsWith("appeng.")) {
            IItemHandler ih = unwrapAe2Inventory(be);
            if (ih != null) return ih;
        }
        return null;
    }

    private IEnergyStorage resolveEnergy(ServerLevel level, BlockPos pos) {
        IEnergyStorage e = level.getCapability(Capabilities.EnergyStorage.BLOCK, pos, null);
        if (e != null) return e;
        for (Direction d : Direction.values()) {
            e = level.getCapability(Capabilities.EnergyStorage.BLOCK, pos, d);
            if (e != null) return e;
        }
        return null;
    }

    private IFluidHandler resolveFluids(ServerLevel level, BlockPos pos) {
        IFluidHandler f = level.getCapability(Capabilities.FluidHandler.BLOCK, pos, null);
        if (f != null) return f;
        for (Direction d : Direction.values()) {
            f = level.getCapability(Capabilities.FluidHandler.BLOCK, pos, d);
            if (f != null) return f;
        }
        return null;
    }
}
