package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.PlayerContextService;
import dev.webmodpacks.bridge.service.WebSessionContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.NonNullList;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.crafting.CraftingInput;
import net.minecraft.world.item.crafting.CraftingRecipe;
import net.minecraft.world.item.crafting.Ingredient;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.RecipeType;
import net.minecraft.world.item.crafting.SingleRecipeInput;
import net.minecraft.world.item.crafting.SmithingRecipe;
import net.minecraft.world.item.crafting.SmithingRecipeInput;
import net.minecraft.world.item.crafting.StonecutterRecipe;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.neoforged.fml.ModList;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Soft-dependency reflection bridge for Applied Energistics 2 (MC 1.21.1 / NeoForge).
 * Supports ME storage, crafting grid, crafting/stonecutting/smithing/processing pattern encoding,
 * auto-insertion into Molecular Assembler providers, and the Pattern Access Terminal.
 */
public class Ae2BridgeAdapter {
    private static final String BLANK_PATTERN_ID = "ae2:blank_pattern";
    private static final int MAX_PLAN_CACHE = 16;
    private static final int PRIORITY_MIN = -9999;
    private static final int PRIORITY_MAX = 9999;

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private long virtualInvCacheAt = 0L;
    private String virtualInvCacheKey = "";
    private JsonArray virtualInvCache = new JsonArray();
    private FtbChunksBridgeAdapter chunksAdapter;
    private final Map<String, Object> planCache = new LinkedHashMap<>(MAX_PLAN_CACHE, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Object> eldest) {
            return size() > MAX_PLAN_CACHE;
        }
    };

    private static String classifyKeyKind(Object aeKeyOrType) {
        if (aeKeyOrType == null) return "item";
        String idStr = "";
        try {
            Object typeObj = aeKeyOrType.getClass().getSimpleName().contains("AEKeyType")
                ? aeKeyOrType
                : aeKeyOrType.getClass().getMethod("getType").invoke(aeKeyOrType);
            if (typeObj != null) {
                Object tid = typeObj.getClass().getMethod("getId").invoke(typeObj);
                if (tid != null) idStr = tid.toString().toLowerCase();
            }
        } catch (Throwable ignored) {}
        if (idStr.contains("fluid")) return "fluid";
        if (idStr.contains("flux") || idStr.contains("energy") || idStr.endsWith(":fe") || idStr.endsWith(":gteu")) {
            return "energy";
        }
        if (idStr.contains("source") || idStr.contains("arseng")) return "source";
        if (idStr.contains("chemical") || idStr.contains("gas") || idStr.contains("infuse") || idStr.contains("pigment") || idStr.contains("slurry") || idStr.contains("radioactive")) {
            return "chemical";
        }
        if (idStr.contains("item") || aeKeyOrType.getClass().getSimpleName().equals("AEItemKey")) {
            return "item";
        }
        return idStr.isEmpty() ? "item" : "other";
    }

    private static String extractKeyId(Object aeKey) {
        if (aeKey == null) return "minecraft:air";
        if (aeKey.getClass().getSimpleName().equals("AEItemKey")) {
            try {
                Item item = (Item) aeKey.getClass().getMethod("getItem").invoke(aeKey);
                return BuiltInRegistries.ITEM.getKey(item).toString();
            } catch (Throwable ignored) {}
        }
        try {
            Object id = aeKey.getClass().getMethod("getId").invoke(aeKey);
            if (id != null) return id.toString();
        } catch (Throwable ignored) {}
        return "minecraft:air";
    }

    private static JsonObject buildBucketJson(long usedBytes, long totalBytes, long usedTypes, long totalTypes) {
        JsonObject b = new JsonObject();
        b.addProperty("usedBytes", usedBytes);
        b.addProperty("totalBytes", totalBytes);
        b.addProperty("usedTypes", usedTypes);
        b.addProperty("totalTypes", totalTypes);
        return b;
    }

    private Object createSimulationRequester(Object actionSource) throws Exception {
        Class<?> reqCls = Class.forName("appeng.api.networking.crafting.ICraftingSimulationRequester");
        return java.lang.reflect.Proxy.newProxyInstance(
            reqCls.getClassLoader(),
            new Class<?>[] { reqCls },
            (proxy, method, args) -> {
                if ("getActionSource".equals(method.getName())) return actionSource;
                if ("toString".equals(method.getName())) return "WebModpacksSimRequester";
                if ("hashCode".equals(method.getName())) return System.identityHashCode(proxy);
                if ("equals".equals(method.getName())) return proxy == (args != null && args.length > 0 ? args[0] : null);
                return null;
            }
        );
    }

    private Object resolveAeKeyFromId(String idStr, String kindHint) {
        if (idStr == null || idStr.isBlank()) return null;
        ResourceLocation rl = ResourceLocation.tryParse(idStr);
        if (rl == null) return null;
        if (!"fluid".equals(kindHint) && !"chemical".equals(kindHint)) {
            Item item = BuiltInRegistries.ITEM.get(rl);
            if (item != Items.AIR) {
                try {
                    Class<?> aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
                    return aeItemKeyCls.getMethod("of", ItemStack.class).invoke(null, new ItemStack(item));
                } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    private Object findMatchingAeKeyInGrid(Object grid, String idStr) {
        if (grid == null || idStr == null) return null;
        try {
            Object craftingSvc = grid.getClass().getMethod("getCraftingService").invoke(grid);
            Object craftables = craftingSvc.getClass().getMethod("getCraftables", Class.forName("appeng.api.storage.AEKeyFilter"))
                .invoke(craftingSvc, createTrueKeyFilter());
            if (craftables instanceof Iterable<?> it) {
                for (Object k : it) {
                    if (idStr.equals(extractKeyId(k))) return k;
                }
            }
        } catch (Throwable ignored) {}
        return resolveAeKeyFromId(idStr, null);
    }

    private Object createTrueKeyFilter() throws Exception {
        Class<?> filterCls = Class.forName("appeng.api.storage.AEKeyFilter");
        return java.lang.reflect.Proxy.newProxyInstance(
            filterCls.getClassLoader(),
            new Class<?>[] { filterCls },
            (proxy, method, args) -> {
                if ("matches".equals(method.getName())) return Boolean.TRUE;
                return false;
            }
        );
    }

    public Ae2BridgeAdapter(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    public void setChunksAdapter(FtbChunksBridgeAdapter chunksAdapter) {
        this.chunksAdapter = chunksAdapter;
    }

    public boolean isAvailable() {
        return ModList.get().isLoaded("ae2");
    }

    private ServerLevel activeLevel() {
        return playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
    }

    private Object resolveGridAt(ServerLevel level, BlockPos target) {
        BlockEntity be = level.getBlockEntity(target);
        if (be == null) return null;
        try {
            Method getGridNode = be.getClass().getMethod("getGridNode", Direction.class);
            Object node = getGridNode.invoke(be, new Object[] { null });
            if (node == null) {
                for (Direction dir : Direction.values()) {
                    node = getGridNode.invoke(be, dir);
                    if (node != null) break;
                }
            }
            if (node == null) return null;
            return node.getClass().getMethod("getGrid").invoke(node);
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] Unable to resolve IGrid at {}: {}", target, e.getMessage());
            return null;
        }
    }

    private Object resolveGrid() {
        WebSessionContext ctx = playerService.getSessionManager().current();
        ctx.ae2AccessError = null;
        if (!isAvailable()) {
            ctx.ae2AccessError = "AE2 未加载";
            return null;
        }
        ServerLevel level = activeLevel();
        String dim = level.dimension().location().toString();

        // A direct terminal is only valid when this session actually right-clicked it via world.use.
        if (ctx.ae2DirectTerminal && ctx.hasAe2Pos && dim.equals(ctx.ae2Dimension)) {
            BlockPos anchor = new BlockPos(ctx.ae2X, ctx.ae2Y, ctx.ae2Z);
            Object grid = resolveGridAt(level, anchor);
            if (grid != null) {
                if (authorizeDirectTerminal(ctx, level, anchor)) return grid;
                return null;
            }
            ctx.ae2DirectTerminal = false;
            ctx.hasAe2Pos = false;
        }

        // A server-selected network anchor (wireless access point / controller / terminal / chest).
        if (ctx.hasAe2Pos && dim.equals(ctx.ae2Dimension)) {
            BlockPos anchor = new BlockPos(ctx.ae2X, ctx.ae2Y, ctx.ae2Z);
            Object grid = resolveGridAt(level, anchor);
            if (grid != null) {
                if (authorizeRemoteWap(ctx, level, grid, anchor)) return grid;
                return null;
            }
            ctx.hasAe2Pos = false;
        }

        if (config.hasAe2Pos) {
            BlockPos anchor = new BlockPos(config.ae2X, config.ae2Y, config.ae2Z);
            Object grid = resolveGridAt(level, anchor);
            if (grid != null) {
                if (authorizeRemoteWap(ctx, level, grid, anchor)) return grid;
                return null;
            }
        }

        // Remote access is identified by an active wireless access point near the Web view.
        // Never pick an arbitrary AE2 block: that is what mixed different teams' ME networks together.
        // No implicit proximity search: the player must explicitly right-click a WAP to bind a
        // remote network (or right-click a terminal for direct access). This prevents nearby
        // networks from being mixed together on a multiplayer server.
        ctx.ae2AccessError = "请先右键本队 AE2 无线访问点绑定 ME 网络，或直接右键打开本队 ME 终端";
        return null;
    }

    private Object requireGrid() {
        WebSessionContext ctx = playerService.getSessionManager().current();
        Object grid = resolveGrid();
        if (grid == null) {
            throw new IllegalStateException(ctx.ae2AccessError != null && !ctx.ae2AccessError.isBlank()
                ? ctx.ae2AccessError : "未绑定 AE2 ME 网络");
        }
        return grid;
    }

    private boolean authorizeDirectTerminal(WebSessionContext ctx, ServerLevel level, BlockPos terminalPos) {
        if (chunksAdapter != null && playerService.isLoggedIn()) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, terminalPos, false);
            if (deny != null) {
                ctx.ae2AccessError = "无权使用该 ME 终端所在区域：" + deny;
                return false;
            }
        }
        return true;
    }

    private boolean authorizeRemoteWap(WebSessionContext ctx, ServerLevel level, Object grid, BlockPos anchor) {
        List<Object> waps = activeWirelessAccessPoints(grid);
        if (waps.isEmpty()) {
            ctx.ae2AccessError = "远程使用 ME 终端需要网络中至少有 1 个通电的无线访问点 (ae2:wireless_access_point)，或请直接右键世界中的 ME 终端方块";
            return false;
        }
        BlockPos wapPos = null;
        if (isWirelessAccessPoint(level, anchor)) {
            wapPos = anchor;
        } else {
            double best = Double.MAX_VALUE;
            for (Object wap : waps) {
                BlockPos p = blockPosOf(wap);
                if (p == null) continue;
                double d = p.distSqr(anchor);
                if (d < best) { best = d; wapPos = p; }
            }
        }
        if (wapPos == null) wapPos = anchor;
        if (!playerService.isLoggedIn()) {
            ctx.ae2AccessError = "请先登录服务器账号后再使用远程 ME 终端";
            return false;
        }
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, wapPos, false);
            if (deny != null) {
                ctx.ae2AccessError = "该无线访问点所在区域无权访问：" + deny;
                return false;
            }
        }
        return true;
    }

    private boolean isWirelessAccessPoint(ServerLevel level, BlockPos pos) {
        if (level == null || pos == null) return false;
        ResourceLocation key = BuiltInRegistries.BLOCK.getKey(level.getBlockState(pos).getBlock());
        return "ae2".equals(key.getNamespace()) && "wireless_access_point".equals(key.getPath());
    }

    private BlockPos blockPosOf(Object blockEntity) {
        if (blockEntity == null) return null;
        try {
            Object p = blockEntity.getClass().getMethod("getBlockPos").invoke(blockEntity);
            return p instanceof BlockPos bp ? bp : null;
        } catch (Throwable ignored) { return null; }
    }

    private boolean isActiveWap(Object wap) {
        if (wap == null) return false;
        try {
            return Boolean.TRUE.equals(wap.getClass().getMethod("isActive").invoke(wap));
        } catch (Throwable ignored) { return false; }
    }

    private List<Object> activeWirelessAccessPoints(Object grid) {
        List<Object> out = new ArrayList<>();
        if (grid == null) return out;
        try {
            Class<?> wapCls = Class.forName("appeng.blockentity.networking.WirelessAccessPointBlockEntity");
            try {
                Object active = grid.getClass().getMethod("getActiveMachines", Class.class).invoke(grid, wapCls);
                if (active instanceof Collection<?> col) {
                    for (Object o : col) if (o != null) out.add(o);
                }
            } catch (Throwable ignored) {}
            if (!out.isEmpty()) return out;
            try {
                Object all = grid.getClass().getMethod("getMachines", Class.class).invoke(grid, wapCls);
                if (all instanceof Collection<?> col) {
                    for (Object wap : col) if (isActiveWap(wap)) out.add(wap);
                }
            } catch (Throwable ignored) {}
        } catch (Throwable ignored) {}
        return out;
    }

    private int countActiveWirelessAccessPoints(Object grid) {
        return activeWirelessAccessPoints(grid).size();
    }

    private static final Class<?> FAST_ENTRY_IFACE;
    private static final Method FAST_ENTRY_KEY;
    private static final Method FAST_ENTRY_LONG;
    static {
        Class<?> iface = null;
        Method keyM = null, longM = null;
        try {
            iface = Class.forName("it.unimi.dsi.fastutil.objects.Object2LongMap$Entry");
            keyM = iface.getMethod("getKey");
            longM = iface.getMethod("getLongValue");
        } catch (Throwable ignored) {}
        FAST_ENTRY_IFACE = iface;
        FAST_ENTRY_KEY = keyM;
        FAST_ENTRY_LONG = longM;
    }

    private static Object fastEntryKey(Object entry) throws Exception {
        return FAST_ENTRY_KEY.invoke(entry);
    }

    private static long fastEntryLong(Object entry) throws Exception {
        return ((Number) FAST_ENTRY_LONG.invoke(entry)).longValue();
    }

    private static Object readFieldRecursive(Object target, String fieldName) {
        if (target == null) return null;
        for (Class<?> c = target.getClass(); c != null && c != Object.class; c = c.getSuperclass()) {
            try {
                java.lang.reflect.Field f = c.getDeclaredField(fieldName);
                f.setAccessible(true);
                return f.get(target);
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                return null;
            }
        }
        return null;
    }

    private static boolean looksLikeCraftingLogic(Object obj) {
        if (obj == null) return false;
        Class<?> cls = obj.getClass();
        for (Method m : cls.getMethods()) {
            String n = m.getName();
            if ("getAllItems".equals(n) || "getPendingOutputs".equals(n) || "getWaitingFor".equals(n)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Resolves the underlying CraftingCpuLogic (or addon equivalent such as AdvancedAE
     * AdvCraftingCPULogic / QuantumComputer / CrazyAE2Addons wrappers) from any ICraftingCPU.
     */
    private static Object resolveCraftingLogic(Object cpu, int depth) {
        if (cpu == null || depth > 2) return null;
        if (looksLikeCraftingLogic(cpu)) return cpu;

        // 1. Common getters
        for (String getter : new String[]{"getCraftingLogic", "getLogic", "getCpuLogic"}) {
            try {
                Object res = cpu.getClass().getMethod(getter).invoke(cpu);
                if (looksLikeCraftingLogic(res)) return res;
            } catch (Throwable ignored) {}
        }

        // 2. Common field names across class hierarchy (public or private)
        for (String fname : new String[]{"craftingLogic", "logic", "cpuLogic"}) {
            Object val = readFieldRecursive(cpu, fname);
            if (looksLikeCraftingLogic(val)) return val;
        }

        // 3. Generic field scan: find any field whose value exposes getAllItems/getWaitingFor/getPendingOutputs,
        //    or recurse 1 level into wrapped ICraftingCPU delegates.
        Class<?> cpuIface = null;
        try {
            cpuIface = Class.forName("appeng.api.networking.crafting.ICraftingCPU");
        } catch (Throwable ignored) {}

        for (Class<?> c = cpu.getClass(); c != null && c != Object.class; c = c.getSuperclass()) {
            for (java.lang.reflect.Field f : c.getDeclaredFields()) {
                if (java.lang.reflect.Modifier.isStatic(f.getModifiers())) continue;
                try {
                    f.setAccessible(true);
                    Object val = f.get(cpu);
                    if (val == null || val == cpu) continue;
                    if (looksLikeCraftingLogic(val)) return val;
                    if (cpuIface != null && cpuIface.isInstance(val)) {
                        Object nested = resolveCraftingLogic(val, depth + 1);
                        if (nested != null) return nested;
                    }
                } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    private static Method findMethod1(Class<?> cls, String name, Class<?> paramType) {
        try {
            return cls.getMethod(name, paramType);
        } catch (Throwable ignored) {
            for (Method m : cls.getMethods()) {
                if (m.getName().equals(name) && m.getParameterCount() == 1
                        && m.getParameterTypes()[0].isAssignableFrom(paramType)) {
                    return m;
                }
            }
            return null;
        }
    }

    private static void collectKeysFromCounter(Object kc, Set<Object> outKeys) {
        if (!(kc instanceof Iterable<?> it)) return;
        for (Object ke : it) {
            if (ke == null) continue;
            Object ak = null;
            try {
                ak = fastEntryKey(ke);
            } catch (Throwable ignored) {
                if (ke instanceof Map.Entry<?, ?> me) ak = me.getKey();
            }
            if (ak != null) outKeys.add(ak);
        }
    }

    private JsonArray collectCpuJobEntries(Object logic) {
        JsonArray entriesArr = new JsonArray();
        try {
            Class<?> aeKeyCls = Class.forName("appeng.api.stacks.AEKey");
            Class<?> keyCounterCls = Class.forName("appeng.api.stacks.KeyCounter");
            Set<Object> allKeys = new java.util.LinkedHashSet<>();

            // Primary: logic.getAllItems(KeyCounter) — covers stored + waitingFor + pending tasks
            try {
                Method getAllItemsM = findMethod1(logic.getClass(), "getAllItems", keyCounterCls);
                if (getAllItemsM != null) {
                    Object kc = keyCounterCls.getConstructor().newInstance();
                    getAllItemsM.invoke(logic, kc);
                    collectKeysFromCounter(kc, allKeys);
                }
            } catch (Throwable ignored) {}

            // Fallback / supplement: waitingFor + inventory.list + job.tasks outputs
            if (allKeys.isEmpty()) {
                try {
                    Set<Object> waitingSet = new java.util.HashSet<>();
                    Method getAllWaitingM = findMethod1(logic.getClass(), "getAllWaitingFor", Set.class);
                    if (getAllWaitingM != null) {
                        getAllWaitingM.invoke(logic, waitingSet);
                        allKeys.addAll(waitingSet);
                    }
                } catch (Throwable ignored) {}
                try {
                    Object inv = logic.getClass().getMethod("getInventory").invoke(logic);
                    Object list = readFieldRecursive(inv, "list");
                    collectKeysFromCounter(list, allKeys);
                } catch (Throwable ignored) {}
                try {
                    Object execJob = readFieldRecursive(logic, "job");
                    Object waitingInv = readFieldRecursive(execJob, "waitingFor");
                    collectKeysFromCounter(readFieldRecursive(waitingInv, "list"), allKeys);
                    Object tasksObj = readFieldRecursive(execJob, "tasks");
                    if (tasksObj instanceof Map<?, ?> taskMap) {
                        for (Object pat : taskMap.keySet()) {
                            if (pat == null) continue;
                            try {
                                Object outs = pat.getClass().getMethod("getOutputs").invoke(pat);
                                if (outs instanceof Iterable<?> oit) {
                                    for (Object gs : oit) {
                                        if (gs == null) continue;
                                        Object what = gs.getClass().getMethod("what").invoke(gs);
                                        if (what != null) allKeys.add(what);
                                    }
                                }
                            } catch (Throwable ignored) {}
                        }
                    }
                } catch (Throwable ignored) {}
            }

            if (allKeys.isEmpty()) return entriesArr;

            Method getStoredM = findMethod1(logic.getClass(), "getStored", aeKeyCls);
            Method getWaitingM = findMethod1(logic.getClass(), "getWaitingFor", aeKeyCls);
            Method getPendingM = findMethod1(logic.getClass(), "getPendingOutputs", aeKeyCls);

            record CpuEntryRow(String itemId, String kind, long active, long stored, long pending) {}
            List<CpuEntryRow> rows = new ArrayList<>(allKeys.size());
            for (Object ak : allKeys) {
                long active = 0L, stored = 0L, pending = 0L;
                try { if (getWaitingM != null) active = ((Number) getWaitingM.invoke(logic, ak)).longValue(); } catch (Throwable ignored) {}
                try { if (getStoredM != null) stored = ((Number) getStoredM.invoke(logic, ak)).longValue(); } catch (Throwable ignored) {}
                try { if (getPendingM != null) pending = ((Number) getPendingM.invoke(logic, ak)).longValue(); } catch (Throwable ignored) {}
                if (active <= 0 && stored <= 0 && pending <= 0) continue;
                rows.add(new CpuEntryRow(extractKeyId(ak), classifyKeyKind(ak), active, stored, pending));
            }

            // Match vanilla AE2 CraftingStatusScreen ordering:
            // 1. Active (正在合成) first, 2. Pending (计划合成) second, 3. Stored (可用数量) third
            rows.sort((a, b) -> {
                int pa = a.active() > 0 ? 0 : (a.pending() > 0 ? 1 : 2);
                int pb = b.active() > 0 ? 0 : (b.pending() > 0 ? 1 : 2);
                if (pa != pb) return Integer.compare(pa, pb);
                int c = Long.compare(b.active(), a.active());
                if (c != 0) return c;
                c = Long.compare(b.pending(), a.pending());
                if (c != 0) return c;
                c = Long.compare(b.stored(), a.stored());
                if (c != 0) return c;
                return a.itemId().compareTo(b.itemId());
            });

            int limit = Math.min(rows.size(), 300);
            for (int i = 0; i < limit; i++) {
                CpuEntryRow r = rows.get(i);
                JsonObject eo = new JsonObject();
                eo.addProperty("itemId", r.itemId());
                eo.addProperty("kind", r.kind());
                eo.addProperty("active", r.active());
                eo.addProperty("stored", r.stored());
                eo.addProperty("pending", r.pending());
                entriesArr.add(eo);
            }
        } catch (Throwable ignored) {}
        return entriesArr;
    }

    private static Object collectAvailableStacks(Object storageSvc) {
        if (storageSvc == null) return null;
        // StorageService.getCachedInventory() is the canonical, auto-refreshing aggregate. The
        // NetworkStorage no-arg getAvailableStacks() default returns an empty counter, so never use it.
        try {
            Object cached = storageSvc.getClass().getMethod("getCachedInventory").invoke(storageSvc);
            if (cached instanceof Iterable<?> it && it.iterator().hasNext()) return cached;
        } catch (Throwable ignored) {}
        try {
            Object inv = storageSvc.getClass().getMethod("getInventory").invoke(storageSvc);
            Class<?> keyCounterCls = Class.forName("appeng.api.stacks.KeyCounter");
            Object kc = keyCounterCls.getConstructor().newInstance();
            Class.forName("appeng.api.storage.MEStorage").getMethod("getAvailableStacks", keyCounterCls).invoke(inv, kc);
            return kc;
        } catch (Throwable t) {
            try { return storageSvc.getClass().getMethod("getCachedInventory").invoke(storageSvc); } catch (Throwable ignored) { return null; }
        }
    }

    private static void invalidateStorageCache(Object grid) {
        if (grid == null) return;
        try {
            Object svc = grid.getClass().getMethod("getStorageService").invoke(grid);
            svc.getClass().getMethod("invalidateCache").invoke(svc);
        } catch (Throwable ignored) {}
    }

    private boolean isGridPowered(Object grid) {
        if (grid == null) return false;
        try {
            Object energySvc = grid.getClass().getMethod("getEnergyService").invoke(grid);
            return Boolean.TRUE.equals(energySvc.getClass().getMethod("isNetworkPowered").invoke(energySvc));
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** True only when the player has an explicitly bound ME network and it is receiving power. */
    public boolean isNetworkPoweredForUse() {
        try {
            WebSessionContext ctx = playerService.getSessionManager().current();
            if (ctx == null || !ctx.loggedIn) return false;
            if (!ctx.hasAe2Pos && !config.hasAe2Pos) return false;
            return isGridPowered(resolveGrid());
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** Pickup priority: insert a newly collected stack into ME first. Returns the inserted count. */
    public int insertPickedUpStack(ServerPlayer player, ItemStack stack) {
        if (player == null || stack == null || stack.isEmpty()) return 0;
        try {
            WebSessionContext ctx = playerService.getSessionManager().current();
            if (ctx == null || !ctx.loggedIn) return 0;
            Object grid = resolveGrid();
            if (!isGridPowered(grid)) return 0;
            long inserted = meInsert(grid, player, stack, false);
            int n = (int) Math.max(0, Math.min(inserted, stack.getCount()));
            if (n > 0) {
                virtualInvCacheAt = 0L;
                invalidateStorageCache(grid);
            }
            return n;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] pickup insert skipped: {}", t.toString());
            return 0;
        }
    }

    /** Withdraw a real item stack from ME on demand (used when equipping a virtual AE backpack entry). */
    public ItemStack withdrawItemStack(String itemId, int amount) {
        if (itemId == null || amount <= 0) return ItemStack.EMPTY;
        try {
            WebSessionContext ctx = playerService.getSessionManager().current();
            if (ctx == null || !ctx.loggedIn) return ItemStack.EMPTY;
            Object grid = resolveGrid();
            if (!isGridPowered(grid)) return ItemStack.EMPTY;
            ResourceLocation rl = ResourceLocation.tryParse(itemId);
            Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
            if (item == Items.AIR) return ItemStack.EMPTY;
            int cap = Math.max(1, Math.min(amount, item.getDefaultMaxStackSize()));
            long extracted = meExtract(grid, playerService.resolvePlayer(activeLevel()), itemId, cap, false);
            if (extracted <= 0) return ItemStack.EMPTY;
            virtualInvCacheAt = 0L;
            invalidateStorageCache(grid);
            return new ItemStack(item, (int) Math.min(extracted, cap));
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] withdrawItemStack({}) failed: {}", itemId, t.toString());
            return ItemStack.EMPTY;
        }
    }

    /** Count an item in the current session's bound, powered ME network (0 if offline/unpowered). */
    public long countItemInBoundMe(String itemId) {
        if (itemId == null || itemId.isBlank()) return 0L;
        try {
            WebSessionContext ctx = playerService.getSessionManager().current();
            if (ctx == null || !ctx.loggedIn) return 0L;
            Object grid = resolveGrid();
            if (!isGridPowered(grid)) return 0L;
            return Math.max(0L, countInMeStorage(grid, itemId));
        } catch (Throwable ignored) {
            return 0L;
        }
    }

    /**
     * Extract up to {@code amount} of an item from the current session's bound, powered ME network
     * without a single-stack cap (used by workbench crafting when pulling ingredients directly from AE).
     */
    public int consumeFromBoundMe(String itemId, int amount) {
        if (itemId == null || itemId.isBlank() || amount <= 0) return 0;
        try {
            WebSessionContext ctx = playerService.getSessionManager().current();
            if (ctx == null || !ctx.loggedIn) return 0;
            Object grid = resolveGrid();
            if (!isGridPowered(grid)) return 0;
            long extracted = meExtract(grid, playerService.resolvePlayer(activeLevel()), itemId, amount, false);
            if (extracted <= 0) return 0;
            virtualInvCacheAt = 0L;
            invalidateStorageCache(grid);
            return (int) Math.min(amount, extracted);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] consumeFromBoundMe({}, {}) failed: {}", itemId, amount, t.toString());
            return 0;
        }
    }

    /**
     * Virtual backpack entries: item keys currently stored in the bound, powered ME network.
     * These are display-only overlays appended after the real player inventory slots; the items
     * stay in ME until the player equips/uses them, at which point they are extracted on demand.
     */
    public JsonArray getVirtualInventorySlots() {
        WebSessionContext ctx = playerService.getSessionManager().current();
        String key = ctx != null && ctx.sessionId != null ? ctx.sessionId : "";
        long now = System.currentTimeMillis();
        if (now - virtualInvCacheAt < 350L && key.equals(virtualInvCacheKey)) {
            return virtualInvCache.deepCopy();
        }
        JsonArray arr = new JsonArray();
        try {
            if (ctx != null && ctx.loggedIn && (ctx.hasAe2Pos || config.hasAe2Pos)) {
                Object grid = resolveGrid();
                if (isGridPowered(grid)) {
                    Object storageSvc = grid.getClass().getMethod("getStorageService").invoke(grid);
                    Object counter = collectAvailableStacks(storageSvc);
                    if (counter instanceof Iterable<?> iterable) {
                        int count = 0;
                        for (Object entry : iterable) {
                            if (count >= 512) break;
                            Object aeKey = fastEntryKey(entry);
                            long amount = fastEntryLong(entry);
                            if (aeKey == null || amount <= 0) continue;
                            if (!"item".equals(classifyKeyKind(aeKey))) continue;
                            JsonObject slotObj = new JsonObject();
                            String idStr = extractKeyId(aeKey);
                            slotObj.addProperty("id", idStr);
                            slotObj.addProperty("count", amount);
                            slotObj.addProperty("ae", true);
                            JsonObject patMeta = describePatternKey(aeKey, idStr, activeLevel());
                            if (patMeta != null) slotObj.add("pattern", patMeta);
                            arr.add(slotObj);
                            count++;
                        }
                    }
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] virtual inventory scan failed: {}", t.toString());
        }
        virtualInvCache = arr;
        virtualInvCacheAt = now;
        virtualInvCacheKey = key;
        return arr.deepCopy();
    }

    @SuppressWarnings({ "rawtypes", "unchecked" })
    private long meInsert(Object grid, ServerPlayer player, ItemStack stack, boolean simulate) {
        if (grid == null || stack == null || stack.isEmpty()) return 0;
        try {
            Class<?> meStorageCls = Class.forName("appeng.api.storage.MEStorage");
            Class<?> aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
            Class<?> aeKeyCls = Class.forName("appeng.api.stacks.AEKey");
            Class<?> actionableCls = Class.forName("appeng.api.config.Actionable");
            Class<?> iActionSourceCls = Class.forName("appeng.api.networking.security.IActionSource");

            Object key = aeItemKeyCls.getMethod("of", ItemStack.class).invoke(null, stack.copyWithCount(1));
            if (key == null) return 0;
            Object action = Enum.valueOf((Class<Enum>) actionableCls, simulate ? "SIMULATE" : "MODULATE");
            Object source = iActionSourceCls.getMethod("ofPlayer", net.minecraft.world.entity.player.Player.class).invoke(null, player);
            Object storageSvc = grid.getClass().getMethod("getStorageService").invoke(grid);
            Object inv = storageSvc.getClass().getMethod("getInventory").invoke(storageSvc);
            Method insert = meStorageCls.getMethod("insert", aeKeyCls, long.class, actionableCls, iActionSourceCls);
            return ((Number) insert.invoke(inv, key, (long) stack.getCount(), action, source)).longValue();
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] meInsert failed: {}", t.toString());
            return 0;
        }
    }

    @SuppressWarnings({ "rawtypes", "unchecked" })
    private long meExtract(Object grid, ServerPlayer player, String itemId, long amount, boolean simulate) {
        if (grid == null || itemId == null || amount <= 0) return 0;
        try {
            ResourceLocation rl = ResourceLocation.tryParse(itemId);
            if (rl == null) return 0;
            Item item = BuiltInRegistries.ITEM.get(rl);
            if (item == Items.AIR) return 0;

            Class<?> meStorageCls = Class.forName("appeng.api.storage.MEStorage");
            Class<?> aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
            Class<?> aeKeyCls = Class.forName("appeng.api.stacks.AEKey");
            Class<?> actionableCls = Class.forName("appeng.api.config.Actionable");
            Class<?> iActionSourceCls = Class.forName("appeng.api.networking.security.IActionSource");

            Object key = aeItemKeyCls.getMethod("of", ItemStack.class).invoke(null, new ItemStack(item));
            if (key == null) return 0;
            Object action = Enum.valueOf((Class<Enum>) actionableCls, simulate ? "SIMULATE" : "MODULATE");
            Object source = iActionSourceCls.getMethod("ofPlayer", net.minecraft.world.entity.player.Player.class).invoke(null, player);
            Object storageSvc = grid.getClass().getMethod("getStorageService").invoke(grid);
            Object inv = storageSvc.getClass().getMethod("getInventory").invoke(storageSvc);
            Method extract = meStorageCls.getMethod("extract", aeKeyCls, long.class, actionableCls, iActionSourceCls);
            return ((Number) extract.invoke(inv, key, amount, action, source)).longValue();
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] meExtract({}) failed: {}", itemId, t.toString());
            return 0;
        }
    }

    private long countInMeStorage(Object grid, String targetItemId) {
        if (grid == null || targetItemId == null) return 0;
        try {
            Object storageSvc = grid.getClass().getMethod("getStorageService").invoke(grid);
            Object counter = collectAvailableStacks(storageSvc);
            if (counter instanceof Iterable<?> iterable) {
                for (Object entry : iterable) {
                    Object key = fastEntryKey(entry);
                    if (key != null && key.getClass().getSimpleName().equals("AEItemKey")) {
                        Item item = (Item) key.getClass().getMethod("getItem").invoke(key);
                        if (targetItemId.equals(BuiltInRegistries.ITEM.getKey(item).toString())) {
                            return fastEntryLong(entry);
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
        return 0;
    }

    private static Long safeLongMetric(Object target, String method) {
        if (target == null) return null;
        try {
            Object v = target.getClass().getMethod(method).invoke(target);
            return v instanceof Number n ? n.longValue() : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    public JsonObject getNetworkStatusJson() {
        JsonObject out = new JsonObject();
        out.addProperty("available", isAvailable());
        Object grid = resolveGrid();
        WebSessionContext statusCtx = playerService.getSessionManager().current();
        if (statusCtx != null && statusCtx.ae2AccessError != null) out.addProperty("error", statusCtx.ae2AccessError);
        if (grid == null) {
            out.addProperty("online", false);
            out.addProperty("storedEnergyAe", 0);
            out.addProperty("maxEnergyAe", 0);
            out.addProperty("idlePowerUsageAe", 0);
            out.addProperty("usedChannels", 0);
            out.addProperty("maxChannels", 32);
            out.addProperty("usedItemBytes", 0);
            out.addProperty("totalItemBytes", 0);
            out.addProperty("blankPatternCount", 0);
            out.add("items", new JsonArray());
            out.add("cpus", new JsonArray());
            return out;
        }

        out.addProperty("online", true);
        WebSessionContext ctx = playerService.getSessionManager().current();
        if (ctx.hasAe2Pos || config.hasAe2Pos) {
            JsonObject pos = new JsonObject();
            pos.addProperty("x", ctx.hasAe2Pos ? ctx.ae2X : config.ae2X);
            pos.addProperty("y", ctx.hasAe2Pos ? ctx.ae2Y : config.ae2Y);
            pos.addProperty("z", ctx.hasAe2Pos ? ctx.ae2Z : config.ae2Z);
            out.add("controllerPos", pos);
        }

        double storedEnergy = 0;
        double maxEnergy = 0;
        double idlePower = 0;
        double avgInjection = 0;
        double avgUsage = 0;
        JsonArray itemsArr = new JsonArray();
        JsonArray cpusArr = new JsonArray();
        JsonArray cellsArr = new JsonArray();
        long realUsedBytes = 0;
        long realTotalBytes = 0;
        long realUsedTypes = 0;
        long realTotalTypes = 0;
        long itemUsedBytes = 0, itemTotalBytes = 0, itemUsedTypes = 0, itemTotalTypes = 0;
        long fluidUsedBytes = 0, fluidTotalBytes = 0, fluidUsedTypes = 0, fluidTotalTypes = 0;
        long chemUsedBytes = 0, chemTotalBytes = 0, chemUsedTypes = 0, chemTotalTypes = 0;
        long energyUsedBytes = 0, energyTotalBytes = 0, energyUsedTypes = 0, energyTotalTypes = 0;
        long sourceUsedBytes = 0, sourceTotalBytes = 0, sourceUsedTypes = 0, sourceTotalTypes = 0;
        long otherUsedBytes = 0, otherTotalBytes = 0, otherUsedTypes = 0, otherTotalTypes = 0;
        long blankPatternCount = 0;
        Set<String> craftableSet = new HashSet<>();

        try {
            Object energySvc = grid.getClass().getMethod("getEnergyService").invoke(grid);
            storedEnergy = ((Number) energySvc.getClass().getMethod("getStoredPower").invoke(energySvc)).doubleValue();
            maxEnergy = ((Number) energySvc.getClass().getMethod("getMaxStoredPower").invoke(energySvc)).doubleValue();
            idlePower = ((Number) energySvc.getClass().getMethod("getIdlePowerUsage").invoke(energySvc)).doubleValue();
            try { avgInjection = ((Number) energySvc.getClass().getMethod("getAvgPowerInjection").invoke(energySvc)).doubleValue(); } catch (Throwable ignored) {}
            try { avgUsage = ((Number) energySvc.getClass().getMethod("getAvgPowerUsage").invoke(energySvc)).doubleValue(); } catch (Throwable ignored) {}
        } catch (Exception ignored) {}

        try {
            Object craftingSvc = grid.getClass().getMethod("getCraftingService").invoke(grid);
            Object craftables = craftingSvc.getClass()
                .getMethod("getCraftables", Class.forName("appeng.api.storage.AEKeyFilter"))
                .invoke(craftingSvc, createTrueKeyFilter());
            if (craftables instanceof Iterable<?> cit) {
                for (Object key : cit) {
                    if (key != null && key.getClass().getSimpleName().equals("AEItemKey")) {
                        craftableSet.add(extractKeyId(key));
                    }
                }
            }
        } catch (Throwable ignored) {}

        // Discover every IChestOrDrive host through the AE2 grid API. This covers core drives/chests
        // plus addon hosts (ExtendedAE Ex Drive, ExpandedAE Colorable Drive, MEGA Cell Dock, ...).
        try {
            Class<?> chestOrDrive = Class.forName("appeng.api.implementations.blockentities.IChestOrDrive");
            Method getCellCount = chestOrDrive.getMethod("getCellCount");
            Method getCellInventory = chestOrDrive.getMethod("getCellInventory", int.class);
            Set<Object> seenHosts = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
            for (Class<?> machineClass : grid.getClass().getMethod("getMachineClasses").invoke(grid) instanceof Iterable<?> it ? (Iterable<Class<?>>) it : java.util.List.<Class<?>>of()) {
                if (machineClass == null || !chestOrDrive.isAssignableFrom(machineClass)) continue;
                Object machines = grid.getClass().getMethod("getMachines", Class.class).invoke(grid, machineClass);
                if (!(machines instanceof Collection<?> col)) continue;
                for (Object host : col) {
                    if (host == null || !seenHosts.add(host)) continue;
                    int cellCount;
                    try {
                        cellCount = ((Number) getCellCount.invoke(host)).intValue();
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] cell count unavailable for {}: {}", host.getClass().getName(), t.toString());
                        continue;
                    }
                    for (int si = 0; si < cellCount; si++) {
                        try {
                            Object cellInv = getCellInventory.invoke(host, si);
                            if (cellInv == null) continue;
                            Object metricsInv = cellInv;
                            try {
                                Object original = chestOrDrive.getMethod("getOriginalCellInventory", int.class).invoke(host, si);
                                if (original != null) metricsInv = original;
                            } catch (Throwable ignored) {}
                            Long uBytes = safeLongMetric(metricsInv, "getUsedBytes");
                            Long tBytes = safeLongMetric(metricsInv, "getTotalBytes");
                            Long uTypes = safeLongMetric(metricsInv, "getStoredItemTypes");
                            Long tTypes = safeLongMetric(metricsInv, "getTotalItemTypes");
                            if ((uBytes == null || tBytes == null) && metricsInv != cellInv) {
                                if (uBytes == null) uBytes = safeLongMetric(cellInv, "getUsedBytes");
                                if (tBytes == null) tBytes = safeLongMetric(cellInv, "getTotalBytes");
                                if (uTypes == null) uTypes = safeLongMetric(cellInv, "getStoredItemTypes");
                                if (tTypes == null) tTypes = safeLongMetric(cellInv, "getTotalItemTypes");
                            }
                            boolean metricsAvailable = uBytes != null && tBytes != null && uTypes != null && tTypes != null;
                            long usedBytes = uBytes != null ? uBytes : 0L;
                            long totalBytes = tBytes != null ? tBytes : 0L;
                            long usedTypes = uTypes != null ? uTypes : 0L;
                            long totalTypes = tTypes != null ? tTypes : 0L;

                            ItemStack st = ItemStack.EMPTY;
                            try {
                                Object internal = host.getClass().getMethod("getInternalInventory").invoke(host);
                                Object stackObj = internal.getClass().getMethod("getStackInSlot", int.class).invoke(internal, si);
                                if (stackObj instanceof ItemStack is) st = is;
                            } catch (Throwable ignored) {}
                            if (st.isEmpty()) {
                                try {
                                    Object cellItem = chestOrDrive.getMethod("getCellItem", int.class).invoke(host, si);
                                    if (cellItem instanceof Item item && item != Items.AIR) st = new ItemStack(item);
                                } catch (Throwable ignored) {}
                            }
                            String itemId = st.isEmpty() ? host.getClass().getSimpleName() + "#" + si : BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
                            String cellKind = "item";
                            if (!st.isEmpty()) {
                                try {
                                    Object kt = st.getItem().getClass().getMethod("getKeyType").invoke(st.getItem());
                                    cellKind = classifyKeyKind(kt);
                                } catch (Throwable ignored) {
                                    String cid = itemId.toLowerCase();
                                    if (cid.contains("flux") || cid.contains("energy")) cellKind = "energy";
                                    else if (cid.contains("source")) cellKind = "source";
                                    else if (cid.contains("fluid")) cellKind = "fluid";
                                    else if (cid.contains("chemical") || cid.contains("gas") || cid.contains("infuse") || cid.contains("radioactive")) cellKind = "chemical";
                                }
                            }
                            realUsedBytes += usedBytes;
                            realTotalBytes += totalBytes;
                            realUsedTypes += usedTypes;
                            realTotalTypes += totalTypes;
                            switch (cellKind) {
                                case "fluid" -> {
                                    fluidUsedBytes += usedBytes; fluidTotalBytes += totalBytes; fluidUsedTypes += usedTypes; fluidTotalTypes += totalTypes;
                                }
                                case "chemical" -> {
                                    chemUsedBytes += usedBytes; chemTotalBytes += totalBytes; chemUsedTypes += usedTypes; chemTotalTypes += totalTypes;
                                }
                                case "energy" -> {
                                    energyUsedBytes += usedBytes; energyTotalBytes += totalBytes; energyUsedTypes += usedTypes; energyTotalTypes += totalTypes;
                                }
                                case "source" -> {
                                    sourceUsedBytes += usedBytes; sourceTotalBytes += totalBytes; sourceUsedTypes += usedTypes; sourceTotalTypes += totalTypes;
                                }
                                case "other" -> {
                                    otherUsedBytes += usedBytes; otherTotalBytes += totalBytes; otherUsedTypes += usedTypes; otherTotalTypes += totalTypes;
                                }
                                default -> {
                                    itemUsedBytes += usedBytes; itemTotalBytes += totalBytes; itemUsedTypes += usedTypes; itemTotalTypes += totalTypes;
                                }
                            }
                            JsonObject cellObj = new JsonObject();
                            cellObj.addProperty("itemId", itemId);
                            cellObj.addProperty("kind", cellKind);
                            cellObj.addProperty("usedBytes", usedBytes);
                            cellObj.addProperty("totalBytes", totalBytes);
                            cellObj.addProperty("usedTypes", usedTypes);
                            cellObj.addProperty("totalTypes", totalTypes);
                            cellObj.addProperty("metricsAvailable", metricsAvailable);
                            cellsArr.add(cellObj);
                        } catch (Throwable t) {
                            // One broken/addon cell must never abort the remaining cells or hosts.
                            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] cell scan skipped {}[{}]: {}", host.getClass().getName(), si, t.toString());
                        }
                    }
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] storage host discovery failed: {}", t.toString());
        }

        Set<String> seenItemIds = new HashSet<>();
        try {
            Object storageSvc = grid.getClass().getMethod("getStorageService").invoke(grid);
            Object counter = collectAvailableStacks(storageSvc);
            if (counter instanceof Iterable<?> iterable) {
                for (Object entry : iterable) {
                    Object key = fastEntryKey(entry);
                    long amount = fastEntryLong(entry);
                    if (key != null && amount > 0) {
                        String kind = classifyKeyKind(key);
                        String idStr = extractKeyId(key);
                        if ("item".equals(kind) && BLANK_PATTERN_ID.equals(idStr)) blankPatternCount += amount;
                        seenItemIds.add(kind + ":" + idStr);
                        JsonObject itemObj = new JsonObject();
                        itemObj.addProperty("id", idStr);
                        itemObj.addProperty("kind", kind);
                        itemObj.addProperty("amount", amount);
                        itemObj.addProperty("craftable", "item".equals(kind) && craftableSet.contains(idStr));
                        if ("item".equals(kind)) {
                            JsonObject patMeta = describePatternKey(key, idStr, activeLevel());
                            if (patMeta != null) itemObj.add("pattern", patMeta);
                        }
                        itemsArr.add(itemObj);
                    }
                }
            }
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] Storage scan failed: {}", e.getMessage());
        }

        for (String cid : craftableSet) {
            if (seenItemIds.add("item:" + cid)) {
                JsonObject itemObj = new JsonObject();
                itemObj.addProperty("id", cid);
                itemObj.addProperty("kind", "item");
                itemObj.addProperty("amount", 0);
                itemObj.addProperty("craftable", true);
                itemsArr.add(itemObj);
            }
        }

        try {
            Object craftingSvc = grid.getClass().getMethod("getCraftingService").invoke(grid);
            Object cpus = craftingSvc.getClass().getMethod("getCpus").invoke(craftingSvc);
            int idx = 1;
            if (cpus instanceof Collection<?> cpuColl) {
                for (Object cpu : cpuColl) {
                    JsonObject cpuObj = new JsonObject();
                    cpuObj.addProperty("id", "cpu-" + idx);
                    String cpuName = "合成处理器 #" + idx;
                    try {
                        Object n = cpu.getClass().getMethod("getName").invoke(cpu);
                        if (n instanceof Component comp && !comp.getString().isBlank()) cpuName = comp.getString();
                    } catch (Throwable ignored) {}
                    cpuObj.addProperty("name", cpuName);
                    cpuObj.addProperty("storageBytes", ((Number) cpu.getClass().getMethod("getAvailableStorage").invoke(cpu)).longValue());
                    cpuObj.addProperty("coProcessors", ((Number) cpu.getClass().getMethod("getCoProcessors").invoke(cpu)).intValue());
                    boolean busy = (Boolean) cpu.getClass().getMethod("isBusy").invoke(cpu);
                    cpuObj.addProperty("busy", busy);
                    if (busy) {
                        try {
                            Object jobStatus = cpu.getClass().getMethod("getJobStatus").invoke(cpu);
                            if (jobStatus != null) {
                                Object craftStack = jobStatus.getClass().getMethod("crafting").invoke(jobStatus);
                                Object what = craftStack != null ? craftStack.getClass().getMethod("what").invoke(craftStack) : null;
                                long total = ((Number) jobStatus.getClass().getMethod("totalItems").invoke(jobStatus)).longValue();
                                long progress = ((Number) jobStatus.getClass().getMethod("progress").invoke(jobStatus)).longValue();
                                long elapsedNanos = ((Number) jobStatus.getClass().getMethod("elapsedTimeNanos").invoke(jobStatus)).longValue();
                                String targetItem = "minecraft:air";
                                if (what != null) {
                                    String extracted = extractKeyId(what);
                                    if (extracted != null && !extracted.isBlank()) targetItem = extracted;
                                }
                                JsonObject jobObj = new JsonObject();
                                jobObj.addProperty("targetItem", targetItem);
                                jobObj.addProperty("targetAmount", total);
                                jobObj.addProperty("craftedAmount", progress);
                                jobObj.addProperty("remainingAmount", Math.max(0, total - progress));
                                jobObj.addProperty("elapsedMs", Math.round(elapsedNanos / 1_000_000.0));
                                jobObj.addProperty("percent", total > 0 ? Math.min(100, Math.round(progress * 100.0 / total)) : 0);
                                try {
                                    Object logic = resolveCraftingLogic(cpu, 0);
                                    if (logic != null) {
                                        try {
                                            boolean suspended = Boolean.TRUE.equals(logic.getClass().getMethod("isJobSuspended").invoke(logic));
                                            jobObj.addProperty("suspended", suspended);
                                        } catch (Throwable ignored) {}

                                        // Enrich live item progress entries (active / stored / pending), sorted like AE2's CraftingStatusScreen
                                        JsonArray entriesArr = collectCpuJobEntries(logic);
                                        if (!entriesArr.isEmpty()) jobObj.add("entries", entriesArr);

                                        // Enrich task dependency tree nodes (ExecutingCraftingJob.tasks)
                                        try {
                                            Object execJob = readFieldRecursive(logic, "job");
                                            if (execJob != null) {
                                                Object tasksObj = readFieldRecursive(execJob, "tasks");
                                                if (tasksObj instanceof Map<?, ?> taskMap) {
                                                    JsonArray tasksArr = new JsonArray();
                                                    int tCount = 0;
                                                    for (Map.Entry<?, ?> te : taskMap.entrySet()) {
                                                        if (tCount >= 80) break;
                                                        Object pat = te.getKey();
                                                        Object tp = te.getValue();
                                                        if (pat == null || tp == null) continue;
                                                        long rem = 0;
                                                        try {
                                                            Object valObj = readFieldRecursive(tp, "value");
                                                            if (valObj instanceof Number num) rem = num.longValue();
                                                        } catch (Throwable ignored) {}
                                                        if (rem <= 0) continue;
                                                        Object primaryOut = pat.getClass().getMethod("getPrimaryOutput").invoke(pat);
                                                        if (primaryOut == null) continue;
                                                        Object outWhat = primaryOut.getClass().getMethod("what").invoke(primaryOut);
                                                        long outAmt = ((Number) primaryOut.getClass().getMethod("amount").invoke(primaryOut)).longValue();
                                                        JsonObject to = new JsonObject();
                                                        to.addProperty("outputId", extractKeyId(outWhat));
                                                        to.addProperty("outputAmount", outAmt);
                                                        to.addProperty("remaining", rem);
                                                        JsonArray insArr = new JsonArray();
                                                        try {
                                                            Object insObj = pat.getClass().getMethod("getInputs").invoke(pat);
                                                            if (insObj != null && insObj.getClass().isArray()) {
                                                                int ilen = java.lang.reflect.Array.getLength(insObj);
                                                                for (int ii = 0; ii < ilen && insArr.size() < 12; ii++) {
                                                                    Object inp = java.lang.reflect.Array.get(insObj, ii);
                                                                    if (inp == null) continue;
                                                                    Object poss = inp.getClass().getMethod("getPossibleInputs").invoke(inp);
                                                                    if (poss != null && poss.getClass().isArray() && java.lang.reflect.Array.getLength(poss) > 0) {
                                                                        Object first = java.lang.reflect.Array.get(poss, 0);
                                                                        long mult = ((Number) inp.getClass().getMethod("getMultiplier").invoke(inp)).longValue();
                                                                        Object fw = first.getClass().getMethod("what").invoke(first);
                                                                        long fa = ((Number) first.getClass().getMethod("amount").invoke(first)).longValue();
                                                                        JsonObject io = new JsonObject();
                                                                        io.addProperty("id", extractKeyId(fw));
                                                                        io.addProperty("kind", classifyKeyKind(fw));
                                                                        io.addProperty("amount", Math.max(1L, fa * mult));
                                                                        insArr.add(io);
                                                                    }
                                                                }
                                                            }
                                                        } catch (Throwable ignored) {}
                                                        to.add("inputs", insArr);
                                                        tasksArr.add(to);
                                                        tCount++;
                                                    }
                                                    if (!tasksArr.isEmpty()) jobObj.add("tasks", tasksArr);
                                                }
                                            }
                                        } catch (Throwable ignored) {}
                                    }
                                } catch (Throwable ignored) {}
                                cpuObj.add("job", jobObj);
                            }
                        } catch (Throwable ignored) {}
                    }
                    cpusArr.add(cpuObj);
                    idx++;
                }
            }
        } catch (Exception ignored) {}

        int wapCount = countActiveWirelessAccessPoints(grid);
        out.addProperty("hasWirelessAccessPoint", wapCount > 0);
        out.addProperty("wirelessAccessPoints", wapCount);
        out.addProperty("blankPatternCount", blankPatternCount);
        out.addProperty("storedEnergyAe", Math.round(storedEnergy));
        out.addProperty("maxEnergyAe", Math.round(maxEnergy));
        out.addProperty("idlePowerUsageAe", Math.round(idlePower * 10.0) / 10.0);
        out.addProperty("avgInjectionAe", Math.round(avgInjection * 10.0) / 10.0);
        out.addProperty("avgUsageAe", Math.round(avgUsage * 10.0) / 10.0);
        out.addProperty("storedEnergyFe", Math.round(storedEnergy * 2.0));
        out.addProperty("maxEnergyFe", Math.round(maxEnergy * 2.0));
        out.addProperty("avgInjectionFe", Math.round(avgInjection * 20.0) / 10.0);
        out.addProperty("avgUsageFe", Math.round(avgUsage * 20.0) / 10.0);
        out.addProperty("usedChannels", Math.min(32, cpusArr.size() + (cellsArr.size() > 0 ? 2 : 0)));
        out.addProperty("maxChannels", 32);
        out.addProperty("usedItemBytes", realUsedBytes);
        out.addProperty("totalItemBytes", realTotalBytes);
        out.addProperty("usedItemTypes", realUsedTypes);
        out.addProperty("totalItemTypes", realTotalTypes);
        JsonObject storageByType = new JsonObject();
        storageByType.add("item", buildBucketJson(itemUsedBytes, itemTotalBytes, itemUsedTypes, itemTotalTypes));
        storageByType.add("fluid", buildBucketJson(fluidUsedBytes, fluidTotalBytes, fluidUsedTypes, fluidTotalTypes));
        storageByType.add("chemical", buildBucketJson(chemUsedBytes, chemTotalBytes, chemUsedTypes, chemTotalTypes));
        if (energyTotalBytes > 0 || energyUsedBytes > 0) {
            storageByType.add("energy", buildBucketJson(energyUsedBytes, energyTotalBytes, energyUsedTypes, energyTotalTypes));
        }
        if (sourceTotalBytes > 0 || sourceUsedBytes > 0) {
            storageByType.add("source", buildBucketJson(sourceUsedBytes, sourceTotalBytes, sourceUsedTypes, sourceTotalTypes));
        }
        if (otherTotalBytes > 0 || otherUsedBytes > 0) {
            storageByType.add("other", buildBucketJson(otherUsedBytes, otherTotalBytes, otherUsedTypes, otherTotalTypes));
        }
        out.add("storageByType", storageByType);
        out.add("cells", cellsArr);
        out.add("items", itemsArr);
        out.add("cpus", cpusArr);
        return out;
    }

    public JsonObject storeFromPlayer(JsonObject params) {
        String itemId = params.get("itemId").getAsString();
        int amount = Math.max(1, params.get("amount").getAsInt());
        Object grid = requireGrid();

        ServerPlayer player = playerService.resolvePlayer(activeLevel());
        int available = playerService.countItem(player, itemId);
        int toInsert = Math.min(available, amount);
        if (toInsert <= 0) throw new IllegalStateException("Player does not have " + itemId);

        ResourceLocation rl = ResourceLocation.tryParse(itemId);
        Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
        if (item == Items.AIR) throw new IllegalArgumentException("Unknown item: " + itemId);

        long inserted = meInsert(grid, player, new ItemStack(item, toInsert), false);
        if (inserted > 0) {
            playerService.consumeItem(player, itemId, (int) inserted);
        }
        return getNetworkStatusJson();
    }

    public JsonObject extractToPlayer(JsonObject params) {
        String itemId = params.get("itemId").getAsString();
        int amount = Math.max(1, params.get("amount").getAsInt());
        Object grid = requireGrid();

        ServerPlayer player = playerService.resolvePlayer(activeLevel());
        long extracted = meExtract(grid, player, itemId, amount, false);
        if (extracted > 0) {
            playerService.giveItem(player, itemId, (int) extracted);
        }
        return getNetworkStatusJson();
    }

    @SuppressWarnings({ "rawtypes", "unchecked" })
    public JsonObject planCraft(JsonObject params) {
        String itemId = params.get("itemId").getAsString();
        long amount = Math.max(1L, Math.min(10_000_000L, params.get("amount").getAsLong()));
        long t0 = System.currentTimeMillis();
        Object grid = requireGrid();

        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        Object targetKey = findMatchingAeKeyInGrid(grid, itemId);
        if (targetKey == null) {
            throw new IllegalArgumentException("未在 ME 网络中找到可合成目标: " + itemId);
        }

        try {
            Class<?> iActionSourceCls = Class.forName("appeng.api.networking.security.IActionSource");
            Object actionSource = iActionSourceCls.getMethod("ofPlayer", net.minecraft.world.entity.player.Player.class).invoke(null, player);
            Object simRequester = createSimulationRequester(actionSource);
            Class<?> strategyCls = Class.forName("appeng.api.networking.crafting.CalculationStrategy");
            Object strategy = Enum.valueOf((Class<Enum>) strategyCls, "REPORT_MISSING_ITEMS");

            Object craftingSvc = grid.getClass().getMethod("getCraftingService").invoke(grid);
            Method beginM = craftingSvc.getClass().getMethod(
                "beginCraftingCalculation",
                net.minecraft.world.level.Level.class,
                Class.forName("appeng.api.networking.crafting.ICraftingSimulationRequester"),
                Class.forName("appeng.api.stacks.AEKey"),
                long.class,
                strategyCls
            );
            @SuppressWarnings("unchecked")
            java.util.concurrent.Future<Object> fut = (java.util.concurrent.Future<Object>) beginM.invoke(
                craftingSvc, level, simRequester, targetKey, amount, strategy
            );
            Object craftingPlan = fut.get(5, java.util.concurrent.TimeUnit.SECONDS);

            boolean simulation = Boolean.TRUE.equals(craftingPlan.getClass().getMethod("simulation").invoke(craftingPlan));
            long bytesReq = ((Number) craftingPlan.getClass().getMethod("bytes").invoke(craftingPlan)).longValue();

            Map<String, Long> usedMap = new LinkedHashMap<>();
            Map<String, Long> emitMap = new LinkedHashMap<>();
            Map<String, Long> missMap = new LinkedHashMap<>();
            readKeyCounterInto(craftingPlan.getClass().getMethod("usedItems").invoke(craftingPlan), usedMap);
            readKeyCounterInto(craftingPlan.getClass().getMethod("emittedItems").invoke(craftingPlan), emitMap);
            readKeyCounterInto(craftingPlan.getClass().getMethod("missingItems").invoke(craftingPlan), missMap);

            Set<String> allIds = new java.util.LinkedHashSet<>();
            allIds.addAll(usedMap.keySet());
            allIds.addAll(emitMap.keySet());
            allIds.addAll(missMap.keySet());

            JsonArray stepsArr = new JsonArray();
            for (String kId : allIds) {
                long avail = usedMap.getOrDefault(kId, 0L);
                long toCraft = emitMap.getOrDefault(kId, 0L);
                long miss = missMap.getOrDefault(kId, 0L);
                JsonObject so = new JsonObject();
                so.addProperty("itemId", kId);
                so.addProperty("needed", avail + toCraft + miss);
                so.addProperty("available", avail);
                so.addProperty("toCraft", toCraft);
                so.addProperty("missing", miss);
                stepsArr.add(so);
            }

            // ae2ct-compatible dependency data: every pattern used by the simulated plan with
            // its outputs, inputs and execution count. Frontend builds the pre-submit tree from this.
            JsonArray recipesArr = new JsonArray();
            try {
                Object patternTimesObj = craftingPlan.getClass().getMethod("patternTimes").invoke(craftingPlan);
                if (patternTimesObj instanceof Map<?, ?> patternTimes) {
                    int recipeCount = 0;
                    for (Map.Entry<?, ?> pe : patternTimes.entrySet()) {
                        if (recipeCount >= 256) break;
                        Object details = pe.getKey();
                        Object timesObj = pe.getValue();
                        if (details == null || !(timesObj instanceof Number timesNum)) continue;
                        long times = timesNum.longValue();
                        if (times <= 0) continue;
                        JsonObject ro = new JsonObject();
                        ro.addProperty("times", times);
                        JsonArray outs = new JsonArray();
                        try {
                            Object outputsObj = details.getClass().getMethod("getOutputs").invoke(details);
                            if (outputsObj instanceof Iterable<?> outputs) {
                                for (Object gs : outputs) {
                                    JsonObject g = genericStackJson(gs);
                                    if (g != null) outs.add(g);
                                }
                            }
                        } catch (Throwable ignored) {}
                        JsonArray ins = new JsonArray();
                        try {
                            Object inputsObj = details.getClass().getMethod("getInputs").invoke(details);
                            if (inputsObj instanceof Object[] inputs) {
                                for (Object input : inputs) {
                                    if (input == null) continue;
                                    try {
                                        Object possibleObj = input.getClass().getMethod("getPossibleInputs").invoke(input);
                                        Object multObj = input.getClass().getMethod("getMultiplier").invoke(input);
                                        long mult = multObj instanceof Number n ? n.longValue() : 1L;
                                        if (possibleObj instanceof Object[] possible && possible.length > 0 && possible[0] != null) {
                                            JsonObject g = genericStackJson(possible[0]);
                                            if (g != null) {
                                                g.addProperty("amount", mult);
                                                ins.add(g);
                                            }
                                        }
                                    } catch (Throwable ignored) {}
                                }
                            }
                        } catch (Throwable ignored) {}
                        if (outs.isEmpty() && ins.isEmpty()) continue;
                        ro.add("outputs", outs);
                        ro.add("inputs", ins);
                        recipesArr.add(ro);
                        recipeCount++;
                    }
                }
            } catch (Throwable ignored) {}

            JsonArray missingArr = new JsonArray();
            for (Map.Entry<String, Long> me : missMap.entrySet()) {
                if (me.getValue() <= 0) continue;
                JsonObject m = new JsonObject();
                m.addProperty("itemId", me.getKey());
                m.addProperty("amount", me.getValue());
                missingArr.add(m);
            }

            String planId = "plan-" + System.currentTimeMillis() + "-" + Integer.toHexString(System.identityHashCode(craftingPlan));
            synchronized (planCache) {
                planCache.put(planId, craftingPlan);
            }

            JsonObject plan = new JsonObject();
            plan.addProperty("planId", planId);
            plan.addProperty("itemId", itemId);
            plan.addProperty("amount", amount);
            plan.addProperty("canSubmit", !simulation && missMap.isEmpty());
            plan.addProperty("bytesRequired", bytesReq);
            plan.addProperty("simulationMs", Math.max(1L, System.currentTimeMillis() - t0));
            plan.add("steps", stepsArr);
            plan.add("recipes", recipesArr);
            plan.add("missing", missingArr);
            return plan;
        } catch (Throwable t) {
            throw new IllegalStateException("AE2 合成计算失败: " + (t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName()), t);
        }
    }

    private JsonObject genericStackJson(Object gs) {
        if (gs == null) return null;
        try {
            Object key = gs.getClass().getMethod("what").invoke(gs);
            Object amountObj = gs.getClass().getMethod("amount").invoke(gs);
            if (key == null) return null;
            long amount = amountObj instanceof Number n ? n.longValue() : 0L;
            if (amount <= 0) return null;
            JsonObject o = new JsonObject();
            o.addProperty("id", extractKeyId(key));
            o.addProperty("kind", classifyKeyKind(key));
            o.addProperty("amount", amount);
            return o;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void readKeyCounterInto(Object kc, Map<String, Long> target) {
        if (!(kc instanceof Iterable<?> it)) return;
        for (Object entry : it) {
            try {
                Object ak = fastEntryKey(entry);
                long val = fastEntryLong(entry);
                if (ak != null && val > 0) {
                    target.merge(extractKeyId(ak), val, Long::sum);
                }
            } catch (Throwable ignored) {}
        }
    }

    public JsonObject submitCraft(JsonObject params) {
        Object grid = requireGrid();
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);

        String planId = params.has("planId") && !params.get("planId").isJsonNull() ? params.get("planId").getAsString() : "";
        String cpuId = params.has("cpuId") && !params.get("cpuId").isJsonNull() ? params.get("cpuId").getAsString() : "";
        Object planObj;
        synchronized (planCache) {
            planObj = planCache.get(planId);
        }
        if (planObj == null) {
            throw new IllegalStateException("合成计划已过期，请重新计算");
        }

        try {
            Object craftingSvc = grid.getClass().getMethod("getCraftingService").invoke(grid);
            Object targetCpu = null;
            if (!cpuId.isEmpty() && !"auto".equalsIgnoreCase(cpuId)) {
                Object cpus = craftingSvc.getClass().getMethod("getCpus").invoke(craftingSvc);
                if (cpus instanceof Collection<?> col) {
                    int idx = 1;
                    for (Object cpu : col) {
                        if (("cpu-" + idx).equals(cpuId)) {
                            targetCpu = cpu;
                            break;
                        }
                        idx++;
                    }
                }
            }
            Class<?> iActionSourceCls = Class.forName("appeng.api.networking.security.IActionSource");
            Object actionSource = iActionSourceCls.getMethod("ofPlayer", net.minecraft.world.entity.player.Player.class).invoke(null, player);
            Method submitM = craftingSvc.getClass().getMethod(
                "submitJob",
                Class.forName("appeng.api.networking.crafting.ICraftingPlan"),
                Class.forName("appeng.api.networking.crafting.ICraftingRequester"),
                Class.forName("appeng.api.networking.crafting.ICraftingCPU"),
                boolean.class,
                iActionSourceCls
            );
            Object res = submitM.invoke(craftingSvc, planObj, null, targetCpu, true, actionSource);
            boolean ok = res != null && Boolean.TRUE.equals(res.getClass().getMethod("successful").invoke(res));
            if (!ok) {
                Object code = res != null ? res.getClass().getMethod("errorCode").invoke(res) : "UNKNOWN";
                Object detail = res != null ? res.getClass().getMethod("errorDetail").invoke(res) : null;
                throw new IllegalStateException("AE2 提交合成任务失败: " + code + (detail != null ? " (" + detail + ")" : ""));
            }
            synchronized (planCache) {
                planCache.remove(planId);
            }
            return getNetworkStatusJson();
        } catch (IllegalStateException ise) {
            throw ise;
        } catch (Throwable t) {
            throw new IllegalStateException("AE2 提交合成异常: " + (t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName()), t);
        }
    }

    public JsonObject cancelCraft(JsonObject params) {
        Object grid = requireGrid();
        String cpuId = params.has("cpuId") && !params.get("cpuId").isJsonNull() ? params.get("cpuId").getAsString() : "";
        boolean toggleSuspend = params.has("toggleSuspend") && params.get("toggleSuspend").getAsBoolean();
        try {
            Object craftingSvc = grid.getClass().getMethod("getCraftingService").invoke(grid);
            Object cpus = craftingSvc.getClass().getMethod("getCpus").invoke(craftingSvc);
            if (cpus instanceof Collection<?> col) {
                int idx = 1;
                for (Object cpu : col) {
                    if (("cpu-" + idx).equals(cpuId)) {
                        if (toggleSuspend) {
                            Object logic = resolveCraftingLogic(cpu, 0);
                            if (logic != null) {
                                boolean cur = Boolean.TRUE.equals(logic.getClass().getMethod("isJobSuspended").invoke(logic));
                                logic.getClass().getMethod("setJobSuspended", boolean.class).invoke(logic, !cur);
                            }
                        } else {
                            cpu.getClass().getMethod("cancelJob").invoke(cpu);
                        }
                        break;
                    }
                    idx++;
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[AE2Bridge] cancelCraft/suspend failed: {}", t.getMessage());
        }
        return getNetworkStatusJson();
    }

    private List<ItemStack> parseGrid9(JsonArray gridArr) {
        List<ItemStack> stacks = new ArrayList<>(9);
        for (int i = 0; i < 9; i++) {
            if (gridArr != null && i < gridArr.size() && !gridArr.get(i).isJsonNull()) {
                String id = gridArr.get(i).getAsString();
                ResourceLocation rl = ResourceLocation.tryParse(id);
                Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
                stacks.add(item != Items.AIR ? new ItemStack(item, 1) : ItemStack.EMPTY);
            } else {
                stacks.add(ItemStack.EMPTY);
            }
        }
        return stacks;
    }

    public JsonObject craftFromGrid(JsonObject params) {
        Object grid = requireGrid();

        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        JsonArray gridArr = params.getAsJsonArray("grid");
        boolean craftAll = params.has("craftAll") && params.get("craftAll").getAsBoolean();

        List<ItemStack> stacks = parseGrid9(gridArr);
        CraftingInput input = CraftingInput.of(3, 3, stacks);
        Optional<RecipeHolder<CraftingRecipe>> match = server.getRecipeManager().getRecipeFor(RecipeType.CRAFTING, input, level);
        if (match.isEmpty()) {
            throw new IllegalStateException("当前合成网格无法匹配任何配方");
        }
        CraftingRecipe recipe = match.get().value();
        ItemStack result = recipe.assemble(input, level.registryAccess());
        if (result.isEmpty()) {
            throw new IllegalStateException("合成结果为空");
        }

        boolean isCreative = playerService.isCreative();
        int maxCrafts = craftAll ? Math.max(1, Math.min(64, result.getMaxStackSize() / Math.max(1, result.getCount()))) : 1;
        int crafted = 0;

        // Collect per-slot alternative lists from the recipe ingredients for flexible pulling
        List<List<String>> slotCandidates = new ArrayList<>(9);
        Map<String, Integer> exactCounts = new LinkedHashMap<>();
        for (int i = 0; i < 9; i++) {
            ItemStack st = stacks.get(i);
            if (!st.isEmpty()) {
                String id = BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
                exactCounts.merge(id, 1, Integer::sum);
                slotCandidates.add(List.of(id));
            } else {
                slotCandidates.add(List.of());
            }
        }
        // Build fallback ingredient candidates for crafting recipes that accept tags
        NonNullList<Ingredient> recipeIngs = recipe.getIngredients();
        List<String> allSlotAltsFallback = new ArrayList<>();
        for (Ingredient ing : recipeIngs) {
            for (ItemStack alt : ing.getItems()) {
                String aid = BuiltInRegistries.ITEM.getKey(alt.getItem()).toString();
                if (!allSlotAltsFallback.contains(aid)) allSlotAltsFallback.add(aid);
            }
        }

        for (int iter = 0; iter < maxCrafts; iter++) {
            if (!isCreative) {
                Map<String, Integer> takeMePlan = new HashMap<>();
                Map<String, Integer> takePlayerPlan = new HashMap<>();
                Map<String, Long> simulatedMeAvail = new HashMap<>();
                Map<String, Integer> simulatedPlayerAvail = new HashMap<>();

                boolean okAll = true;
                for (Map.Entry<String, Integer> e : exactCounts.entrySet()) {
                    String exactId = e.getKey();
                    int need = e.getValue();
                    for (int k = 0; k < need; k++) {
                        long meLeft = simulatedMeAvail.computeIfAbsent(exactId, id -> meExtract(grid, player, id, 64, true));
                        if (meLeft > 0) {
                            simulatedMeAvail.put(exactId, meLeft - 1);
                            takeMePlan.merge(exactId, 1, Integer::sum);
                            continue;
                        }
                        int plLeft = simulatedPlayerAvail.computeIfAbsent(exactId, id -> playerService.countItem(player, id));
                        if (plLeft > 0) {
                            simulatedPlayerAvail.put(exactId, plLeft - 1);
                            takePlayerPlan.merge(exactId, 1, Integer::sum);
                            continue;
                        }
                        okAll = false;
                        break;
                    }
                    if (!okAll) break;
                }
                if (!okAll) break;

                // Commit exact deductions (rollback ME on unexpected mismatch)
                for (Map.Entry<String, Integer> e : takeMePlan.entrySet()) {
                    long got = meExtract(grid, player, e.getKey(), e.getValue(), false);
                    int shortAmt = e.getValue() - (int) got;
                    if (shortAmt > 0) {
                        playerService.consumeItem(player, e.getKey(), shortAmt);
                    }
                }
                for (Map.Entry<String, Integer> e : takePlayerPlan.entrySet()) {
                    playerService.consumeItem(player, e.getKey(), e.getValue());
                }
            }

            // Return remainders (e.g. empty buckets) to ME first, then player inventory
            NonNullList<ItemStack> remainders = recipe.getRemainingItems(input);
            for (ItemStack rem : remainders) {
                if (rem.isEmpty()) continue;
                long stored = meInsert(grid, player, rem.copy(), false);
                int left = rem.getCount() - (int) stored;
                if (left > 0) {
                    playerService.insertNoDrop(player.getInventory(), rem.copyWithCount(left), true);
                }
            }

            playerService.insertNoDrop(player.getInventory(), result.copy(), true);
            crafted++;
        }

        if (crafted == 0) {
            throw new IllegalStateException("ME 网络与背包中的材料不足");
        }

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("crafted", crafted);
        out.addProperty("outputId", BuiltInRegistries.ITEM.getKey(result.getItem()).toString());
        out.addProperty("count", crafted * result.getCount());
        out.add("ae2", getNetworkStatusJson());
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    public JsonObject previewPattern(JsonObject params) {
        ServerLevel level = activeLevel();
        String mode = params.has("mode") ? params.get("mode").getAsString() : "crafting";
        JsonObject out = new JsonObject();
        out.addProperty("mode", mode);

        if ("stonecutting".equals(mode)) {
            String inputId = params.has("inputItem") && !params.get("inputItem").isJsonNull()
                ? params.get("inputItem").getAsString() : "";
            ResourceLocation rl = ResourceLocation.tryParse(inputId);
            Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
            JsonArray options = new JsonArray();
            if (item != Items.AIR) {
                SingleRecipeInput sri = new SingleRecipeInput(new ItemStack(item, 1));
                List<RecipeHolder<StonecutterRecipe>> holders = server.getRecipeManager().getRecipesFor(RecipeType.STONECUTTING, sri, level);
                for (RecipeHolder<StonecutterRecipe> h : holders) {
                    ItemStack res = h.value().assemble(sri, level.registryAccess());
                    if (!res.isEmpty()) {
                        JsonObject oo = new JsonObject();
                        oo.addProperty("item", BuiltInRegistries.ITEM.getKey(res.getItem()).toString());
                        oo.addProperty("count", res.getCount());
                        oo.addProperty("recipeId", h.id().toString());
                        options.add(oo);
                    }
                }
            }
            out.addProperty("matched", !options.isEmpty());
            out.add("outputs", options);
            return out;
        }

        if ("smithing".equals(mode)) {
            ItemStack tmpl = stackFromParam(params, "template");
            ItemStack base = stackFromParam(params, "base");
            ItemStack add = stackFromParam(params, "addition");
            SmithingRecipeInput sri = new SmithingRecipeInput(tmpl, base, add);
            Optional<RecipeHolder<SmithingRecipe>> match = server.getRecipeManager().getRecipeFor(RecipeType.SMITHING, sri, level);
            if (match.isPresent()) {
                ItemStack res = match.get().value().assemble(sri, level.registryAccess());
                if (!res.isEmpty()) {
                    JsonObject o = new JsonObject();
                    o.addProperty("item", BuiltInRegistries.ITEM.getKey(res.getItem()).toString());
                    o.addProperty("count", res.getCount());
                    out.addProperty("matched", true);
                    out.addProperty("recipeId", match.get().id().toString());
                    out.add("output", o);
                    return out;
                }
            }
            out.addProperty("matched", false);
            return out;
        }

        // Default: 3x3 crafting
        List<ItemStack> stacks = parseGrid9(params.has("grid") ? params.getAsJsonArray("grid") : null);
        CraftingInput input = CraftingInput.of(3, 3, stacks);
        Optional<RecipeHolder<CraftingRecipe>> match = server.getRecipeManager().getRecipeFor(RecipeType.CRAFTING, input, level);
        if (match.isPresent()) {
            ItemStack res = match.get().value().assemble(input, level.registryAccess());
            if (!res.isEmpty()) {
                JsonObject o = new JsonObject();
                o.addProperty("item", BuiltInRegistries.ITEM.getKey(res.getItem()).toString());
                o.addProperty("count", res.getCount());
                out.addProperty("matched", true);
                out.addProperty("recipeId", match.get().id().toString());
                out.add("output", o);
                return out;
            }
        }
        out.addProperty("matched", false);
        return out;
    }

    private ItemStack stackFromParam(JsonObject params, String key) {
        if (!params.has(key) || params.get(key).isJsonNull()) return ItemStack.EMPTY;
        String id = params.get(key).getAsString();
        ResourceLocation rl = ResourceLocation.tryParse(id);
        Item it = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
        return it != Items.AIR ? new ItemStack(it, 1) : ItemStack.EMPTY;
    }

    private List<Object> parseGenericStackList(JsonArray arr) throws Exception {
        Class<?> aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
        Class<?> gsCls = Class.forName("appeng.api.stacks.GenericStack");
        Method keyOf = aeItemKeyCls.getMethod("of", ItemStack.class);
        var gsCtor = gsCls.getConstructor(Class.forName("appeng.api.stacks.AEKey"), long.class);

        List<Object> result = new ArrayList<>();
        if (arr == null) return result;
        for (JsonElement el : arr) {
            if (el == null || !el.isJsonObject()) continue;
            JsonObject obj = el.getAsJsonObject();
            String id = obj.has("itemId") && !obj.get("itemId").isJsonNull()
                ? obj.get("itemId").getAsString()
                : (obj.has("id") && !obj.get("id").isJsonNull() ? obj.get("id").getAsString() : "");
            long count = obj.has("count") ? Math.max(1L, Math.min(999999L, obj.get("count").getAsLong())) : 1L;
            if (id.isEmpty()) continue;
            ResourceLocation rl = ResourceLocation.tryParse(id);
            Item it = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
            if (it == Items.AIR) continue;
            Object key = keyOf.invoke(null, new ItemStack(it, 1));
            if (key != null) {
                result.add(gsCtor.newInstance(key, count));
            }
        }
        return result;
    }

    public JsonObject encodePattern(JsonObject params) {
        Object grid = requireGrid();
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);

        String mode = params.has("mode") ? params.get("mode").getAsString() : "crafting";
        boolean allowSubstitutes = !params.has("allowSubstitutes") || params.get("allowSubstitutes").getAsBoolean();
        boolean allowFluidSubstitutes = params.has("allowFluidSubstitutes") && params.get("allowFluidSubstitutes").getAsBoolean();
        boolean autoInsertAssembler = !params.has("autoInsertAssembler") || params.get("autoInsertAssembler").getAsBoolean();
        String targetProviderId = params.has("targetProviderId") && !params.get("targetProviderId").isJsonNull()
            ? params.get("targetProviderId").getAsString() : "";

        ItemStack patternStack;
        boolean isCraftingKind;

        try {
            Class<?> helperCls = Class.forName("appeng.api.crafting.PatternDetailsHelper");
            Class<?> aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
            Method keyOf = aeItemKeyCls.getMethod("of", ItemStack.class);

            if ("processing".equals(mode)) {
                List<Object> inStacks = parseGenericStackList(params.has("inputs") ? params.getAsJsonArray("inputs") : null);
                List<Object> outStacks = parseGenericStackList(params.has("outputs") ? params.getAsJsonArray("outputs") : null);
                if (inStacks.isEmpty() || outStacks.isEmpty()) {
                    throw new IllegalStateException("处理样板至少需要 1 个输入和 1 个输出");
                }
                Method encode = helperCls.getMethod("encodeProcessingPattern", List.class, List.class);
                patternStack = (ItemStack) encode.invoke(null, inStacks, outStacks);
                isCraftingKind = false;
            } else if ("stonecutting".equals(mode)) {
                ItemStack inSt = stackFromParam(params, "inputItem");
                ItemStack outSt = stackFromParam(params, "outputItem");
                if (inSt.isEmpty()) throw new IllegalStateException("切石机样板缺少输入物品");
                SingleRecipeInput sri = new SingleRecipeInput(inSt);
                List<RecipeHolder<StonecutterRecipe>> holders = server.getRecipeManager().getRecipesFor(RecipeType.STONECUTTING, sri, level);
                RecipeHolder<StonecutterRecipe> picked = null;
                String wantedOut = outSt.isEmpty() ? "" : BuiltInRegistries.ITEM.getKey(outSt.getItem()).toString();
                for (RecipeHolder<StonecutterRecipe> h : holders) {
                    ItemStack r = h.value().assemble(sri, level.registryAccess());
                    String rid = BuiltInRegistries.ITEM.getKey(r.getItem()).toString();
                    if (wantedOut.isEmpty() || wantedOut.equals(rid)) {
                        picked = h;
                        outSt = r;
                        break;
                    }
                }
                if (picked == null) throw new IllegalStateException("未找到匹配的切石机配方");
                Method encode = helperCls.getMethod("encodeStonecuttingPattern", RecipeHolder.class, aeItemKeyCls, aeItemKeyCls, boolean.class);
                patternStack = (ItemStack) encode.invoke(null, picked, keyOf.invoke(null, inSt), keyOf.invoke(null, outSt.copyWithCount(1)), allowSubstitutes);
                isCraftingKind = true;
            } else if ("smithing".equals(mode)) {
                ItemStack tmpl = stackFromParam(params, "template");
                ItemStack base = stackFromParam(params, "base");
                ItemStack add = stackFromParam(params, "addition");
                SmithingRecipeInput sri = new SmithingRecipeInput(tmpl, base, add);
                Optional<RecipeHolder<SmithingRecipe>> match = server.getRecipeManager().getRecipeFor(RecipeType.SMITHING, sri, level);
                if (match.isEmpty()) throw new IllegalStateException("未找到匹配的锻造台配方");
                ItemStack outRes = match.get().value().assemble(sri, level.registryAccess());
                if (outRes.isEmpty()) throw new IllegalStateException("锻造台配方输出为空");
                Method encode = helperCls.getMethod("encodeSmithingTablePattern", RecipeHolder.class, aeItemKeyCls, aeItemKeyCls, aeItemKeyCls, aeItemKeyCls, boolean.class);
                patternStack = (ItemStack) encode.invoke(null, match.get(), keyOf.invoke(null, tmpl), keyOf.invoke(null, base), keyOf.invoke(null, add), keyOf.invoke(null, outRes.copyWithCount(1)), allowSubstitutes);
                isCraftingKind = true;
            } else {
                List<ItemStack> stacks = parseGrid9(params.has("grid") ? params.getAsJsonArray("grid") : null);
                CraftingInput ci = CraftingInput.of(3, 3, stacks);
                Optional<RecipeHolder<CraftingRecipe>> match = server.getRecipeManager().getRecipeFor(RecipeType.CRAFTING, ci, level);
                if (match.isEmpty()) throw new IllegalStateException("当前 3×3 合成网格无法匹配任何配方");
                ItemStack outRes = match.get().value().assemble(ci, level.registryAccess());
                if (outRes.isEmpty()) throw new IllegalStateException("合成配方输出为空");
                ItemStack[] arr9 = stacks.toArray(new ItemStack[9]);
                Method encode = helperCls.getMethod("encodeCraftingPattern", RecipeHolder.class, ItemStack[].class, ItemStack.class, boolean.class, boolean.class);
                patternStack = (ItemStack) encode.invoke(null, match.get(), arr9, outRes, allowSubstitutes, allowFluidSubstitutes);
                isCraftingKind = true;
            }
        } catch (IllegalStateException ise) {
            throw ise;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] encodePattern({}) failed: {}", mode, t.toString());
            throw new IllegalStateException("样板编码失败: " + (t.getCause() != null ? t.getCause().getMessage() : t.getMessage()));
        }

        if (patternStack == null || patternStack.isEmpty()) {
            throw new IllegalStateException("样板编码结果为空");
        }

        // Consume 1 blank pattern from ME network first, then player inventory (skip in creative)
        boolean consumedBlank = false;
        long gotMe = meExtract(grid, player, BLANK_PATTERN_ID, 1, false);
        if (gotMe >= 1) {
            consumedBlank = true;
        } else if (playerService.consumeItem(player, BLANK_PATTERN_ID, 1)) {
            consumedBlank = true;
        } else if (playerService.isCreative()) {
            consumedBlank = true;
        }
        if (!consumedBlank) {
            throw new IllegalStateException("ME 网络和背包中没有可用的空白样板 (ae2:blank_pattern)");
        }

        boolean insertedIntoProvider = false;
        String providerName = null;
        int insertedSlot = -1;

        List<PatternHostRef> hosts = listPatternContainers(grid, level);
        PatternHostRef targetHost = null;
        if (!targetProviderId.isEmpty()) {
            for (PatternHostRef h : hosts) {
                if (h.id.equals(targetProviderId)) {
                    targetHost = h;
                    break;
                }
            }
        } else if (isCraftingKind && autoInsertAssembler) {
            for (PatternHostRef h : hosts) {
                if (h.isAssembler && h.emptySlots > 0) {
                    targetHost = h;
                    break;
                }
            }
        }

        if (targetHost != null) {
            int slot = insertIntoInternalInv(targetHost.patternInv, patternStack.copy(), -1);
            if (slot >= 0) {
                savePatternHost(targetHost.host);
                insertedIntoProvider = true;
                providerName = targetHost.groupName;
                insertedSlot = slot;
            }
        }

        if (!insertedIntoProvider) {
            playerService.insertNoDrop(player.getInventory(), patternStack.copy(), true);
        }

        JsonObject patMeta = Ae2PatternMetadata.describe(patternStack, level);
        String msg;
        if (insertedIntoProvider) {
            msg = "已编写" + (isCraftingKind ? "合成样板" : "处理样板") + "并自动放入「" + providerName + "」槽位 #" + insertedSlot;
        } else if (isCraftingKind && autoInsertAssembler) {
            msg = "已编写合成样板并放入背包（未找到有空位的分子装配仓供应器）";
        } else {
            msg = "已编写" + (isCraftingKind ? "合成样板" : "处理样板") + "并放入背包";
        }

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        if (patMeta != null) out.add("pattern", patMeta);
        out.addProperty("insertedIntoProvider", insertedIntoProvider);
        if (providerName != null) out.addProperty("providerName", providerName);
        out.addProperty("slotIndex", insertedSlot);
        out.addProperty("message", msg);
        out.add("ae2", getNetworkStatusJson());
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    private static final class PatternHostRef {
        final String id;
        final Object host;
        final Object patternInv;
        final String groupName;
        final String iconId;
        final BlockPos pos;
        final String face;
        final boolean isAssembler;
        final int slotCount;
        final int emptySlots;

        PatternHostRef(String id, Object host, Object patternInv, String groupName, String iconId,
                       BlockPos pos, String face, boolean isAssembler, int slotCount, int emptySlots) {
            this.id = id;
            this.host = host;
            this.patternInv = patternInv;
            this.groupName = groupName;
            this.iconId = iconId;
            this.pos = pos;
            this.face = face;
            this.isAssembler = isAssembler;
            this.slotCount = slotCount;
            this.emptySlots = emptySlots;
        }
    }

    private void savePatternHost(Object host) {
        if (host == null) return;
        for (String mName : new String[] { "saveChanges", "markForSave", "markForUpdate" }) {
            try {
                host.getClass().getMethod(mName).invoke(host);
            } catch (Throwable ignored) {}
        }
        try {
            Object logic = host.getClass().getMethod("getLogic").invoke(host);
            if (logic != null) {
                logic.getClass().getMethod("updatePatterns").invoke(logic);
                logic.getClass().getMethod("saveChanges").invoke(logic);
            }
        } catch (Throwable ignored) {}
    }

    private int insertIntoInternalInv(Object internalInv, ItemStack stack, int preferredSlot) {
        if (internalInv == null || stack.isEmpty()) return -1;
        try {
            int size = ((Number) internalInv.getClass().getMethod("size").invoke(internalInv)).intValue();
            Method insertM = internalInv.getClass().getMethod("insertItem", int.class, ItemStack.class, boolean.class);
            if (preferredSlot >= 0 && preferredSlot < size) {
                Object rem = insertM.invoke(internalInv, preferredSlot, stack.copy(), false);
                if (rem instanceof ItemStack r && r.getCount() < stack.getCount()) return preferredSlot;
            }
            for (int i = 0; i < size; i++) {
                Object rem = insertM.invoke(internalInv, i, stack.copy(), false);
                if (rem instanceof ItemStack r && r.getCount() < stack.getCount()) return i;
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] insertIntoInternalInv failed: {}", t.toString());
        }
        return -1;
    }

    private ItemStack extractFromInternalInv(Object internalInv, int slot) {
        if (internalInv == null || slot < 0) return ItemStack.EMPTY;
        try {
            Method extractM = internalInv.getClass().getMethod("extractItem", int.class, int.class, boolean.class);
            Object res = extractM.invoke(internalInv, slot, 64, false);
            return res instanceof ItemStack is ? is : ItemStack.EMPTY;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] extractFromInternalInv failed: {}", t.toString());
            return ItemStack.EMPTY;
        }
    }

    @SuppressWarnings("unchecked")
    private List<PatternHostRef> listPatternContainers(Object grid, ServerLevel level) {
        List<PatternHostRef> list = new ArrayList<>();
        if (grid == null) return list;
        try {
            Class<?> pcCls = Class.forName("appeng.helpers.patternprovider.PatternContainer");
            Iterable<Class<?>> machineClasses = (Iterable<Class<?>>) grid.getClass().getMethod("getMachineClasses").invoke(grid);
            Method getMachines = grid.getClass().getMethod("getMachines", Class.class);
            Set<Object> visited = new HashSet<>();
            int fallbackIdx = 0;

            for (Class<?> mCls : machineClasses) {
                if (!pcCls.isAssignableFrom(mCls)) continue;
                Object machinesObj = getMachines.invoke(grid, mCls);
                if (!(machinesObj instanceof Collection<?> machines)) continue;
                for (Object pc : machines) {
                    if (pc == null || !visited.add(pc)) continue;
                    boolean visible = true;
                    try {
                        Object v = pcCls.getMethod("isVisibleInTerminal").invoke(pc);
                        if (Boolean.FALSE.equals(v)) visible = false;
                    } catch (Throwable ignored) {}
                    if (!visible) continue;

                    Object patternInv = pcCls.getMethod("getTerminalPatternInventory").invoke(pc);
                    if (patternInv == null) continue;
                    int size = ((Number) patternInv.getClass().getMethod("size").invoke(patternInv)).intValue();
                    if (size <= 0) continue;
                    Method getStack = patternInv.getClass().getMethod("getStackInSlot", int.class);
                    int emptyCount = 0;
                    for (int i = 0; i < size; i++) {
                        Object stObj = getStack.invoke(patternInv, i);
                        if (!(stObj instanceof ItemStack st) || st.isEmpty()) emptyCount++;
                    }

                    String groupName = "样板供应器";
                    String iconId = "ae2:pattern_provider";
                    try {
                        Object group = pcCls.getMethod("getTerminalGroup").invoke(pc);
                        if (group != null) {
                            Object nameComp = group.getClass().getMethod("name").invoke(group);
                            if (nameComp instanceof Component c && !c.getString().isBlank()) groupName = c.getString();
                            Object iconKey = group.getClass().getMethod("icon").invoke(group);
                            if (iconKey != null && iconKey.getClass().getSimpleName().equals("AEItemKey")) {
                                Item it = (Item) iconKey.getClass().getMethod("getItem").invoke(iconKey);
                                iconId = BuiltInRegistries.ITEM.getKey(it).toString();
                            }
                        }
                    } catch (Throwable ignored) {}

                    BlockPos pos = null;
                    String face = null;
                    try {
                        if (pc instanceof BlockEntity be) {
                            pos = be.getBlockPos();
                        } else {
                            try {
                                Object hostBe = pc.getClass().getMethod("getBlockEntity").invoke(pc);
                                if (hostBe instanceof BlockEntity be) pos = be.getBlockPos();
                            } catch (Throwable ignored) {}
                            try {
                                Object side = pc.getClass().getMethod("getSide").invoke(pc);
                                if (side instanceof Direction d) face = d.getName();
                            } catch (Throwable ignored) {}
                        }
                    } catch (Throwable ignored) {}

                    boolean isAssembler = iconId.contains("molecular_assembler") || iconId.contains("assembler_matrix")
                        || groupName.toLowerCase().contains("assembler") || groupName.contains("分子装配");
                    if (!isAssembler && pos != null) {
                        try {
                            Object targetsObj = pc.getClass().getMethod("getTargets").invoke(pc);
                            if (targetsObj instanceof EnumSet<?> dirs) {
                                for (Object dObj : dirs) {
                                    if (dObj instanceof Direction d) {
                                        BlockEntity adj = level.getBlockEntity(pos.relative(d));
                                        if (adj != null) {
                                            String acn = adj.getClass().getSimpleName().toLowerCase();
                                            if (acn.contains("molecularassembler") || acn.contains("assemblermatrix")) {
                                                isAssembler = true;
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        } catch (Throwable ignored) {}
                    }

                    String id = pos != null
                        ? (pos.getX() + "," + pos.getY() + "," + pos.getZ() + (face != null ? ":" + face : ""))
                        : ("provider-" + (++fallbackIdx));
                    list.add(new PatternHostRef(id, pc, patternInv, groupName, iconId, pos, face, isAssembler, size, emptyCount));
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] listPatternContainers failed: {}", t.toString());
        }
        return list;
    }

    public JsonObject getPatternProvidersJson() {
        JsonObject out = new JsonObject();
        Object grid = resolveGrid();
        if (grid == null) {
            out.addProperty("online", false);
            out.add("providers", new JsonArray());
            return out;
        }
        ServerLevel level = activeLevel();
        List<PatternHostRef> refs = listPatternContainers(grid, level);
        JsonArray arr = new JsonArray();
        for (PatternHostRef ref : refs) {
            JsonObject po = new JsonObject();
            po.addProperty("id", ref.id);
            po.addProperty("groupName", ref.groupName);
            po.addProperty("iconId", ref.iconId);
            if (ref.pos != null) {
                JsonObject posObj = new JsonObject();
                posObj.addProperty("x", ref.pos.getX());
                posObj.addProperty("y", ref.pos.getY());
                posObj.addProperty("z", ref.pos.getZ());
                po.add("pos", posObj);
            }
            if (ref.face != null) po.addProperty("face", ref.face);
            po.addProperty("isAssembler", ref.isAssembler);
            po.addProperty("slotCount", ref.slotCount);
            po.addProperty("emptySlots", ref.emptySlots);

            JsonArray slotsArr = new JsonArray();
            try {
                Method getStack = ref.patternInv.getClass().getMethod("getStackInSlot", int.class);
                for (int i = 0; i < ref.slotCount; i++) {
                    JsonObject so = new JsonObject();
                    so.addProperty("index", i);
                    Object stObj = getStack.invoke(ref.patternInv, i);
                    if (stObj instanceof ItemStack st && !st.isEmpty()) {
                        JsonObject itemObj = new JsonObject();
                        itemObj.addProperty("id", BuiltInRegistries.ITEM.getKey(st.getItem()).toString());
                        itemObj.addProperty("count", st.getCount());
                        JsonObject patMeta = Ae2PatternMetadata.describe(st, level);
                        if (patMeta != null) itemObj.add("pattern", patMeta);
                        so.add("item", itemObj);
                    } else {
                        so.add("item", JsonNull.INSTANCE);
                    }
                    slotsArr.add(so);
                }
            } catch (Throwable ignored) {}
            po.add("slots", slotsArr);
            arr.add(po);
        }
        out.addProperty("online", true);
        out.add("providers", arr);
        return out;
    }

    public JsonObject transferPattern(JsonObject params) {
        Object grid = requireGrid();
        ServerLevel level = activeLevel();
        ServerPlayer player = playerService.resolvePlayer(level);

        String direction = params.has("direction") ? params.get("direction").getAsString() : "to_provider";
        String providerId = params.has("providerId") && !params.get("providerId").isJsonNull()
            ? params.get("providerId").getAsString() : "";
        int slotIndex = params.has("slotIndex") && !params.get("slotIndex").isJsonNull()
            ? params.get("slotIndex").getAsInt() : -1;

        List<PatternHostRef> refs = listPatternContainers(grid, level);
        PatternHostRef dst = refs.stream().filter(r -> r.id.equals(providerId)).findFirst().orElse(null);
        if (dst == null) throw new IllegalStateException("未找到指定的样板供应器: " + providerId);

        if ("to_provider".equals(direction)) {
            int prefSlot = params.has("playerSlot") && !params.get("playerSlot").isJsonNull()
                ? params.get("playerSlot").getAsInt() : -1;
            int found = -1;
            if (prefSlot >= 0 && prefSlot < PlayerContextService.TOTAL_INVENTORY_SLOTS
                && Ae2PatternMetadata.isEncodedPattern(playerService.getInventoryItem(player, prefSlot))) {
                found = prefSlot;
            } else {
                String wantedId = params.has("itemId") && !params.get("itemId").isJsonNull()
                    ? params.get("itemId").getAsString() : null;
                for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                    ItemStack st = playerService.getInventoryItem(player, i);
                    if (Ae2PatternMetadata.isEncodedPattern(st)) {
                        if (wantedId == null || wantedId.equals(BuiltInRegistries.ITEM.getKey(st.getItem()).toString())) {
                            found = i;
                            break;
                        }
                    }
                }
            }
            if (found < 0) throw new IllegalStateException("背包中没有可放入的已编码样板");
            ItemStack st = playerService.getInventoryItem(player, found);
            int placedSlot = insertIntoInternalInv(dst.patternInv, st.copyWithCount(1), slotIndex);
            if (placedSlot < 0) throw new IllegalStateException("目标样板供应器槽位已满或无法接收该样板");
            st.shrink(1);
            if (st.isEmpty()) playerService.setInventoryItem(player, found, ItemStack.EMPTY);
            savePatternHost(dst.host);
        } else if ("to_player".equals(direction)) {
            ItemStack extracted = extractFromInternalInv(dst.patternInv, slotIndex);
            if (!extracted.isEmpty()) {
                playerService.insertNoDrop(player.getInventory(), extracted, true);
                savePatternHost(dst.host);
            }
        } else if ("move_between".equals(direction)) {
            String srcId = params.has("srcProviderId") ? params.get("srcProviderId").getAsString() : "";
            int srcSlot = params.has("srcSlot") ? params.get("srcSlot").getAsInt() : -1;
            PatternHostRef src = refs.stream().filter(r -> r.id.equals(srcId)).findFirst().orElse(null);
            if (src == null) throw new IllegalStateException("未找到源样板供应器");
            if (src.id.equals(dst.id) && srcSlot == slotIndex) {
                JsonObject res = new JsonObject();
                res.add("providers", getPatternProvidersJson());
                res.add("ae2", getNetworkStatusJson());
                res.add("player", playerService.getPlayerStateJson());
                return res;
            }
            ItemStack extracted = extractFromInternalInv(src.patternInv, srcSlot);
            if (!extracted.isEmpty()) {
                int placed = insertIntoInternalInv(dst.patternInv, extracted, slotIndex);
                if (placed < 0) {
                    // Swap if target slot is occupied
                    ItemStack existing = slotIndex >= 0 ? extractFromInternalInv(dst.patternInv, slotIndex) : ItemStack.EMPTY;
                    placed = insertIntoInternalInv(dst.patternInv, extracted, slotIndex);
                    if (placed >= 0) {
                        if (!existing.isEmpty()) insertIntoInternalInv(src.patternInv, existing, srcSlot);
                    } else {
                        if (!existing.isEmpty()) insertIntoInternalInv(dst.patternInv, existing, slotIndex);
                        insertIntoInternalInv(src.patternInv, extracted, srcSlot);
                    }
                }
                savePatternHost(src.host);
                savePatternHost(dst.host);
            }
        }

        JsonObject res = new JsonObject();
        res.add("providers", getPatternProvidersJson());
        res.add("ae2", getNetworkStatusJson());
        res.add("player", playerService.getPlayerStateJson());
        return res;
    }

    private static BlockPos readPriorityPos(JsonObject params) {
        if (params == null || !params.has("x") || !params.has("y") || !params.has("z")) return null;
        try {
            return new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt());
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static JsonObject priorityFailure(String message) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", false);
        out.addProperty("error", message);
        return out;
    }

    private void authorizePriorityAccess(ServerLevel level, BlockPos pos, boolean isEdit) {
        Object bound = requireGrid();
        Object atPos = resolveGridAt(level, pos);
        if (atPos != null && atPos != bound) {
            throw new SecurityException("该方块不属于当前绑定的 ME 网络");
        }
        if (playerService.isLoggedIn() && chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, isEdit);
            if (deny != null) throw new SecurityException(deny);
        }
    }

    private static JsonObject describePatternKey(Object aeKey, String idStr, ServerLevel level) {
        if (aeKey == null || idStr == null || level == null) return null;
        if (!idStr.contains("pattern") || BLANK_PATTERN_ID.equals(idStr)) return null;
        try {
            Object stObj = aeKey.getClass().getMethod("toStack", int.class).invoke(aeKey, 1);
            if (stObj instanceof ItemStack st && !st.isEmpty()) {
                return Ae2PatternMetadata.describe(st, level);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private Object resolvePriorityTarget(BlockEntity be, JsonObject params) {
        if (be == null) return null;
        Object target = be;
        if (be.getClass().getName().endsWith(".CableBusBlockEntity") && params != null && params.has("face") && !params.get("face").isJsonNull()) {
            net.minecraft.core.Direction d = net.minecraft.core.Direction.byName(params.get("face").getAsString());
            if (d != null) {
                try {
                    Object part = be.getClass().getMethod("getPart", net.minecraft.core.Direction.class).invoke(be, d);
                    if (part != null) target = part;
                } catch (Throwable ignored) {}
            }
        }
        try {
            target.getClass().getMethod("getPriority");
            return target;
        } catch (NoSuchMethodException ignored) {}
        try {
            Object il = target.getClass().getMethod("getInterfaceLogic").invoke(target);
            if (il != null) {
                il.getClass().getMethod("getPriority");
                return il;
            }
        } catch (Throwable ignored) {}
        try {
            Object logic = target.getClass().getMethod("getLogic").invoke(target);
            if (logic != null) {
                logic.getClass().getMethod("getPriority");
                return logic;
            }
        } catch (Throwable ignored) {}
        return target;
    }

    public JsonObject priorityGet(JsonObject params) {
        BlockPos pos = readPriorityPos(params);
        if (pos == null) return priorityFailure("坐标参数无效");
        authorizePriorityAccess(activeLevel(), pos, false);
        BlockEntity be = activeLevel().getBlockEntity(pos);
        if (be == null) return priorityFailure("该位置没有方块实体");
        Object target = resolvePriorityTarget(be, params);
        try {
            Method getter = target.getClass().getMethod("getPriority");
            Object value = getter.invoke(target);
            JsonObject out = new JsonObject();
            out.addProperty("ok", true);
            out.addProperty("priority", value instanceof Number n ? n.intValue() : 0);
            return out;
        } catch (NoSuchMethodException e) {
            return priorityFailure("该方块不支持优先级设置");
        } catch (Throwable e) {
            return priorityFailure("读取优先级失败: " + e.getMessage());
        }
    }

    public JsonObject prioritySet(JsonObject params) {
        BlockPos pos = readPriorityPos(params);
        if (pos == null) return priorityFailure("坐标参数无效");
        if (params == null || !params.has("priority")) return priorityFailure("缺少优先级参数");
        JsonElement priorityEl = params.get("priority");
        if (!priorityEl.isJsonPrimitive() || !priorityEl.getAsJsonPrimitive().isNumber()) {
            return priorityFailure("优先级必须是整数");
        }
        double raw;
        try {
            raw = priorityEl.getAsDouble();
        } catch (Throwable ignored) {
            return priorityFailure("优先级必须是整数");
        }
        if (!Double.isFinite(raw) || raw != Math.rint(raw)) {
            return priorityFailure("优先级必须是整数");
        }
        int clamped = (int) Math.max(PRIORITY_MIN, Math.min(PRIORITY_MAX, raw));

        authorizePriorityAccess(activeLevel(), pos, true);
        BlockEntity be = activeLevel().getBlockEntity(pos);
        if (be == null) return priorityFailure("该位置没有方块实体");
        Object target = resolvePriorityTarget(be, params);
        try {
            Method setter = target.getClass().getMethod("setPriority", int.class);
            setter.invoke(target, clamped);
        } catch (NoSuchMethodException e) {
            return priorityFailure("该方块不支持优先级设置");
        } catch (Throwable e) {
            return priorityFailure("设置优先级失败: " + e.getMessage());
        }

        try {
            be.setChanged();
        } catch (Throwable ignored) {}
        try {
            be.getClass().getMethod("markForUpdate").invoke(be);
        } catch (Throwable ignored) {}

        int actual = clamped;
        try {
            Object value = target.getClass().getMethod("getPriority").invoke(target);
            if (value instanceof Number n) actual = n.intValue();
        } catch (Throwable ignored) {}

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("priority", actual);
        return out;
    }
}
