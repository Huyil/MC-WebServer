package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.service.ContainerBridgeService;
import dev.webmodpacks.bridge.service.PlayerContextService;
import dev.webmodpacks.bridge.service.WorldBridgeService;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.component.DataComponentType;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.component.ItemContainerContents;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.neoforged.fml.ModList;
import net.neoforged.neoforge.items.ItemStackHandler;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;

/**
 * Soft-dependency reflection bridge for Create 6.0.10 filters (MC 1.21.1 / NeoForge).
 *
 * <p>Block side: reads every Create {@code FilteringBehaviour} exposed by a block entity
 * ({@code getAllBehaviours()}), including funnels, smart chutes and sided filters (brass tunnel).
 * Writes go through {@code FilteringBehaviour.setFilter(ItemStack)} / {@code setFilter(Direction, ItemStack)}
 * and the public {@code count} / {@code upTo} fields.</p>
 *
 * <p>Item side: edits the 18 ghost slots of a held List Filter ({@code create:filter}) stored in the
 * {@code create:filter_items} / {@code create:filter_items_blacklist} / {@code create:filter_items_respect_nbt}
 * data components via {@code ListFilterItem.getFilterItemHandler(ItemStack)}.</p>
 */
public class CreateFilterBridgeAdapter {
    private static final String FILTERING_BEHAVIOUR =
        "com.simibubi.create.foundation.blockEntity.behaviour.filtering.FilteringBehaviour";
    private static final String SIDED_FILTERING_BEHAVIOUR =
        "com.simibubi.create.foundation.blockEntity.behaviour.filtering.SidedFilteringBehaviour";
    private static final String ALL_DATA_COMPONENTS = "com.simibubi.create.AllDataComponents";
    private static final String FILTER_ITEM = "com.simibubi.create.content.logistics.filter.FilterItem";
    private static final String LIST_FILTER_ITEM = "com.simibubi.create.content.logistics.filter.ListFilterItem";

    private static final String COMPONENT_FILTER_ITEMS = "FILTER_ITEMS";
    private static final String COMPONENT_FILTER_BLACKLIST = "FILTER_ITEMS_BLACKLIST";
    private static final String COMPONENT_FILTER_RESPECT_NBT = "FILTER_ITEMS_RESPECT_NBT";

    /** Behaviour subclasses that look like filters but drive other GUIs / pricing logic. */
    private static final String[] EXCLUDED_BEHAVIOUR_SUFFIXES = {
        "FactoryPanelBehaviour",
        "TableClothFilteringBehaviour"
    };

    private static final int DEFAULT_MAX_AMOUNT = 64;
    private static final int INVENTORY_SLOTS = PlayerContextService.TOTAL_INVENTORY_SLOTS;

    private final MinecraftServer server;
    private final PlayerContextService playerService;
    private final WorldBridgeService worldService;
    private final FtbChunksBridgeAdapter chunksAdapter;
    private final ContainerBridgeService containerService;

    public CreateFilterBridgeAdapter(
        MinecraftServer server,
        PlayerContextService playerService,
        WorldBridgeService worldService,
        FtbChunksBridgeAdapter chunksAdapter,
        ContainerBridgeService containerService
    ) {
        this.server = server;
        this.playerService = playerService;
        this.worldService = worldService;
        this.chunksAdapter = chunksAdapter;
        this.containerService = containerService;
    }

