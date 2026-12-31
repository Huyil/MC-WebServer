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
import net.minecraft.world.Nameable;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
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
        "minecraft:chiseled_bookshelf"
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
        try {
            Method m = be.getClass().getMethod("getInventorySlots", Direction.class);
            Object res = m.invoke(be, (Object) null);
            if (res instanceof List<?> list) return (List<Object>) list;
        } catch (Throwable ignored) {}
        return null;
    }

    private Object findEnumConstant(String className, String name) {
        try {
            Class<?> cls = Class.forName(className);
            Object[] consts = cls.getEnumConstants();
            if (consts != null) {
                for (Object c : consts) {
                    if (c.toString().equalsIgnoreCase(name)) return c;
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    public boolean canBuildMenu(ServerLevel level, BlockPos pos, Direction face) {
        BlockEntity be = level.getBlockEntity(pos);
        if (be == null) return false;
        if (isItemDisplayHost(level, be)) return false;
        if (isMekanismTile(be) || isAe2InternalGuiTile(be)) return true;
        if (be instanceof Container || be instanceof net.minecraft.world.MenuProvider) return true;
        if (resolveItemHandler(level, pos, face) != null) return true;
        if (resolveEnergy(level, pos) != null) return true;
        return resolveFluids(level, pos) != null;
    }

    public boolean isDefinitelyGui(ServerLevel level, BlockPos pos, Direction face) {
        BlockEntity be = level.getBlockEntity(pos);
        if (be == null) return false;
        if (isKnownGuiBlock(level, pos, be)) return true;
        if (isItemDisplayHost(level, be)) return false;
        if (containerSlotCount(level, be) > 1) return true;
        if (hasRealMenu(be)) return true;
        if (resolveEnergy(level, pos) != null) return true;
        return resolveFluids(level, pos) != null;
    }

    private boolean isKnownGuiBlock(ServerLevel level, BlockPos pos, BlockEntity be) {
        if (isMekanismTile(be) || isAe2InternalGuiTile(be)) return true;
        String cn = be.getClass().getName();
        if (cn.startsWith("sonar.fluxnetworks.")) return true;
        if (cn.startsWith("me.desht.pneumaticcraft.") && be instanceof net.minecraft.world.MenuProvider) return true;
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

    private Object resolveAe2CablePart(BlockEntity be, Direction face) {
        if (!isAe2CableBus(be)) return null;
        try {
            Method getPart = be.getClass().getMethod("getPart", Direction.class);
            if (face != null) {
                Object p = getPart.invoke(be, face);
                if (p != null) return p;
            }
            for (Direction d : Direction.values()) {
                Object p = getPart.invoke(be, d);
                if (p != null) return p;
            }
        } catch (Throwable ignored) {}
        return null;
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

    private IItemHandler unwrapAe2Inventory(Object target) {
        if (target == null) return null;
        String cn = target.getClass().getName();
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
        BlockState state = level.getBlockState(pos);
        BlockEntity be = level.getBlockEntity(pos);
        String blockId = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();

        String title = state.getBlock().getName().getString();
        if (be instanceof Nameable nameable && nameable.hasCustomName()) {
            title = nameable.getDisplayName().getString();
        }
        if (isAe2CableBus(be)) {
            Object part = resolveAe2CablePart(be, face);
            if (part != null) {
                String pName = part.getClass().getSimpleName().replace("Part", "");
                title = "AE2 " + pName + (face != null ? " (" + face.getName() + ")" : "");
            }
        }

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
                Method m = be.getClass().getMethod("getEnergyContainers", Direction.class);
                Object res = m.invoke(be, (Object) null);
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
                Method m = be.getClass().getMethod("getChemicalTanks", Direction.class);
                Object res = m.invoke(be, (Object) null);
                if (res instanceof List<?> tanks && !tanks.isEmpty()) {
                    JsonArray cArr = new JsonArray();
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
        if (mekSlots != null && !mekSlots.isEmpty()) {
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
            if (handler != null) {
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
        if (isMek) appendMekUpgrades(out, be);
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
        BlockPos pos = new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt());
        Direction face = params.has("face") && !params.get("face").isJsonNull()
            ? Direction.byName(params.get("face").getAsString()) : null;
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
            if (deny != null) throw new SecurityException(deny);
        }
        return buildMenuState(level, pos, face);
    }

    public JsonObject transfer(JsonObject params) {
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        BlockPos pos = new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt());
        Direction face = params.has("face") && !params.get("face").isJsonNull()
            ? Direction.byName(params.get("face").getAsString()) : null;
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
            if (deny != null) throw new SecurityException(deny);
        }
        String direction = params.has("direction") ? params.get("direction").getAsString() : "to_player";
        int amount = params.has("amount") ? Math.max(1, Math.min(64, params.get("amount").getAsInt())) : 64;

        BlockEntity be = level.getBlockEntity(pos);
        List<Object> mekSlots = isMekanismTile(be) ? getMekInventorySlots(be) : null;
        IItemHandler handler = resolveItemHandler(level, pos, face);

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