    public boolean isAvailable() {
        try {
            return ModList.get().isLoaded("create") && Class.forName(FILTERING_BEHAVIOUR) != null;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private ServerLevel activeLevel() {
        if (worldService != null) {
            ServerLevel level = worldService.getActiveLevel();
            if (level != null) return level;
        }
        return playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
    }

    private void checkEditPermission(ServerLevel level, BlockPos pos) {
        if (chunksAdapter == null) return;
        String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
        if (deny != null) throw new SecurityException(deny);
    }

    private static int requireInt(JsonObject params, String key) {
        if (params == null || !params.has(key) || params.get(key).isJsonNull()) {
            throw new IllegalArgumentException("缺少参数: " + key);
        }
        try {
            return params.get(key).getAsInt();
        } catch (Throwable t) {
            throw new IllegalArgumentException("参数格式错误: " + key);
        }
    }

    private static String itemId(ItemStack stack) {
        return BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
    }

    private static String messageOf(Throwable t) {
        if (t == null) return "未知错误";
        String msg = t.getMessage();
        return (msg == null || msg.isBlank()) ? t.getClass().getSimpleName() : msg;
    }

    private static boolean classHierarchyContains(Class<?> cls, String className) {
        for (Class<?> cur = cls; cur != null && cur != Object.class; cur = cur.getSuperclass()) {
            if (className.equals(cur.getName())) return true;
        }
        return false;
    }

    private static boolean isFilteringBehaviour(Object behaviour) {
        return behaviour != null && classHierarchyContains(behaviour.getClass(), FILTERING_BEHAVIOUR);
    }

    private static boolean isSidedFilteringBehaviour(Object behaviour) {
        return behaviour != null && classHierarchyContains(behaviour.getClass(), SIDED_FILTERING_BEHAVIOUR);
    }

    private static boolean isCreateFilterItem(ItemStack stack) {
        return stack != null && !stack.isEmpty() && classHierarchyContains(stack.getItem().getClass(), FILTER_ITEM);
    }

    private static boolean isListFilterItem(ItemStack stack) {
        return stack != null && !stack.isEmpty() && classHierarchyContains(stack.getItem().getClass(), LIST_FILTER_ITEM);
    }

    private static boolean isActiveBehaviour(Object behaviour) {
        try {
            Object value = behaviour.getClass().getMethod("isActive").invoke(behaviour);
            if (value instanceof Boolean b) return b;
        } catch (Throwable ignored) {
        }
        return true;
    }

    private static boolean isExcludedBehaviour(Object behaviour) {
        String cls = behaviour.getClass().getName();
        for (String suffix : EXCLUDED_BEHAVIOUR_SUFFIXES) {
            if (cls.endsWith(suffix)) return true;
        }
        return false;
    }

    private static final class FilterTarget {
        final Object behaviour;
        final String side;

        FilterTarget(Object behaviour, String side) {
            this.behaviour = behaviour;
            this.side = side;
        }
    }

    private List<FilterTarget> collectFilterTargets(BlockEntity be) {
        List<FilterTarget> targets = new ArrayList<>();
        if (be == null) return targets;
        Collection<?> behaviours;
        try {
            Object res = be.getClass().getMethod("getAllBehaviours").invoke(be);
            if (!(res instanceof Collection<?> col)) return targets;
            behaviours = col;
        } catch (Throwable ignored) {
            return targets;
        }
        for (Object behaviour : behaviours) {
            if (!isFilteringBehaviour(behaviour)) continue;
            if (isExcludedBehaviour(behaviour)) continue;
            if (isSidedFilteringBehaviour(behaviour)) {
                for (Direction dir : Direction.values()) {
                    Object sub = null;
                    try {
                        sub = behaviour.getClass().getMethod("get", Direction.class).invoke(behaviour, dir);
                    } catch (Throwable ignored) {
                    }
                    if (!isFilteringBehaviour(sub) || isExcludedBehaviour(sub) || !isActiveBehaviour(sub)) continue;
                    targets.add(new FilterTarget(sub, dir.getName()));
                }
                continue;
            }
            // Andesite funnels share FunnelBlockEntity but only activate their FilteringBehaviour on brass funnels.
            if (!isActiveBehaviour(behaviour)) continue;
            targets.add(new FilterTarget(behaviour, null));
        }
        return targets;
    }

    private static ItemStack readFilter(Object behaviour) {
        try {
            Object value = behaviour.getClass().getMethod("getFilter").invoke(behaviour);
            if (value instanceof ItemStack stack) return stack;
        } catch (Throwable ignored) {
        }
        return ItemStack.EMPTY;
    }

    private static int readAmount(Object behaviour) {
        try {
            Object value = behaviour.getClass().getMethod("getAmount").invoke(behaviour);
            if (value instanceof Number n) return n.intValue();
        } catch (Throwable ignored) {
        }
        return 0;
    }

    private static boolean readUpTo(Object behaviour) {
        try {
            Field f = behaviour.getClass().getField("upTo");
            return f.getBoolean(behaviour);
        } catch (Throwable ignored) {
            return true;
        }
    }

    private static int readMaxAmount(Object behaviour, ItemStack filter) {
        try {
            Object value = behaviour.getClass().getMethod("getMaxStackSize", ItemStack.class).invoke(behaviour, filter);
            if (value instanceof Number n) return Math.max(1, n.intValue());
        } catch (Throwable ignored) {
        }
        if (filter == null || filter.isEmpty()) return DEFAULT_MAX_AMOUNT;
        try {
            return Math.max(1, filter.getMaxStackSize());
        } catch (Throwable ignored) {
            return DEFAULT_MAX_AMOUNT;
        }
    }

    private static boolean readBooleanField(Object behaviour, String fieldName) {
        // recipeFilter / fluidFilter are package-private in FilteringBehaviour, so walk declared fields.
        for (Class<?> cur = behaviour.getClass(); cur != null && cur != Object.class; cur = cur.getSuperclass()) {
            try {
                Field f = cur.getDeclaredField(fieldName);
                try {
                    f.setAccessible(true);
                } catch (Throwable ignored) {
                }
                return f.getBoolean(behaviour);
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                return false;
            }
        }
        return false;
    }

    private JsonObject serializeBlockSlot(int index, FilterTarget target) {
        Object behaviour = target.behaviour;
        JsonObject o = new JsonObject();
        o.addProperty("index", index);
        if (target.side != null) o.addProperty("side", target.side);

        ItemStack filter = readFilter(behaviour);
        if (filter.isEmpty()) {
            o.add("itemId", JsonNull.INSTANCE);
            o.addProperty("count", 0);
        } else {
            o.addProperty("itemId", itemId(filter));
            o.addProperty("count", filter.getCount());
            try {
                o.addProperty("name", filter.getHoverName().getString());
            } catch (Throwable ignored) {
            }
            o.addProperty("isFilterItem", isCreateFilterItem(filter));
        }

        int maxAmount = readMaxAmount(behaviour, filter);
        boolean upTo = readUpTo(behaviour);
        int rawAmount = readAmount(behaviour);
        boolean anyAmount = rawAmount <= 0 || (upTo && rawAmount >= maxAmount);
        int amount = anyAmount ? 0 : Math.min(rawAmount, maxAmount);

        boolean countVisible = false;
        try {
            countVisible = Boolean.TRUE.equals(behaviour.getClass().getMethod("isCountVisible").invoke(behaviour));
        } catch (Throwable ignored) {
        }
        boolean active = true;
        try {
            Object v = behaviour.getClass().getMethod("isActive").invoke(behaviour);
            if (v instanceof Boolean b) active = b;
        } catch (Throwable ignored) {
        }

        o.addProperty("amount", amount);
        o.addProperty("upTo", upTo);
        o.addProperty("anyAmount", anyAmount);
        o.addProperty("countVisible", countVisible);
        o.addProperty("maxAmount", maxAmount);
        o.addProperty("active", active);
        o.addProperty("fluid", readBooleanField(behaviour, "fluidFilter"));
        o.addProperty("recipe", readBooleanField(behaviour, "recipeFilter"));
        return o;
    }

    private JsonObject buildBlockState(ServerLevel level, BlockPos pos) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("supported", false);
        if (!isAvailable()) {
            out.addProperty("reason", "Create 模组未安装");
            return out;
        }
        BlockState state = level.getBlockState(pos);
        String blockId = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
        out.addProperty("blockId", blockId);
        try {
            out.addProperty("title", state.getBlock().getName().getString());
        } catch (Throwable ignored) {
            out.addProperty("title", blockId);
        }
        if (state.isAir()) {
            out.addProperty("reason", "此处没有方块");
            return out;
        }
        BlockEntity be = level.getBlockEntity(pos);
        List<FilterTarget> targets = collectFilterTargets(be);
        if (targets.isEmpty()) {
            out.addProperty("reason", "该方块没有可编辑的 Create 过滤器槽位");
            return out;
        }
        JsonArray slots = new JsonArray();
        for (int i = 0; i < targets.size(); i++) {
            slots.add(serializeBlockSlot(i, targets.get(i)));
        }
        out.add("slots", slots);
        out.add("behaviours", slots.deepCopy());
        out.addProperty("supported", true);

        // Keep the existing 3D filter billboard (WorldBridgeService.addCreateFilter reads the first
        // plain FilteringBehaviour) in sync without touching WorldBridgeService.
        FilterTarget plain = null;
        for (FilterTarget target : targets) {
            if (target.side != null || isSidedFilteringBehaviour(target.behaviour)) continue;
            if (!readFilter(target.behaviour).isEmpty()) {
                plain = target;
                break;
            }
        }
        if (plain != null) {
            ItemStack filter = readFilter(plain.behaviour);
            JsonObject marker = new JsonObject();
            marker.addProperty("itemId", itemId(filter));
            marker.addProperty("count", readAmount(plain.behaviour));
            out.add("marker", marker);
        } else {
            out.add("marker", JsonNull.INSTANCE);
        }
        return out;
    }

    private static Direction parseHitFace(JsonObject params) {
        if (params != null && params.has("face") && !params.get("face").isJsonNull()) {
            try {
                Direction parsed = Direction.byName(params.get("face").getAsString());
                if (parsed != null) return parsed;
            } catch (Throwable ignored) {
            }
        }
        // world.use defaults to UP when the client does not send a face.
        return Direction.UP;
    }

    private static boolean menuHasVisibleContent(JsonObject menu) {
        if (menu == null) return false;
        try {
            if (menu.has("slots") && menu.get("slots").isJsonArray() && menu.getAsJsonArray("slots").size() > 0) return true;
            if (menu.has("fluids") && menu.get("fluids").isJsonArray() && menu.getAsJsonArray("fluids").size() > 0) return true;
            if (menu.has("chemicals") && menu.get("chemicals").isJsonArray() && menu.getAsJsonArray("chemicals").size() > 0) return true;
            if (menu.has("energy") && menu.get("energy").isJsonObject()) return true;
        } catch (Throwable ignored) {
        }
        return false;
    }

    /**
     * Dual-purpose hosts (e.g. the Create Basin) have both container slots and a filter slot.
     * Return the same menu state world.use would have opened so the web client can show both.
     * Read-only: never opens, mutates or closes a menu.
     */
    private void attachContainerMenu(ServerLevel level, BlockPos pos, Direction face, JsonObject out) {
        if (containerService == null) return;
        try {
            if (!containerService.isDefinitelyGui(level, pos, face)) return;
            JsonObject menu = containerService.buildMenuState(level, pos, face);
            if (!menuHasVisibleContent(menu)) return;
            out.add("menu", menu);
        } catch (Throwable ignored) {
            // Menu probing is best-effort; the filter GUI must keep working on its own.
        }
    }

    /** RPC create.filterGet: inspect the filter slots of a filter-bearing block entity. */
    public JsonObject getBlockFilters(JsonObject params) {
        int x = requireInt(params, "x");
        int y = requireInt(params, "y");
        int z = requireInt(params, "z");
        Direction hitFace = parseHitFace(params);
        ServerLevel level = activeLevel();
        BlockPos pos = new BlockPos(x, y, z);
        if (playerService.isLoggedIn()) {
            checkEditPermission(level, pos);
        }
        JsonObject out = buildBlockState(level, pos);
        if (out.has("supported") && out.get("supported").getAsBoolean()) {
            attachContainerMenu(level, pos, hitFace, out);
            if (playerService.isLoggedIn()) {
                out.add("player", playerService.getPlayerStateJson());
            }
        }
        return out;
    }

    private int selectedHotbar() {
        int sel = playerService.getSelectedHotbar();
        return (sel < 0 || sel > 8) ? 0 : sel;
    }

    private ItemStack heldStack(ServerPlayer player) {
        return player.getInventory().getItem(selectedHotbar());
    }

    private int findSourceSlot(ServerPlayer player, JsonObject params, boolean hasItemId, int playerSlot) {
        if (playerSlot >= 0) {
            if (playerSlot >= INVENTORY_SLOTS) throw new IllegalArgumentException("无效的背包槽位: " + playerSlot);
            ItemStack st = playerService.getInventoryItem(player, playerSlot);
            if (st.isEmpty()) throw new IllegalArgumentException("所选背包槽位为空");
            if (hasItemId) {
                String want = params.get("itemId").getAsString();
                if (!itemId(st).equals(want)) throw new IllegalArgumentException("所选背包槽位物品已变化，请刷新后重试");
            }
            return playerSlot;
        }
        if (!hasItemId) throw new IllegalArgumentException("缺少要放入的物品");
        String want = params.get("itemId").getAsString();
        int sel = selectedHotbar();
        ItemStack selected = playerService.getInventoryItem(player, sel);
        if (!selected.isEmpty() && itemId(selected).equals(want)) return sel;
        for (int i = 0; i < INVENTORY_SLOTS; i++) {
            if (i == sel) continue;
            ItemStack st = playerService.getInventoryItem(player, i);
            if (!st.isEmpty() && itemId(st).equals(want)) return i;
        }
        throw new IllegalArgumentException("物品栏中没有该物品: " + want);
    }

    private void markBlockEntityChanged(BlockEntity be) {
        try {
            be.setChanged();
        } catch (Throwable ignored) {
        }
        try {
            be.getClass().getMethod("sendData").invoke(be);
        } catch (Throwable ignored) {
        }
    }

    private void writeAmount(Object behaviour, BlockEntity be, int amount, boolean upTo, ItemStack currentFilter) {
        int maxAmount = readMaxAmount(behaviour, currentFilter);
        int count;
        boolean upToValue;
        if (currentFilter.isEmpty() || amount <= 0) {
            count = 0;
            upToValue = true;
        } else {
            count = Math.max(1, Math.min(maxAmount, amount));
            upToValue = upTo;
        }
        try {
            Field countField = behaviour.getClass().getField("count");
            countField.setInt(behaviour, count);
            Field upToField = behaviour.getClass().getField("upTo");
            upToField.setBoolean(behaviour, upToValue);
            markBlockEntityChanged(be);
        } catch (Throwable t) {
            throw new IllegalStateException("设置过滤数量失败: " + messageOf(t), t);
        }
    }

    /** RPC create.filterSet: set / clear / change amount of one filter slot on a block entity. */
    public JsonObject setBlockFilter(JsonObject params) {
        if (!playerService.isLoggedIn()) throw new SecurityException("请先登录后再编辑过滤器");
        if (!isAvailable()) throw new IllegalStateException("Create 模组未安装");
        int x = requireInt(params, "x");
        int y = requireInt(params, "y");
        int z = requireInt(params, "z");
        ServerLevel level = activeLevel();
        BlockPos pos = new BlockPos(x, y, z);
        checkEditPermission(level, pos);
        ServerPlayer player = playerService.resolvePlayer(level);
        BlockEntity be = level.getBlockEntity(pos);
        List<FilterTarget> targets = collectFilterTargets(be);
        int slot = params.has("slot") && !params.get("slot").isJsonNull() ? params.get("slot").getAsInt() : 0;
        if (slot < 0 || slot >= targets.size()) {
            throw new IllegalArgumentException("过滤器槽位不存在，或该方块没有可编辑的 Create 过滤器");
        }
        Object behaviour = targets.get(slot).behaviour;
        ItemStack oldFilter = readFilter(behaviour).copy();

        boolean hasItemId = params.has("itemId") && !params.get("itemId").isJsonNull()
            && !params.get("itemId").getAsString().isEmpty();
        int playerSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull()
            ? params.get("playerSlot").getAsInt() : -1;
        boolean clear = params.has("clear") && !params.get("clear").isJsonNull() && params.get("clear").getAsBoolean();
        if (params.has("itemId") && (params.get("itemId").isJsonNull() || params.get("itemId").getAsString().isEmpty())) {
            clear = true;
        }
        boolean changingFilter = hasItemId || playerSlot >= 0 || clear;
        Inventory inv = player.getInventory();
        boolean creative = playerService.isCreative() || player.isCreative();

        if (changingFilter) {
            ItemStack newFilter = ItemStack.EMPTY;
            int sourceSlot = -1;
            if (!clear) {
                sourceSlot = findSourceSlot(player, params, hasItemId, playerSlot);
                newFilter = playerService.getInventoryItem(player, sourceSlot).copyWithCount(1);
            }
            boolean placingFilterItem = !newFilter.isEmpty() && isCreateFilterItem(newFilter);
            boolean ok;
            try {
                Method setFilter = behaviour.getClass().getMethod("setFilter", ItemStack.class);
                ok = Boolean.TRUE.equals(setFilter.invoke(behaviour, newFilter));
            } catch (InvocationTargetException e) {
                Throwable cause = e.getCause() != null ? e.getCause() : e;
                throw new IllegalStateException("设置过滤器失败: " + messageOf(cause), cause);
            } catch (Throwable t) {
                throw new IllegalStateException("设置过滤器失败: " + messageOf(t), t);
            }
            if (!ok) {
                throw new IllegalArgumentException(placingFilterItem ? "该过滤槽不接受此过滤物品" : "该过滤槽不接受此物品");
            }
            if (placingFilterItem && !creative) {
                ItemStack source = playerService.getInventoryItem(player, sourceSlot);
                source.shrink(1);
                if (source.isEmpty()) playerService.setInventoryItem(player, sourceSlot, ItemStack.EMPTY);
                inv.setChanged();
            }
            // Create returns an installed FilterItem to the player when it is replaced or removed.
            if (!oldFilter.isEmpty() && isCreateFilterItem(oldFilter)) {
                ItemStack returned = oldFilter.copy();
                playerService.insertNoDrop(inv, returned, true);
                if (!returned.isEmpty()) player.drop(returned, false);
                inv.setChanged();
            }
            if (clear) {
                try {
                    Field countField = behaviour.getClass().getField("count");
                    countField.setInt(behaviour, 0);
                    Field upToField = behaviour.getClass().getField("upTo");
                    upToField.setBoolean(behaviour, true);
                    markBlockEntityChanged(be);
                } catch (Throwable ignored) {
                }
            }
        }

        boolean amountProvided = params.has("amount") && !params.get("amount").isJsonNull();
        if (amountProvided && !(changingFilter && clear)) {
            int amount = params.get("amount").getAsInt();
            boolean upTo = !params.has("upTo") || params.get("upTo").isJsonNull() || params.get("upTo").getAsBoolean();
            writeAmount(behaviour, be, amount, upTo, readFilter(behaviour));
        }

        playerService.normalizeHotbarUnique(inv);
        playerService.saveCurrentAccountInventory();

        JsonObject out = buildBlockState(level, pos);
        out.addProperty("ok", true);
        out.addProperty("slot", slot);
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    // ---------------------------------------------------------------------
    // Held List Filter item (create:filter)
    // ---------------------------------------------------------------------

    @SuppressWarnings("unchecked")
    private static <T> DataComponentType<T> componentType(String fieldName) throws Exception {
        Class<?> cls = Class.forName(ALL_DATA_COMPONENTS);
        Field field = cls.getField(fieldName);
        Object value = field.get(null);
        if (value instanceof DataComponentType<?> type) return (DataComponentType<T>) type;
        throw new IllegalStateException("未找到 Create 数据组件: " + fieldName);
    }

    private static boolean readBooleanComponent(ItemStack stack, String fieldName) {
        try {
            DataComponentType<Boolean> type = componentType(fieldName);
            return Boolean.TRUE.equals(stack.getOrDefault(type, Boolean.FALSE));
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static ItemStackHandler readListFilterHandler(ItemStack held) {
        try {
            Method method = held.getItem().getClass().getMethod("getFilterItemHandler", ItemStack.class);
            Object result = method.invoke(held.getItem(), held);
            if (result instanceof ItemStackHandler handler) return handler;
        } catch (InvocationTargetException e) {
            Throwable cause = e.getCause() != null ? e.getCause() : e;
            throw new IllegalStateException("无法读取列表过滤器内容: " + messageOf(cause), cause);
        } catch (Throwable t) {
            throw new IllegalStateException("无法读取列表过滤器内容: " + messageOf(t), t);
        }
        throw new IllegalStateException("无法读取列表过滤器内容");
    }

    private JsonObject buildHeldFilterState(ItemStack held) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("supported", false);
        if (!isAvailable()) {
            out.addProperty("reason", "Create 模组未安装");
            return out;
        }
        if (held.isEmpty()) {
            out.addProperty("reason", "主手未持有物品");
            return out;
        }
        String id = itemId(held);
        out.addProperty("itemId", id);
        try {
            out.addProperty("title", held.getHoverName().getString());
        } catch (Throwable ignored) {
            out.addProperty("title", id);
        }
        boolean list = isListFilterItem(held);
        boolean filterItem = list || isCreateFilterItem(held);
        out.addProperty("kind", list ? "list" : (filterItem ? "other" : "none"));
        if (!list) {
            out.addProperty("reason", filterItem
                ? "暂不支持编辑该类型的过滤器（当前仅支持列表过滤器 create:filter）"
                : "主手物品不是 Create 过滤器");
            return out;
        }
        ItemStackHandler handler = readListFilterHandler(held);
        JsonArray slots = new JsonArray();
        for (int i = 0; i < handler.getSlots(); i++) {
            ItemStack st = handler.getStackInSlot(i);
            JsonObject so = new JsonObject();
            so.addProperty("index", i);
            if (st.isEmpty()) {
                so.add("itemId", JsonNull.INSTANCE);
                so.addProperty("count", 0);
            } else {
                so.addProperty("itemId", itemId(st));
                so.addProperty("count", st.getCount());
                try {
                    so.addProperty("name", st.getHoverName().getString());
                } catch (Throwable ignored) {
                }
                so.addProperty("isFilterItem", isCreateFilterItem(st));
            }
            so.addProperty("countVisible", false);
            so.addProperty("amount", 0);
            so.addProperty("upTo", true);
            slots.add(so);
        }
        out.add("slots", slots);
        out.addProperty("blacklist", readBooleanComponent(held, COMPONENT_FILTER_BLACKLIST));
        out.addProperty("respectNbt", readBooleanComponent(held, COMPONENT_FILTER_RESPECT_NBT));
        out.addProperty("supported", true);
        return out;
    }

    /** RPC create.filterItemGet: inspect the List Filter held in the player's main hand. */
    public JsonObject getHeldFilter(JsonObject params) {
        JsonObject out;
        if (!isAvailable()) {
            out = new JsonObject();
            out.addProperty("ok", true);
            out.addProperty("supported", false);
            out.addProperty("reason", "Create 模组未安装");
            return out;
        }
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        ItemStack held = heldStack(player);
        out = buildHeldFilterState(held);
        if (out.has("supported") && out.get("supported").getAsBoolean() && playerService.isLoggedIn()) {
            out.add("player", playerService.getPlayerStateJson());
        }
        return out;
    }

    /** RPC create.filterItemSet: edit ghost slots and blacklist / NBT options of a held List Filter. */
    public JsonObject setHeldFilter(JsonObject params) {
        if (!playerService.isLoggedIn()) throw new SecurityException("请先登录后再编辑过滤器");
        if (!isAvailable()) throw new IllegalStateException("Create 模组未安装");
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        ItemStack held = heldStack(player);
        if (!isListFilterItem(held)) {
            throw new IllegalArgumentException("主手未持有列表过滤器 (create:filter)");
        }
        ItemStackHandler handler = readListFilterHandler(held);
        int slot = params.has("slot") && !params.get("slot").isJsonNull() ? params.get("slot").getAsInt() : -1;
        boolean hasBlacklist = params.has("blacklist") && !params.get("blacklist").isJsonNull();
        boolean hasRespectNbt = params.has("respectNbt") && !params.get("respectNbt").isJsonNull();
        if (slot < 0 && !hasBlacklist && !hasRespectNbt) {
            throw new IllegalArgumentException("缺少要修改的过滤器槽位或选项");
        }

        boolean contentsChanged = false;
        if (slot >= 0) {
            if (slot >= handler.getSlots()) throw new IllegalArgumentException("过滤器槽位不存在: " + slot);
            boolean hasItemId = params.has("itemId") && !params.get("itemId").isJsonNull()
                && !params.get("itemId").getAsString().isEmpty();
            int playerSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull()
                ? params.get("playerSlot").getAsInt() : -1;
            boolean clear = params.has("clear") && !params.get("clear").isJsonNull() && params.get("clear").getAsBoolean();
            if (params.has("itemId") && (params.get("itemId").isJsonNull() || params.get("itemId").getAsString().isEmpty())) {
                clear = true;
            }
            ItemStack newStack = ItemStack.EMPTY;
            if (!clear) {
                int sourceSlot = findSourceSlot(player, params, hasItemId, playerSlot);
                newStack = playerService.getInventoryItem(player, sourceSlot).copyWithCount(1);
            }
            handler.setStackInSlot(slot, newStack);
            contentsChanged = true;
        }

        try {
            if (contentsChanged) {
                List<ItemStack> list = new ArrayList<>();
                boolean any = false;
                for (int i = 0; i < handler.getSlots(); i++) {
                    ItemStack st = handler.getStackInSlot(i);
                    if (!st.isEmpty()) any = true;
                    list.add(st.copy());
                }
                DataComponentType<ItemContainerContents> itemsType = componentType(COMPONENT_FILTER_ITEMS);
                if (any) {
                    held.set(itemsType, ItemContainerContents.fromItems(list));
                } else {
                    held.remove(itemsType);
                }
            }
            if (hasBlacklist) {
                DataComponentType<Boolean> type = componentType(COMPONENT_FILTER_BLACKLIST);
                held.set(type, params.get("blacklist").getAsBoolean());
            }
            if (hasRespectNbt) {
                DataComponentType<Boolean> type = componentType(COMPONENT_FILTER_RESPECT_NBT);
                held.set(type, params.get("respectNbt").getAsBoolean());
            }
        } catch (Throwable t) {
            throw new IllegalStateException("写入列表过滤器失败: " + messageOf(t), t);
        }

        try {
            player.getInventory().setChanged();
        } catch (Throwable ignored) {
        }
        playerService.saveCurrentAccountInventory();

        JsonObject out = buildHeldFilterState(held);
        out.addProperty("ok", true);
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }
}
