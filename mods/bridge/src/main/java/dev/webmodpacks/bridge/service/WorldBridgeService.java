package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.adapter.FluxNetworksBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbChunksBridgeAdapter;
import dev.webmodpacks.bridge.config.BridgeConfig;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.ItemInteractionResult;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.animal.Sheep;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.BucketItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.ItemUtils;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.context.BlockPlaceContext;
import net.minecraft.world.item.context.UseOnContext;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.BucketPickup;
import net.minecraft.world.level.block.EntityBlock;
import net.minecraft.world.level.block.LiquidBlockContainer;
import net.minecraft.world.level.block.SlabBlock;
import net.minecraft.world.level.block.StairBlock;
import net.minecraft.world.level.block.TorchBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.BlockStateProperties;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.level.block.state.properties.SlabType;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.material.Fluids;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;
import net.minecraft.world.phys.shapes.CollisionContext;
import net.minecraft.world.phys.shapes.VoxelShape;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

public class WorldBridgeService {
    private record HotZone(int cx, int cy, int cz, int radius, long expireTick) {}
    private record EntityQuery(ServerLevel level, AABB box) {}
    private static final int MAX_VIEWPORTS = 16;
    private static final class ViewportState {
        String syncDim;
        int syncMinX, syncMinY, syncMinZ, syncSx, syncSy, syncSz;
        int[] syncStateIds;
        int syncCursorY = 0;
        int lastCenterX, lastCenterY, lastCenterZ, lastRadius;
        boolean hasLastSnapshotCenter = false;
        long lastAccessTick = 0;
        final Set<BlockPos> pendingSyncPositions = new LinkedHashSet<>();
        final List<HotZone> hotZones = new ArrayList<>();
        final Map<BlockPos, String> trackedAnimBeStates = new HashMap<>();
    }

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private ContainerBridgeService containerService;
    private FtbChunksBridgeAdapter chunksAdapter;
    private FluxNetworksBridgeAdapter fluxAdapter;
    private BiConsumer<String, JsonElement> broadcaster;
    private long revision = 1;
    private String lastEntitiesSig = "";
    private String lastMobsSig = "";
    private long lastTickCounter = 0;
    private int viewportRoundRobin = 0;
    private final Map<String, ViewportState> viewports = new LinkedHashMap<>();
    private static final Class<?> AE2_PART_ITEM_CLASS = resolveAe2PartItemClass();
    private static final Class<?> AE2_PART_HOST_CLASS = resolveAe2Class("appeng.api.parts.IPartHost");
    private static final Class<?> AE2_PART_CLASS = resolveAe2Class("appeng.api.parts.IPart");
    /** Diagnostic from the last failed AE2 placement attempt on the current thread (surfaced in the RPC error). */
    private static final ThreadLocal<String> LAST_AE2_PLACE_DIAG = new ThreadLocal<>();

    private static Class<?> resolveAe2PartItemClass() {
        return resolveAe2Class("appeng.api.parts.IPartItem");
    }

    private static Class<?> resolveAe2Class(String name) {
        try {
            return Class.forName(name);
        } catch (Throwable ignored) {
            return null;
        }
    }

    public WorldBridgeService(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    public void setContainerService(ContainerBridgeService containerService) {
        this.containerService = containerService;
    }

    public void setChunksAdapter(FtbChunksBridgeAdapter chunksAdapter) {
        this.chunksAdapter = chunksAdapter;
    }

    public void setFluxAdapter(FluxNetworksBridgeAdapter fluxAdapter) {
        this.fluxAdapter = fluxAdapter;
    }

    public void setBroadcaster(BiConsumer<String, JsonElement> broadcaster) {
        this.broadcaster = broadcaster;
    }

    private ViewportState currentViewport(boolean create) {
        String sid = playerService.getSessionManager().currentSessionId();
        ViewportState vp = viewports.get(sid);
        if (vp == null && create) {
            if (viewports.size() >= MAX_VIEWPORTS) {
                String oldestKey = null;
                long oldestTick = Long.MAX_VALUE;
                for (Map.Entry<String, ViewportState> e : viewports.entrySet()) {
                    if (e.getValue().lastAccessTick < oldestTick) {
                        oldestTick = e.getValue().lastAccessTick;
                        oldestKey = e.getKey();
                    }
                }
                if (oldestKey != null) viewports.remove(oldestKey);
            }
            vp = new ViewportState();
            viewports.put(sid, vp);
        }
        if (vp != null) vp.lastAccessTick = lastTickCounter;
        return vp;
    }

    public void removeViewport(String sessionId) {
        if (sessionId != null) viewports.remove(sessionId);
    }

    public ServerLevel resolveLevel(String dimId) {
        String target = (dimId != null && !dimId.isBlank()) ? dimId : config.dimension;
        ResourceLocation rl = ResourceLocation.tryParse(target);
        if (rl != null) {
            ServerLevel lvl = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
            if (lvl != null) return lvl;
        }
        return server.overworld();
    }

    public void forceLoadIslandChunks(boolean force) {
        if (!config.forceLoadIsland) return;
        ServerLevel level = resolveLevel(config.dimension);
        int minCx = Math.floorDiv(config.islandCenterX - config.islandRadius, 16);
        int maxCx = Math.floorDiv(config.islandCenterX + config.islandRadius, 16);
        int minCz = Math.floorDiv(config.islandCenterZ - config.islandRadius, 16);
        int maxCz = Math.floorDiv(config.islandCenterZ + config.islandRadius, 16);
        for (int cx = minCx; cx <= maxCx; cx++) {
            for (int cz = minCz; cz <= maxCz; cz++) {
                level.setChunkForced(cx, cz, force);
            }
        }
    }

    public record SnapshotProbe(
        Map<net.minecraft.world.level.ChunkPos, java.util.concurrent.CompletableFuture<java.util.Optional<CompoundTag>>> pendingReads
    ) {}

    public SnapshotProbe prepareSnapshotProbe(JsonObject params) {
        String reqDim = params.has("dimension") && !params.get("dimension").isJsonNull()
            ? params.get("dimension").getAsString() : null;
        ServerLevel level = reqDim != null
            ? resolveLevel(reqDim)
            : (playerService.isLoggedIn() ? playerService.resolveStandingLevel() : resolveLevel(null));
        BlockPos sharedSpawn = level.getSharedSpawnPos();
        Vec3 standPos = playerService.isLoggedIn() ? playerService.getStandingPos() : null;
        int defCx = standPos != null ? (int) Math.floor(standPos.x) : (config.autoDetectSpawn ? sharedSpawn.getX() : config.islandCenterX);
        int defCz = standPos != null ? (int) Math.floor(standPos.z) : (config.autoDetectSpawn ? sharedSpawn.getZ() : config.islandCenterZ);

        int centerX = params.has("centerX") ? params.get("centerX").getAsInt() : defCx;
        int centerZ = params.has("centerZ") ? params.get("centerZ").getAsInt() : defCz;
        int radius = params.has("radius") ? Math.min(256, Math.max(8, params.get("radius").getAsInt())) : config.islandRadius;
        int minCx = Math.floorDiv(centerX - radius, 16);
        int maxCx = Math.floorDiv(centerX + radius, 16);
        int minCz = Math.floorDiv(centerZ - radius, 16);
        int maxCz = Math.floorDiv(centerZ + radius, 16);

        Map<net.minecraft.world.level.ChunkPos, java.util.concurrent.CompletableFuture<java.util.Optional<CompoundTag>>> pending = new HashMap<>();
        for (int cz = minCz; cz <= maxCz; cz++) {
            for (int cx = minCx; cx <= maxCx; cx++) {
                if (level.getChunkSource().getChunkNow(cx, cz) != null) continue;
                try {
                    net.minecraft.world.level.ChunkPos cp = new net.minecraft.world.level.ChunkPos(cx, cz);
                    pending.put(cp, level.getChunkSource().chunkMap.read(cp));
                } catch (Throwable ignored) {}
            }
        }
        return new SnapshotProbe(pending);
    }

    public JsonObject getSnapshot(JsonObject params) {
        return finishSnapshotWithDiskHint(params, null);
    }

    public JsonObject finishSnapshotWithDiskHint(JsonObject params, Set<net.minecraft.world.level.ChunkPos> existingOnDisk) {
        String reqDim = params.has("dimension") && !params.get("dimension").isJsonNull()
            ? params.get("dimension").getAsString() : null;
        ServerLevel level = reqDim != null
            ? resolveLevel(reqDim)
            : (playerService.isLoggedIn() ? playerService.resolveStandingLevel() : resolveLevel(null));
        BlockPos sharedSpawn = level.getSharedSpawnPos();
        Vec3 standPos = playerService.isLoggedIn() ? playerService.getStandingPos() : null;
        int defCx = standPos != null ? (int) Math.floor(standPos.x) : (config.autoDetectSpawn ? sharedSpawn.getX() : config.islandCenterX);
        int defCy = standPos != null ? (int) Math.floor(standPos.y) : (config.autoDetectSpawn ? sharedSpawn.getY() : config.islandCenterY);
        int defCz = standPos != null ? (int) Math.floor(standPos.z) : (config.autoDetectSpawn ? sharedSpawn.getZ() : config.islandCenterZ);
        int defMinY = (standPos != null || config.autoDetectSpawn) ? Math.max(level.getMinBuildHeight(), defCy - 20) : config.islandMinY;
        int defMaxY = (standPos != null || config.autoDetectSpawn) ? Math.min(level.getMaxBuildHeight() - 1, defCy + 28) : config.islandMaxY;

        int centerX = params.has("centerX") ? params.get("centerX").getAsInt() : defCx;
        int centerZ = params.has("centerZ") ? params.get("centerZ").getAsInt() : defCz;
        // Keep a small, server-view-distance-capped area loaded around the active Web view.
        try {
            playerService.updateViewChunks(playerService.getSessionManager().currentSessionId(), level, centerX, centerZ);
        } catch (Throwable ignored) {}
        int radius = params.has("radius") ? Math.min(256, Math.max(8, params.get("radius").getAsInt())) : config.islandRadius;
        int minY = params.has("minY") ? params.get("minY").getAsInt() : defMinY;
        int maxY = params.has("maxY") ? params.get("maxY").getAsInt() : defMaxY;

        int minX = centerX - radius;
        int maxX = centerX + radius;
        int minZ = centerZ - radius;
        int maxZ = centerZ + radius;
        int sx = maxX - minX + 1;
        int sy = maxY - minY + 1;
        int sz = maxZ - minZ + 1;

        // Pre-resolve ONLY already-existing chunks (never generate new chunks or create new .mca files!)
        int minCx = Math.floorDiv(minX, 16);
        int maxCx = Math.floorDiv(maxX, 16);
        int minCz = Math.floorDiv(minZ, 16);
        int maxCz = Math.floorDiv(maxZ, 16);
        int cSpanX = maxCx - minCx + 1;
        int cSpanZ = maxCz - minCz + 1;
        LevelChunk[] chunkCache = new LevelChunk[cSpanX * cSpanZ];
        // Create/reset the viewport BEFORE summarizing block entities so summarizeBlockEntity can
        // register tracked animation BEs (press/mixer/inscriber/oritech) in vp.trackedAnimBeStates.
        ViewportState vp = currentViewport(true);
        vp.trackedAnimBeStates.clear();
        vp.pendingSyncPositions.clear();
        for (int cz = minCz; cz <= maxCz; cz++) {
            for (int cx = minCx; cx <= maxCx; cx++) {
                LevelChunk lc = level.getChunkSource().getChunkNow(cx, cz);
                if (lc == null) {
                    net.minecraft.world.level.ChunkPos cp = new net.minecraft.world.level.ChunkPos(cx, cz);
                    if (existingOnDisk != null) {
                        if (existingOnDisk.contains(cp)) {
                            try { lc = level.getChunk(cx, cz); } catch (Throwable ignored) {}
                        }
                    } else {
                        try {
                            var readOpt = level.getChunkSource().chunkMap.read(cp).join();
                            if (readOpt.isPresent()) {
                                lc = level.getChunk(cx, cz);
                            }
                        } catch (Throwable ignored) {}
                    }
                }
                chunkCache[(cz - minCz) * cSpanX + (cx - minCx)] = lc;
            }
        }

        Map<String, Integer> paletteMap = new LinkedHashMap<>();
        JsonArray paletteArr = new JsonArray();
        // Index 0 is always air
        JsonObject airObj = serializeBlockState(Blocks.AIR.defaultBlockState());
        paletteMap.put("minecraft:air|", 0);
        paletteArr.add(airObj);

        JsonArray blocksArr = new JsonArray(sx * sy * sz);
        int[] stateIds = new int[sx * sy * sz];
        JsonObject blockEntitiesObj = new JsonObject();
        BlockPos.MutableBlockPos cursor = new BlockPos.MutableBlockPos();

        int flatIdx = 0;
        for (int dy = 0; dy < sy; dy++) {
            int wy = minY + dy;
            for (int dz = 0; dz < sz; dz++) {
                int wz = minZ + dz;
                int cRow = (Math.floorDiv(wz, 16) - minCz) * cSpanX;
                for (int dx = 0; dx < sx; dx++, flatIdx++) {
                    int wx = minX + dx;
                    LevelChunk lc = chunkCache[cRow + (Math.floorDiv(wx, 16) - minCx)];
                    if (lc == null) {
                        blocksArr.add(0);
                        stateIds[flatIdx] = 0;
                        continue;
                    }
                    cursor.set(wx, wy, wz);
                    BlockState state = lc.getBlockState(cursor);
                    if (state.isAir()) {
                        blocksArr.add(0);
                        stateIds[flatIdx] = 0;
                        continue;
                    }
                    stateIds[flatIdx] = Block.getId(state);
                    String key = canonicalKey(state);
                    Integer idx = paletteMap.get(key);
                    if (idx == null) {
                        idx = paletteArr.size();
                        paletteMap.put(key, idx);
                        paletteArr.add(serializeBlockState(level, cursor, state));
                    }
                    blocksArr.add(idx);

                    if (state.hasBlockEntity()) {
                        BlockEntity be = lc.getBlockEntity(cursor);
                        if (be != null) {
                            blockEntitiesObj.add(wx + "," + wy + "," + wz, summarizeBlockEntity(level, be));
                        }
                    }
                }
            }
        }

        // Initialize incremental viewport diff cache for low-TPS auto-sync (isolated per session)
        vp.syncDim = level.dimension().location().toString();
        vp.syncMinX = minX;
        vp.syncMinY = minY;
        vp.syncMinZ = minZ;
        vp.syncSx = sx;
        vp.syncSy = sy;
        vp.syncSz = sz;
        vp.syncStateIds = stateIds;
        vp.syncCursorY = 0;
        vp.lastCenterX = centerX;
        vp.lastCenterY = (minY + maxY) / 2;
        vp.lastCenterZ = centerZ;
        vp.lastRadius = radius;
        vp.hasLastSnapshotCenter = true;

        JsonObject origin = new JsonObject();
        origin.addProperty("x", minX);
        origin.addProperty("y", minY);
        origin.addProperty("z", minZ);

        JsonArray size = new JsonArray();
        size.add(sx);
        size.add(sy);
        size.add(sz);

        JsonObject spawn = new JsonObject();
        spawn.addProperty("x", defCx);
        spawn.addProperty("y", defCy);
        spawn.addProperty("z", defCz);

        JsonObject bounds = new JsonObject();
        bounds.addProperty("minX", minX);
        bounds.addProperty("minY", minY);
        bounds.addProperty("minZ", minZ);
        bounds.addProperty("maxX", maxX);
        bounds.addProperty("maxY", maxY);
        bounds.addProperty("maxZ", maxZ);

        JsonObject snapshot = new JsonObject();
        snapshot.addProperty("dimension", level.dimension().location().toString());
        snapshot.add("origin", origin);
        snapshot.add("size", size);
        snapshot.add("spawn", spawn);
        snapshot.add("bounds", bounds);
        snapshot.add("palette", paletteArr);
        snapshot.add("blocks", blocksArr);
        snapshot.add("blockEntities", blockEntitiesObj);
        snapshot.add("droppedItems", getDroppedItemsJson(level, new AABB(minX, minY, minZ, maxX + 1, maxY + 1, maxZ + 1)));
        snapshot.addProperty("revision", revision);
        return snapshot;
    }

    private AABB defaultIslandBox(ServerLevel level) {
        BlockPos sp = level.getSharedSpawnPos();
        int cx = config.autoDetectSpawn ? sp.getX() : config.islandCenterX;
        int cy = config.autoDetectSpawn ? sp.getY() : config.islandCenterY;
        int cz = config.autoDetectSpawn ? sp.getZ() : config.islandCenterZ;
        int r = config.islandRadius + 4;
        return new AABB(cx - r, Math.max(level.getMinBuildHeight(), cy - 24), cz - r, cx + r + 1, Math.min(level.getMaxBuildHeight(), cy + 32), cz + r + 1);
    }

    private static JsonObject droppedItemJson(ItemEntity e) {
        ItemStack st = e.getItem();
        JsonObject obj = new JsonObject();
        obj.addProperty("entityId", e.getId());
        obj.addProperty("itemId", BuiltInRegistries.ITEM.getKey(st.getItem()).toString());
        obj.addProperty("count", st.getCount());
        obj.addProperty("x", Math.round(e.getX() * 100.0) / 100.0);
        obj.addProperty("y", Math.round(e.getY() * 100.0) / 100.0);
        obj.addProperty("z", Math.round(e.getZ() * 100.0) / 100.0);
        obj.addProperty("age", e.getAge());
        return obj;
    }

    public JsonArray getDroppedItemsJson(ServerLevel level, AABB box) {
        JsonArray arr = new JsonArray();
        List<ItemEntity> list = level.getEntitiesOfClass(ItemEntity.class, box, e -> e.isAlive() && !e.getItem().isEmpty());
        for (ItemEntity e : list) {
            arr.add(droppedItemJson(e));
        }
        return arr;
    }

    private static AABB viewportBox(ViewportState vp) {
        return viewportBox(vp, 8);
    }

    private static AABB viewportBox(ViewportState vp, int pad) {
        return new AABB(
            vp.syncMinX - pad, vp.syncMinY - pad, vp.syncMinZ - pad,
            vp.syncMinX + vp.syncSx + pad, vp.syncMinY + vp.syncSy + pad, vp.syncMinZ + vp.syncSz + pad
        );
    }

    private static AABB unionBox(AABB a, AABB b) {
        return new AABB(
            Math.min(a.minX, b.minX), Math.min(a.minY, b.minY), Math.min(a.minZ, b.minZ),
            Math.max(a.maxX, b.maxX), Math.max(a.maxY, b.maxY), Math.max(a.maxZ, b.maxZ)
        );
    }

    private AABB standingBox(ServerLevel level) {
        Vec3 stand = playerService.isLoggedIn() ? playerService.getStandingPos() : null;
        if (stand == null) return null;
        int radius = Math.max(8, config.islandRadius + 8);
        int minY = Math.max(level.getMinBuildHeight(), (int) Math.floor(stand.y) - 32);
        int maxY = Math.min(level.getMaxBuildHeight(), (int) Math.floor(stand.y) + 40);
        return new AABB(
            stand.x - radius, minY, stand.z - radius,
            stand.x + radius + 1, maxY + 1, stand.z + radius + 1
        );
    }

    public JsonArray getEntitiesJson() {
        return getDroppedItemsJson(activeEntityQueries());
    }

    private static boolean hasSnapshotBounds(ViewportState vp) {
        return vp != null && vp.hasLastSnapshotCenter && vp.syncSx > 0 && vp.syncSy > 0 && vp.syncSz > 0;
    }

    /**
     * Boxes to scan for dropped items: island box, every active viewport, and the standing position.
     * The same set is used from the server tick and from session-bound RPCs, so the periodic
     * broadcast and the post-interaction broadcast always agree (no entity flicker).
     */
    private List<EntityQuery> activeEntityQueries() {
        List<EntityQuery> queries = new ArrayList<>();
        ServerLevel islandLevel = resolveLevel(config.dimension);
        queries.add(new EntityQuery(islandLevel, defaultIslandBox(islandLevel)));

        String sid = playerService.getSessionManager().currentSessionId();
        ViewportState ownVp = sid != null ? viewports.get(sid) : null;
        if (hasSnapshotBounds(ownVp)) ownVp.lastAccessTick = lastTickCounter;
        for (ViewportState vp : viewports.values()) {
            if (!hasSnapshotBounds(vp)) continue;
            queries.add(new EntityQuery(resolveLevel(vp.syncDim), viewportBox(vp)));
        }

        ServerLevel standLevel = playerService.isLoggedIn() ? playerService.resolveStandingLevel() : islandLevel;
        AABB standBox = standingBox(standLevel);
        if (standBox != null) queries.add(new EntityQuery(standLevel, standBox));
        return queries;
    }

    /** Same areas as {@link #activeEntityQueries()} but padded for mobs wandering around the view. */
    private List<EntityQuery> activeMobQueries() {
        List<EntityQuery> queries = new ArrayList<>();
        ServerLevel islandLevel = resolveLevel(config.dimension);
        queries.add(new EntityQuery(islandLevel, defaultIslandBox(islandLevel).inflate(16)));
        for (ViewportState vp : viewports.values()) {
            if (!hasSnapshotBounds(vp)) continue;
            queries.add(new EntityQuery(resolveLevel(vp.syncDim), viewportBox(vp, 16)));
        }
        ServerLevel standLevel = playerService.isLoggedIn() ? playerService.resolveStandingLevel() : islandLevel;
        AABB standBox = standingBox(standLevel);
        if (standBox != null) queries.add(new EntityQuery(standLevel, standBox));
        return queries;
    }

    private Vec3 mobSortReference() {
        String sid = playerService.getSessionManager().currentSessionId();
        ViewportState own = sid != null ? viewports.get(sid) : null;
        if (own != null && own.hasLastSnapshotCenter) {
            return new Vec3(own.lastCenterX + 0.5, own.lastCenterY + 0.5, own.lastCenterZ + 0.5);
        }
        if (playerService.isLoggedIn() && playerService.getStandingPos() != null) {
            return playerService.getStandingPos();
        }
        for (ViewportState vp : viewports.values()) {
            if (vp.hasLastSnapshotCenter) {
                return new Vec3(vp.lastCenterX + 0.5, vp.lastCenterY + 0.5, vp.lastCenterZ + 0.5);
            }
        }
        ServerLevel level = resolveLevel(config.dimension);
        BlockPos sp = level.getSharedSpawnPos();
        return new Vec3(sp.getX() + 0.5, sp.getY() + 0.5, sp.getZ() + 0.5);
    }

    private JsonArray getDroppedItemsJson(List<EntityQuery> queries) {
        Map<ServerLevel, List<AABB>> boxesByLevel = new LinkedHashMap<>();
        for (EntityQuery query : queries) {
            if (query == null || query.level() == null || query.box() == null) continue;
            boxesByLevel.computeIfAbsent(query.level(), k -> new ArrayList<>()).add(query.box());
        }
        JsonArray arr = new JsonArray();
        for (Map.Entry<ServerLevel, List<AABB>> entry : boxesByLevel.entrySet()) {
            ServerLevel level = entry.getKey();
            Set<Integer> seenEntityIds = new HashSet<>();
            for (AABB box : entry.getValue()) {
                List<ItemEntity> list = level.getEntitiesOfClass(ItemEntity.class, box, e -> e.isAlive() && !e.getItem().isEmpty());
                for (ItemEntity e : list) {
                    if (!seenEntityIds.add(e.getId())) continue;
                    arr.add(droppedItemJson(e));
                }
            }
        }
        return arr;
    }

    public JsonArray getMobsJson() {
        List<LivingEntity> list = new ArrayList<>();
        Set<Integer> seenEntityIds = new HashSet<>();
        Map<ServerLevel, List<AABB>> boxesByLevel = new LinkedHashMap<>();
        for (EntityQuery query : activeMobQueries()) {
            if (query == null || query.level() == null || query.box() == null) continue;
            boxesByLevel.computeIfAbsent(query.level(), k -> new ArrayList<>()).add(query.box());
        }
        for (Map.Entry<ServerLevel, List<AABB>> entry : boxesByLevel.entrySet()) {
            ServerLevel level = entry.getKey();
            for (AABB box : entry.getValue()) {
                List<LivingEntity> found = level.getEntitiesOfClass(
                    LivingEntity.class,
                    box,
                    e -> !(e instanceof Player) && e.isAlive() && !e.isRemoved()
                );
                for (LivingEntity e : found) {
                    if (seenEntityIds.add(e.getId())) list.add(e);
                }
            }
        }
        Vec3 ref = mobSortReference();
        if (list.size() > 1) {
            list.sort(Comparator.comparingDouble(e -> e.distanceToSqr(ref.x, ref.y, ref.z)));
        }

        int limit = Math.min(list.size(), 100);
        JsonArray arr = new JsonArray();
        for (int i = 0; i < limit; i++) {
            LivingEntity e = list.get(i);
            JsonObject obj = new JsonObject();
            obj.addProperty("entityId", e.getId());
            obj.addProperty("type", BuiltInRegistries.ENTITY_TYPE.getKey(e.getType()).toString());
            obj.addProperty("name", e.getDisplayName().getString());
            obj.addProperty("x", Math.round(e.getX() * 1000.0) / 1000.0);
            obj.addProperty("y", Math.round(e.getY() * 1000.0) / 1000.0);
            obj.addProperty("z", Math.round(e.getZ() * 1000.0) / 1000.0);
            obj.addProperty("yaw", Math.round(e.getYRot() * 10.0) / 10.0);
            obj.addProperty("headYaw", Math.round(e.getYHeadRot() * 10.0) / 10.0);
            obj.addProperty("pitch", Math.round(e.getXRot() * 10.0) / 10.0);
            obj.addProperty("width", Math.round(e.getBbWidth() * 100.0) / 100.0);
            obj.addProperty("height", Math.round(e.getBbHeight() * 100.0) / 100.0);
            obj.addProperty("hp", Math.round(e.getHealth() * 10.0) / 10.0);
            obj.addProperty("maxHp", Math.round(e.getMaxHealth() * 10.0) / 10.0);
            if (e.isBaby()) {
                obj.addProperty("baby", true);
            }
            if (e instanceof Enemy) {
                obj.addProperty("hostile", true);
            }
            if (e.hurtTime > 0) {
                obj.addProperty("hurtTime", e.hurtTime);
            }
            if (e instanceof Sheep sheep) {
                obj.addProperty("color", sheep.getColor().getTextureDiffuseColor() & 0xFFFFFF);
                obj.addProperty("sheared", sheep.isSheared());
            }
            arr.add(obj);
        }
        return arr;
    }

    public JsonObject attackEntity(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int entityId = params.get("entityId").getAsInt();
        Entity target = level.getEntity(entityId);
        if (target == null || !target.isAlive() || target instanceof Player) {
            throw new IllegalArgumentException("Target entity not found or invalid: " + entityId);
        }
        checkFtbChunkPermission(player, target.blockPosition(), true);

        // Place the executor on the attacker's side of the target so vanilla knockback pushes
        // the mob away from the web player instead of a random direction from the block center.
        Vec3 attackerPos = playerService.isLoggedIn() && playerService.getStandingPos() != null
            ? playerService.getStandingPos() : player.position();
        double kx = attackerPos.x - target.getX();
        double kz = attackerPos.z - target.getZ();
        double klen = Math.hypot(kx, kz);
        if (klen < 1.0E-3) {
            Vec3 look = player.getLookAngle();
            kx = -look.x;
            kz = -look.z;
            klen = Math.hypot(kx, kz);
        }
        if (klen < 1.0E-3) {
            kx = 0.0;
            kz = 1.0;
            klen = 1.0;
        }
        playerService.syncPlayerForAction(player, target.blockPosition());
        player.setPos(target.getX() + (kx / klen), target.getY(), target.getZ() + (kz / klen));
        // Face the target: vanilla knockback direction (sprint hit) and sweep use the attacker's yaw.
        float attackYaw = (float) Math.toDegrees(Math.atan2(kx / klen, -kz / klen));
        player.setYRot(attackYaw);
        player.setYHeadRot(attackYaw);
        player.setYBodyRot(attackYaw);
        player.setXRot(0.0f);
        player.setOnGround(true);
        try {
            player.attack(target);
        } finally {
            playerService.restoreIdleSpectator(player);
        }

        pollEntityUpdates();

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("entityId", entityId);
        out.addProperty("alive", target.isAlive());
        if (target instanceof LivingEntity living) {
            out.addProperty("hp", Math.round(living.getHealth() * 10.0) / 10.0);
            out.addProperty("maxHp", Math.round(living.getMaxHealth() * 10.0) / 10.0);
        } else {
            out.addProperty("hp", 0.0);
            out.addProperty("maxHp", 0.0);
        }
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    public JsonObject interactEntity(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int entityId = params.get("entityId").getAsInt();
        Entity target = level.getEntity(entityId);
        if (target == null || !target.isAlive() || target instanceof Player) {
            throw new IllegalArgumentException("Target entity not found or invalid: " + entityId);
        }
        checkFtbChunkPermission(player, target.blockPosition(), false);

        playerService.syncPlayerForAction(player, target.blockPosition());
        InteractionResult res;
        try {
            res = player.interactOn(target, InteractionHand.MAIN_HAND);
        } finally {
            playerService.restoreIdleSpectator(player);
        }

        pollEntityUpdates();

        JsonObject out = new JsonObject();
        out.addProperty("ok", res.consumesAction());
        out.addProperty("result", res.name());
        out.addProperty("message", "Interacted with " + target.getDisplayName().getString() + " (" + res.name() + ")");
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    public void pollEntityUpdates() {
        pollDropUpdates();
        pollMobUpdates();
    }

    /** Dropped items change rarely; polled at a low frequency. */
    public void pollDropUpdates() {
        if (broadcaster == null) return;
        JsonArray arr = getDroppedItemsJson(activeEntityQueries());
        String sig = arr.toString();
        if (!sig.equals(lastEntitiesSig)) {
            lastEntitiesSig = sig;
            broadcaster.accept("world.entities", arr);
        }
    }

    /** Mobs move every tick; polled frequently so the client can interpolate smoothly. */
    public void pollMobUpdates() {
        if (broadcaster == null) return;
        JsonArray mobs = getMobsJson();
        String mobsSig = mobs.toString();
        if (!mobsSig.equals(lastMobsSig)) {
            lastMobsSig = mobsSig;
            broadcaster.accept("world.mobs", mobs);
        }
    }

    public JsonObject pickupItems(JsonObject params) {
        // Pickup is island-wide: scan the player's current level over the island box, widened by
        // the active session's viewport box so drops near the player outside the island box also work.
        ServerLevel level = activeActionLevel();
        AABB box = defaultIslandBox(level);
        String sid = playerService.getSessionManager().currentSessionId();
        if (sid != null && !SessionManager.DEFAULT_SESSION_ID.equals(sid)) {
            ViewportState vp = viewports.get(sid);
            if (hasSnapshotBounds(vp) && resolveLevel(vp.syncDim) == level) {
                box = unionBox(box, viewportBox(vp));
            }
        }
        ServerPlayer player = playerService.resolvePlayer(level);
        boolean pickupAll = params.has("all") && params.get("all").getAsBoolean();
        int targetId = params.has("entityId") && !params.get("entityId").isJsonNull() ? params.get("entityId").getAsInt() : -1;
        boolean hasCenter = params.has("x") && params.has("y") && params.has("z") && params.has("radius");
        double cx = hasCenter ? params.get("x").getAsDouble() : 0;
        double cy = hasCenter ? params.get("y").getAsDouble() : 0;
        double cz = hasCenter ? params.get("z").getAsDouble() : 0;
        double rSq = hasCenter ? Math.pow(Math.max(1, params.get("radius").getAsDouble()), 2) : 0;
        List<ItemEntity> list = level.getEntitiesOfClass(ItemEntity.class, box, e -> e.isAlive() && !e.getItem().isEmpty());
        // Temporary guests may only collect drops inside the spawn plot (the same area they may edit);
        // drops elsewhere on the island stay untouched for logged-in players.
        boolean guest = !playerService.isLoggedIn();
        int excludedOutsideZone = 0;
        if (guest) {
            int beforeCount = list.size();
            list.removeIf(e -> !playerService.isInGuestBuildZone(level, BlockPos.containing(e.getX(), e.getY(), e.getZ())));
            excludedOutsideZone = beforeCount - list.size();
        }
        JsonArray picked = new JsonArray();
        boolean anyFull = false;
        boolean anyPartial = false;

        for (ItemEntity e : list) {
            if (targetId >= 0) {
                if (e.getId() != targetId) continue;
            } else if (hasCenter) {
                double dx = e.getX() - cx, dy = e.getY() - cy, dz = e.getZ() - cz;
                if (dx * dx + dy * dy + dz * dz > rSq) continue;
            } else if (!pickupAll) {
                continue;
            }
            ItemStack st = e.getItem().copy();
            String itemId = BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
            int want = st.getCount();
            // AE-first pickup: when the bound ME network is powered, insert there first; only the
            // remainder falls through to the player's physical inventory.
            int aeInserted = 0;
            try {
                if (playerService.isAe2PoweredForInventory()) {
                    aeInserted = Math.max(0, Math.min(want, playerService.insertPickedUpIntoAe(player, st)));
                }
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] pickup AE insert failed for {}: {}", itemId, t.toString());
                aeInserted = 0;
            }
            ItemStack leftover = st.copy();
            if (aeInserted > 0) leftover.shrink(aeInserted);
            int before = playerService.countItem(player, itemId);
            // Insert only what actually fits; NEVER discard an entity unless its whole stack went somewhere real.
            if (!leftover.isEmpty()) playerService.insertNoDrop(player.getInventory(), leftover, true);
            int after = playerService.countItem(player, itemId);
            int invInserted = Math.max(0, Math.min(Math.max(0, want - aeInserted), after - before));
            int inserted = aeInserted + invInserted;
            if (inserted > 0) {
                JsonObject pObj = new JsonObject();
                pObj.addProperty("itemId", itemId);
                pObj.addProperty("count", inserted);
                picked.add(pObj);
            }
            if (inserted >= want) {
                e.discard();
            } else {
                anyFull = true;
                if (inserted > 0) anyPartial = true;
                ItemStack keep = e.getItem().copy();
                keep.setCount(want - inserted);
                e.setItem(keep);
                e.setPickUpDelay(10);
            }
            if (targetId >= 0) break;
        }

        if (!picked.isEmpty()) {
            try { playerService.saveCurrentAccountInventory(); } catch (Throwable ignored) {}
        }

        JsonArray remaining = getDroppedItemsJson(level, box);
        lastEntitiesSig = remaining.toString();
        JsonObject state = playerService.getPlayerStateJson();
        if (broadcaster != null) {
            broadcaster.accept("world.entities", remaining);
            broadcaster.accept("player.updated", state);
        }

        JsonObject out = new JsonObject();
        out.add("picked", picked);
        out.add("remaining", remaining);
        out.add("player", state);
        if (anyFull) {
            out.addProperty("inventoryFull", true);
            out.addProperty("message", anyPartial
                ? "背包已满，部分掉落物未能拾取，请先腾出空间"
                : "背包已满，无法拾取掉落物，请先腾出空间");
        } else if (guest && picked.isEmpty() && excludedOutsideZone > 0) {
            out.addProperty("message", "临时访客仅可拾取出生点领地内的掉落物，其他区域请先登录皮肤站账号");
        }
        return out;
    }

    private boolean isFtbChunkProtected(ServerPlayer player, BlockPos pos, boolean isEdit) {
        if (chunksAdapter != null) {
            return chunksAdapter.checkBlockModifyPermission(player.serverLevel(), pos, isEdit) != null;
        }
        return false;
    }

    private void checkFtbChunkPermission(ServerPlayer player, BlockPos pos, boolean isEdit) {
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(player.serverLevel(), pos, isEdit);
            if (deny != null) {
                throw new SecurityException(deny);
            }
        }
    }

    private ServerLevel activeActionLevel() {
        return playerService.isLoggedIn() ? playerService.resolveStandingLevel() : resolveLevel(config.dimension);
    }

    public ServerLevel getActiveLevel() {
        return activeActionLevel();
    }

    public int getLastCenterX() {
        ViewportState vp = currentViewport(false);
        if (vp != null && vp.hasLastSnapshotCenter) return vp.lastCenterX;
        Vec3 standPos = playerService.isLoggedIn() ? playerService.getStandingPos() : null;
        if (standPos != null) return (int) Math.floor(standPos.x);
        return config.autoDetectSpawn ? activeActionLevel().getSharedSpawnPos().getX() : config.islandCenterX;
    }

    public int getLastCenterY() {
        ViewportState vp = currentViewport(false);
        if (vp != null && vp.hasLastSnapshotCenter) return vp.lastCenterY;
        Vec3 standPos = playerService.isLoggedIn() ? playerService.getStandingPos() : null;
        if (standPos != null) return (int) Math.floor(standPos.y);
        return config.autoDetectSpawn ? activeActionLevel().getSharedSpawnPos().getY() : config.islandCenterY;
    }

    public int getLastCenterZ() {
        ViewportState vp = currentViewport(false);
        if (vp != null && vp.hasLastSnapshotCenter) return vp.lastCenterZ;
        Vec3 standPos = playerService.isLoggedIn() ? playerService.getStandingPos() : null;
        if (standPos != null) return (int) Math.floor(standPos.z);
        return config.autoDetectSpawn ? activeActionLevel().getSharedSpawnPos().getZ() : config.islandCenterZ;
    }

    public JsonObject teleportTo(JsonObject params) {
        ServerLevel level = activeActionLevel();
        // Map teleport drives the free camera; leave entity control first so the body stays put.
        if (playerService.isControlling()) playerService.exitControl();
        double x = params.get("x").getAsDouble();
        double z = params.get("z").getAsDouble();
        double y;
        ViewportState vp = currentViewport(true);
        if (params.has("y") && !params.get("y").isJsonNull()) {
            y = params.get("y").getAsDouble();
        } else {
            int blockX = (int) Math.floor(x);
            int blockZ = (int) Math.floor(z);
            LevelChunk chunk = level.getChunkSource().getChunkNow(blockX >> 4, blockZ >> 4);
            if (chunk != null) {
                int minBuild = level.getMinBuildHeight();
                int maxBuild = level.getMaxBuildHeight() - 1;
                int topY = chunk.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, blockX & 15, blockZ & 15);
                int scanY = Math.min(topY, maxBuild);
                int foundSolid = minBuild - 1;
                BlockPos.MutableBlockPos cursor = new BlockPos.MutableBlockPos();
                while (scanY >= minBuild) {
                    cursor.set(blockX, scanY, blockZ);
                    if (!chunk.getBlockState(cursor).isAir()) {
                        foundSolid = scanY;
                        break;
                    }
                    scanY--;
                }
                y = foundSolid >= minBuild ? (foundSolid + 1.0) : 65.0;
            } else {
                y = vp.hasLastSnapshotCenter ? vp.lastCenterY : 65.0;
            }
        }

        // The Web camera is a free virtual viewpoint: map jumps/camera movement never require TP/OP
        // permission and never move the real player body. Only real commands (/tp, /home, /sky home)
        // go through the server command permission system and trigger body+camera teleport.
        playerService.updateStandingPos(new Vec3(x, y, z), level.dimension().location().toString());
        if (playerService.isLoggedIn()) {
            playerService.restoreIdleSpectator(playerService.resolvePlayer(level));
        }
        vp.lastCenterX = (int) Math.floor(x);
        vp.lastCenterY = (int) Math.floor(y);
        vp.lastCenterZ = (int) Math.floor(z);
        vp.hasLastSnapshotCenter = true;

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("x", x);
        out.addProperty("y", y);
        out.addProperty("z", z);
        return out;
    }

    public JsonObject placeBlock(JsonObject params) {
        long tStart = System.nanoTime();
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        checkFtbChunkPermission(player, pos, true);

        String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
            ? params.get("itemId").getAsString()
            : playerService.getSelectedItemId(player);

        if (itemId == null || itemId.isBlank()) {
            throw new IllegalArgumentException("No item selected to place");
        }
        ResourceLocation rl = ResourceLocation.tryParse(itemId);
        if (rl == null) throw new IllegalArgumentException("Invalid item id: " + itemId);
        Item item = BuiltInRegistries.ITEM.get(rl);
        if (isCreateBeltConnector(item)) {
            String faceStr = params.has("face") && !params.get("face").isJsonNull()
                ? params.get("face").getAsString() : "up";
            Direction hitFace = Direction.byName(faceStr);
            if (hitFace == null) hitFace = Direction.UP;
            BlockPos clickedPos = pos.relative(hitFace.getOpposite());
            if (level.getBlockState(clickedPos).isAir()) clickedPos = pos;
            checkFtbChunkPermission(player, clickedPos, true);
            BlockHitResult hit = buildBlockHit(params, clickedPos, hitFace);
            boolean shiftDown = params.has("shift") && !params.get("shift").isJsonNull() && params.get("shift").getAsBoolean();
            return handleCreateBeltConnector(level, player, clickedPos, hitFace, hit, shiftDown, true);
        }
        // 1. Place non-BlockItem placeables (e.g. AE2 PartItem cables/panels/buses/facades) via native UseOnContext
        if (!(item instanceof BlockItem blockItem)) {
            String faceStr = params.has("face") && !params.get("face").isJsonNull()
                ? params.get("face").getAsString() : "up";
            Direction hitFace = Direction.byName(faceStr);
            if (hitFace == null) hitFace = Direction.UP;
            BlockPos clickedPos = pos.relative(hitFace.getOpposite());
            if (level.getBlockState(clickedPos).isAir()) {
                clickedPos = pos;
            }
            checkFtbChunkPermission(player, clickedPos, true);

            ItemStack toUse = null;
            int foundSlot = -1;
            if (!playerService.isUnlimitedBuilding()) {
                for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                    ItemStack st = playerService.getInventoryItem(player, i);
                    if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                        foundSlot = i;
                        toUse = st;
                        break;
                    }
                }
                if (toUse == null) {
                    throw new IllegalStateException("Insufficient item in inventory: " + itemId);
                }
            } else {
                toUse = new ItemStack(item, 1);
            }

            playerService.syncPlayerForAction(player, pos);
            ItemStack prevMain = player.getMainHandItem().copy();
            Map<BlockPos, String> before = captureNeighborhood(level, List.of(pos, clickedPos), 1);
            try {
                player.setItemInHand(InteractionHand.MAIN_HAND, toUse);
                BlockHitResult hit = new BlockHitResult(Vec3.atCenterOf(clickedPos).relative(hitFace, 0.5), hitFace, clickedPos, false);
                int beforeCount = toUse.getCount();
                LAST_AE2_PLACE_DIAG.remove();
                InteractionResult useRes = usePlacementItemOn(item, level, player, toUse, hit);
                if (!useRes.consumesAction() && !clickedPos.equals(pos)) {
                    BlockHitResult hit2 = new BlockHitResult(Vec3.atCenterOf(pos), hitFace, pos, false);
                    useRes = usePlacementItemOn(item, level, player, toUse, hit2);
                }
                if (!useRes.consumesAction()) {
                    String diag = LAST_AE2_PLACE_DIAG.get();
                    LAST_AE2_PLACE_DIAG.remove();
                    throw new IllegalStateException("无法在此处放置物品: " + itemId + " (" + useRes.name()
                        + (diag != null && !diag.isEmpty() ? "; " + diag : "") + ")");
                }
                LAST_AE2_PLACE_DIAG.remove();
                if (!playerService.isUnlimitedBuilding() && foundSlot >= 0) {
                    if (toUse.getCount() == beforeCount) {
                        toUse.shrink(1);
                    }
                    playerService.setInventoryItem(player, foundSlot, toUse.isEmpty() ? ItemStack.EMPTY : toUse);
                }
                emitNeighborhoodDelta(level, before);
                addHotZone(pos, 6);
                addHotZone(clickedPos, 6);
            } finally {
                // Restore the original main-hand stack unless the consumed stack WAS the selected hotbar slot.
                if (playerService.isUnlimitedBuilding() || foundSlot < 0 || foundSlot != player.getInventory().selected) {
                    player.setItemInHand(InteractionHand.MAIN_HAND, prevMain);
                }
                playerService.restoreIdleSpectator(player);
            }
            JsonObject out = new JsonObject();
            out.add("state", serializeBlockState(level, pos, level.getBlockState(pos)));
            out.add("player", playerService.getPlayerStateJson());
            out.addProperty("chunkTicking", level.shouldTickBlocksAt(pos));
            out.addProperty("revision", revision);
            long placeMs = (System.nanoTime() - tStart) / 1_000_000L;
            if (placeMs >= 50) {
                WebModpacksBridgeMod.LOGGER.info("[Perf] world.place(non-block) took {}ms item={} pos=[{}, {}, {}]", placeMs, itemId, x, y, z);
            }
            return out;
        }
        playerService.syncPlayerForAction(player, pos);
        String faceStr = params.has("face") && !params.get("face").isJsonNull()
            ? params.get("face").getAsString() : null;
        String facingStr = params.has("facing") && !params.get("facing").isJsonNull()
            ? params.get("facing").getAsString() : null;
        boolean explicitFacing = params.has("explicitFacing") && !params.get("explicitFacing").isJsonNull()
            && params.get("explicitFacing").getAsBoolean();
        Direction hitFace = faceStr != null ? Direction.byName(faceStr) : null;
        if (hitFace == null) hitFace = Direction.UP;
        Direction targetDir = facingStr != null ? Direction.byName(facingStr) : null;

        BlockPos clickedPos = pos.relative(hitFace.getOpposite());
        if (level.getBlockState(clickedPos).isAir()) clickedPos = pos;

        ItemStack placeStack;
        int foundSlot = -1;
        if (playerService.isUnlimitedBuilding()) {
            placeStack = new ItemStack(blockItem, 1);
        } else {
            var inv = player.getInventory();
            ItemStack found = null;
            int selected = inv.selected;
            if (!inv.getItem(selected).isEmpty()
                && BuiltInRegistries.ITEM.getKey(inv.getItem(selected).getItem()).toString().equals(itemId)) {
                found = inv.getItem(selected);
                foundSlot = selected;
            } else {
                for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                    ItemStack st = playerService.getInventoryItem(player, i);
                    if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                        found = st;
                        foundSlot = i;
                        break;
                    }
                }
            }
            if (found == null) throw new IllegalStateException("Insufficient item in inventory: " + itemId);
            placeStack = found;
        }

        int countBefore = placeStack.getCount();
        BlockPos resultPos = pos;
        Map<BlockPos, String> before = captureNeighborhood(level, List.of(pos, clickedPos), 1);
        float prevYRot = player.getYRot();
        float prevXRot = player.getXRot();
        float prevYHeadRot = player.getYHeadRot();

        try {
            if (targetDir != null) {
                if (targetDir.getAxis().isHorizontal()) {
                    float yaw = targetDir.toYRot();
                    player.setYRot(yaw);
                    player.setXRot(0.0f);
                    player.setYHeadRot(yaw);
                } else if (targetDir == Direction.UP) {
                    // Looking down so getNearestLookingDirection() is DOWN and opposite is UP
                    player.setXRot(90.0f);
                } else if (targetDir == Direction.DOWN) {
                    // Looking up so getNearestLookingDirection() is UP and opposite is DOWN
                    player.setXRot(-90.0f);
                }
            }

            BlockHitResult hit = new BlockHitResult(Vec3.atCenterOf(clickedPos).relative(hitFace, 0.5), hitFace, clickedPos, false);
            BlockPlaceContext context = new BlockPlaceContext(player, InteractionHand.MAIN_HAND, placeStack, hit);
            BlockPos placementPos = context.getClickedPos();
            InteractionResult placedResult = blockItem.place(context);
            if (placedResult.consumesAction()) {
                if (!playerService.isUnlimitedBuilding() && countBefore > 0 && placeStack.getCount() == countBefore) {
                    placeStack.shrink(1);
                }
                resultPos = placementPos;
                if (explicitFacing && targetDir != null) {
                    BlockState actual = level.getBlockState(resultPos);
                    BlockState adjusted = actual;
                    if (adjusted.hasProperty(BlockStateProperties.FACING) && adjusted.getValue(BlockStateProperties.FACING) != targetDir) {
                        adjusted = adjusted.setValue(BlockStateProperties.FACING, targetDir);
                    } else if (adjusted.hasProperty(BlockStateProperties.HORIZONTAL_FACING)
                        && targetDir.getAxis().isHorizontal()
                        && adjusted.getValue(BlockStateProperties.HORIZONTAL_FACING) != targetDir) {
                        adjusted = adjusted.setValue(BlockStateProperties.HORIZONTAL_FACING, targetDir);
                    } else if (adjusted.hasProperty(BlockStateProperties.AXIS)
                        && adjusted.getValue(BlockStateProperties.AXIS) != targetDir.getAxis()) {
                        adjusted = adjusted.setValue(BlockStateProperties.AXIS, targetDir.getAxis());
                    } else if (adjusted.hasProperty(BlockStateProperties.SLAB_TYPE)
                        && (targetDir == Direction.UP || targetDir == Direction.DOWN)
                        && adjusted.getValue(BlockStateProperties.SLAB_TYPE) != SlabType.DOUBLE) {
                        adjusted = adjusted.setValue(
                            BlockStateProperties.SLAB_TYPE,
                            targetDir == Direction.UP ? SlabType.TOP : SlabType.BOTTOM
                        );
                    }
                    if (adjusted != actual) {
                        level.setBlock(resultPos, adjusted, 3);
                    }
                }
            } else {
                // Fallback to manual state placement only when vanilla BlockItem.place refuses the context.
                BlockState existing = level.getBlockState(pos);
                BlockState placed = blockItem.getBlock().defaultBlockState();
                if (targetDir != null) {
                    if (placed.hasProperty(BlockStateProperties.HORIZONTAL_FACING) && targetDir.getAxis().isHorizontal()) {
                        placed = placed.setValue(BlockStateProperties.HORIZONTAL_FACING, targetDir);
                    }
                    if (placed.hasProperty(BlockStateProperties.FACING)) {
                        placed = placed.setValue(BlockStateProperties.FACING, targetDir);
                    }
                    if (placed.hasProperty(BlockStateProperties.AXIS)) {
                        placed = placed.setValue(BlockStateProperties.AXIS, targetDir.getAxis());
                    }
                    if (placed.hasProperty(BlockStateProperties.SLAB_TYPE)) {
                        placed = placed.setValue(
                            BlockStateProperties.SLAB_TYPE,
                            (targetDir == Direction.UP || hitFace == Direction.DOWN) ? SlabType.TOP : SlabType.BOTTOM
                        );
                    }
                } else if (placed.hasProperty(BlockStateProperties.SLAB_TYPE)) {
                    placed = placed.setValue(
                        BlockStateProperties.SLAB_TYPE,
                        hitFace == Direction.DOWN ? SlabType.TOP : SlabType.BOTTOM
                    );
                }
                if (existing.getFluidState().isSource() && placed.hasProperty(BlockStateProperties.WATERLOGGED)) {
                    placed = placed.setValue(BlockStateProperties.WATERLOGGED, true);
                }
                level.setBlockAndUpdate(pos, placed);
                placed.getBlock().setPlacedBy(level, pos, placed, player, new ItemStack(blockItem));
                if (!playerService.isUnlimitedBuilding() && countBefore > 0 && placeStack.getCount() == countBefore) {
                    placeStack.shrink(1);
                }
                resultPos = pos;
            }
            if (!playerService.isUnlimitedBuilding() && foundSlot >= 0) {
                playerService.setInventoryItem(player, foundSlot, placeStack.isEmpty() ? ItemStack.EMPTY : placeStack);
            }
            emitNeighborhoodDelta(level, before);
            addHotZone(resultPos, 6);
            addHotZone(pos, 6);
            addHotZone(clickedPos, 6);
        } finally {
            player.setYRot(prevYRot);
            player.setXRot(prevXRot);
            player.setYHeadRot(prevYHeadRot);
            playerService.restoreIdleSpectator(player);
        }

        JsonObject out = new JsonObject();
        out.add("state", serializeBlockState(level, resultPos, level.getBlockState(resultPos)));
        out.add("player", playerService.getPlayerStateJson());
        out.addProperty("chunkTicking", level.shouldTickBlocksAt(resultPos));
        out.addProperty("revision", revision);
        long placeMs = (System.nanoTime() - tStart) / 1_000_000L;
        if (placeMs >= 50) {
            WebModpacksBridgeMod.LOGGER.info("[Perf] world.place took {}ms item={} pos=[{}, {}, {}]", placeMs, itemId, x, y, z);
        }
        return out;
    }

    public boolean isUltimineAvailable() {
        try {
            Class.forName("dev.ftb.mods.ftbultimine.FTBUltimine");
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private Object getUltiminePlayerData(ServerPlayer player) {
        try {
            Class<?> cls = Class.forName("dev.ftb.mods.ftbultimine.FTBUltimine");
            Object inst = cls.getMethod("getInstance").invoke(null);
            if (inst == null) return null;
            return cls.getMethod("getOrCreatePlayerData", Player.class).invoke(inst, player);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private String readUltimineShapeName(Object data) {
        if (data == null) return "shapeless";
        try {
            Object shape = data.getClass().getMethod("getCurrentShape").invoke(data);
            if (shape == null) return "shapeless";
            try {
                Method m = shape.getClass().getMethod("getName");
                Object n = m.invoke(shape);
                if (n != null) return n.toString();
            } catch (NoSuchMethodException ignored) {}
            return shape.getClass().getSimpleName();
        } catch (Throwable ignored) {
            return "shapeless";
        }
    }

    private List<BlockPos> fallbackBfsPositions(ServerLevel level, BlockPos origin, int limit) {
        Block targetBlock = level.getBlockState(origin).getBlock();
        List<BlockPos> result = new ArrayList<>();
        Set<BlockPos> visited = new HashSet<>();
        Deque<BlockPos> queue = new ArrayDeque<>();
        queue.add(origin);
        visited.add(origin);
        while (!queue.isEmpty() && result.size() < limit) {
            BlockPos cur = queue.poll();
            if (!level.getBlockState(cur).is(targetBlock)) continue;
            result.add(cur);
            for (int dx = -1; dx <= 1; dx++) {
                for (int dy = -1; dy <= 1; dy++) {
                    for (int dz = -1; dz <= 1; dz++) {
                        if (dx == 0 && dy == 0 && dz == 0) continue;
                        BlockPos next = cur.offset(dx, dy, dz);
                        if (visited.add(next) && level.getBlockState(next).is(targetBlock)) {
                            queue.add(next);
                        }
                    }
                }
            }
        }
        return result;
    }

    @SuppressWarnings("unchecked")
    private List<BlockPos> getUltiminePositions(ServerLevel level, ServerPlayer player, BlockPos origin, Direction face) {
        if (level.getBlockState(origin).isAir()) return List.of(origin);
        List<BlockPos> positions = new ArrayList<>();
        Object data = getUltiminePlayerData(player);
        if (data != null) {
            try {
                Method update = data.getClass().getMethod("updateBlocks", ServerPlayer.class, BlockPos.class, Direction.class, boolean.class, int.class);
                update.invoke(data, player, origin, face, false, 64);
                Method cached = data.getClass().getMethod("cachedPositions");
                Collection<BlockPos> col = (Collection<BlockPos>) cached.invoke(data);
                if (col != null) {
                    for (BlockPos p : col) {
                        if (p != null && !level.getBlockState(p).isAir()) {
                            positions.add(p.immutable());
                        }
                    }
                }
            } catch (Throwable ignored) {
                positions.clear();
            }
        }
        if (positions.isEmpty()) {
            positions = fallbackBfsPositions(level, origin, 64);
        }
        if (!positions.contains(origin)) {
            positions.add(0, origin);
        } else {
            positions.remove(origin);
            positions.add(0, origin);
        }
        return positions;
    }

    public JsonObject previewUltimine(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        String faceStr = params.has("face") && !params.get("face").isJsonNull() ? params.get("face").getAsString() : "up";
        Direction face = Direction.byName(faceStr);
        if (face == null) face = Direction.UP;

        playerService.syncPlayerForAction(player, pos);
        Object data = getUltiminePlayerData(player);
        List<BlockPos> list = getUltiminePositions(level, player, pos, face);

        JsonArray arr = new JsonArray();
        for (BlockPos p : list) {
            JsonObject o = new JsonObject();
            o.addProperty("x", p.getX());
            o.addProperty("y", p.getY());
            o.addProperty("z", p.getZ());
            arr.add(o);
        }
        JsonObject out = new JsonObject();
        out.addProperty("available", isUltimineAvailable());
        out.addProperty("shape", readUltimineShapeName(data));
        out.add("positions", arr);
        return out;
    }

    public JsonObject cycleUltimineShape(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        boolean reverse = params.has("reverse") && params.get("reverse").getAsBoolean();
        Object data = getUltiminePlayerData(player);
        if (data != null) {
            try {
                data.getClass().getMethod("cycleShape", boolean.class).invoke(data, reverse);
            } catch (Throwable ignored) {}
        }
        JsonObject out = new JsonObject();
        out.addProperty("available", isUltimineAvailable());
        out.addProperty("shape", readUltimineShapeName(data));
        return out;
    }

    private static final class DropCollectStats {
        int entities;
        int movedStacks;
        int movedItems;
        int leftoverEntities;
        int leftoverItems;
        int mismatches;
        final List<String> movedSummary = new ArrayList<>();

        void noteMoved(String itemId, int count) {
            if (count > 0 && movedSummary.size() < 24) movedSummary.add(itemId + " x" + count);
        }
    }

    /** Unified web backpack (main inventory + ender chest): reads slot i. */
    private static ItemStack unifiedStack(Inventory inv, int i) {
        if (i < PlayerContextService.MAIN_INVENTORY_SLOTS) return inv.getItem(i);
        if (inv.player instanceof ServerPlayer sp && inv == sp.getInventory()) {
            int e = i - PlayerContextService.MAIN_INVENTORY_SLOTS;
            var ender = sp.getEnderChestInventory();
            if (ender != null && e >= 0 && e < ender.getContainerSize()) return ender.getItem(e);
        }
        return ItemStack.EMPTY;
    }

    private static int countAllItems(Inventory inv) {
        int total = 0;
        for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) total += unifiedStack(inv, i).getCount();
        return total;
    }

    private static int countMatchingItems(Inventory inv, ItemStack prototype) {
        int total = 0;
        for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
            ItemStack st = unifiedStack(inv, i);
            if (!st.isEmpty() && ItemStack.isSameItemSameComponents(st, prototype)) total += st.getCount();
        }
        return total;
    }

    /**
     * Inserts newly spawned drop entities inside {@code box} into the player's inventory and verifies,
     * by counting the matching inventory contents before/after, that every item removed from an entity
     * really landed in the inventory. An entity is only discarded when its whole stack was verifiably
     * inserted; anything unverified stays (or is put back) on the entity in the world so drops cannot vanish.
     */
    private void collectNewDrops(ServerLevel level, AABB box, Set<Integer> preExistingIds, ServerPlayer player, DropCollectStats stats) {
        Inventory inv = player.getInventory();
        List<ItemEntity> found = level.getEntitiesOfClass(ItemEntity.class, box, ent -> ent.isAlive() && !ent.getItem().isEmpty());
        for (ItemEntity e : found) {
            if (preExistingIds.contains(e.getId())) continue;
            ItemStack original = e.getItem();
            if (original.isEmpty()) continue;
            int want = original.getCount();
            String itemId = BuiltInRegistries.ITEM.getKey(original.getItem()).toString();
            int aeInserted = 0;
            try {
                if (playerService.isAe2PoweredForInventory()) {
                    aeInserted = Math.max(0, Math.min(want, playerService.insertPickedUpIntoAe(player, original)));
                }
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[Ultimine] AE insert threw for {} x{}: {}", itemId, want, t.toString());
                aeInserted = 0;
            }
            ItemStack stack = original.copy();
            if (aeInserted > 0) stack.shrink(aeInserted);
            int invCountBefore = countMatchingItems(inv, original);
            if (!stack.isEmpty()) {
                try {
                    playerService.insertNoDrop(inv, stack, true);
                } catch (Throwable t) {
                    WebModpacksBridgeMod.LOGGER.warn("[Ultimine] insertNoDrop threw for {} x{}: {}", itemId, want, t.toString());
                }
            }
            int remainingInStack = stack.isEmpty() ? 0 : stack.getCount();
            int consumed = Math.max(0, want - remainingInStack);
            int verified = aeInserted + countMatchingItems(inv, original) - invCountBefore;
            stats.entities++;
            if (verified < consumed) {
                // The inventory did not verifiably gain everything removed from the stack: put the unverified amount back on the entity.
                int lost = consumed - verified;
                ItemStack keep = stack.isEmpty() ? original.copy() : stack.copy();
                keep.setCount(Math.max(1, Math.min(want, remainingInStack + lost)));
                e.setItem(keep);
                e.setPickUpDelay(10);
                stats.mismatches++;
                stats.leftoverEntities++;
                stats.leftoverItems += keep.getCount();
                WebModpacksBridgeMod.LOGGER.warn(
                    "[Ultimine] drop verification mismatch for {}: want={} consumed={} verified={} -> kept {} in world at [{}, {}, {}]",
                    itemId, want, consumed, verified, keep.getCount(), e.getBlockX(), e.getBlockY(), e.getBlockZ()
                );
            } else if (remainingInStack <= 0) {
                e.discard();
                stats.movedStacks++;
                stats.movedItems += verified;
                stats.noteMoved(itemId, verified);
            } else {
                e.setItem(stack.copy());
                e.setPickUpDelay(10);
                stats.movedStacks++;
                stats.movedItems += verified;
                stats.noteMoved(itemId, verified);
                stats.leftoverEntities++;
                stats.leftoverItems += remainingInStack;
                WebModpacksBridgeMod.LOGGER.info(
                    "[Ultimine] inventory full: kept {} x{} in world at [{}, {}, {}]",
                    itemId, remainingInStack, e.getBlockX(), e.getBlockY(), e.getBlockZ()
                );
            }
        }
    }

    public JsonObject breakBlock(JsonObject params) {
        long tStart = System.nanoTime();
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        BlockState state = level.getBlockState(pos);
        if (state.isAir()) {
            throw new IllegalArgumentException("Target block is already air");
        }
        checkFtbChunkPermission(player, pos, true);
        String faceStr = params.has("face") && !params.get("face").isJsonNull() ? params.get("face").getAsString() : "up";
        Direction hitFace = Direction.byName(faceStr);
        if (hitFace == null) hitFace = Direction.UP;
        boolean ultimine = params.has("ultimine") && params.get("ultimine").getAsBoolean();

        playerService.syncPlayerForAction(player, pos);
        long tPrepStart = System.nanoTime();
        List<BlockPos> rawTargets = ultimine ? getUltiminePositions(level, player, pos, hitFace) : List.of(pos);
        List<BlockPos> targets = new ArrayList<>();
        for (BlockPos tp : rawTargets) {
            if (!isFtbChunkProtected(player, tp, true)) targets.add(tp);
        }
        if (targets.isEmpty()) targets.add(pos);
        Map<BlockPos, String> before = captureNeighborhood(level, targets, 1);

        boolean hadTool = !player.getMainHandItem().isEmpty() && player.getMainHandItem().isDamageableItem();
        Object data = ultimine ? getUltiminePlayerData(player) : null;
        Method setPressedMethod = null;
        List<BlockPos> broken = new ArrayList<>();

        // Ultimine (survival): collect each target's drops right after it is destroyed. A snapshot of the
        // ids already lying in the area lets us tell freshly spawned drops apart from pre-existing ones.
        boolean collectDrops = ultimine && !playerService.isUnlimitedBuilding();
        AABB collectBox = null;
        Set<Integer> existingDropIds = null;
        DropCollectStats collectStats = null;
        int invItemsBefore = 0;
        if (collectDrops) {
            int minX = pos.getX(), minY = pos.getY(), minZ = pos.getZ();
            int maxX = minX, maxY = minY, maxZ = minZ;
            for (BlockPos tp : targets) {
                if (tp.getX() < minX) minX = tp.getX();
                if (tp.getY() < minY) minY = tp.getY();
                if (tp.getZ() < minZ) minZ = tp.getZ();
                if (tp.getX() > maxX) maxX = tp.getX();
                if (tp.getY() > maxY) maxY = tp.getY();
                if (tp.getZ() > maxZ) maxZ = tp.getZ();
            }
            collectBox = new AABB(minX - 3.0, minY - 3.0, minZ - 3.0, maxX + 4.0, maxY + 4.0, maxZ + 4.0);
            existingDropIds = new HashSet<>();
            for (ItemEntity e : level.getEntitiesOfClass(ItemEntity.class, collectBox, ItemEntity::isAlive)) {
                existingDropIds.add(e.getId());
            }
            collectStats = new DropCollectStats();
            invItemsBefore = countAllItems(player.getInventory());
        }
        long tPrepEnd = System.nanoTime();

        try {
            if (data != null) {
                try {
                    setPressedMethod = data.getClass().getMethod("setPressed", boolean.class);
                    setPressedMethod.invoke(data, true);
                } catch (Throwable ignored) {
                    setPressedMethod = null;
                }
            }
            for (int i = 0; i < targets.size(); i++) {
                BlockPos targetPos = targets.get(i);
                if (level.getBlockState(targetPos).isAir()) continue;
                if (i > 0 && !playerService.isUnlimitedBuilding() && hadTool && player.getMainHandItem().isEmpty()) {
                    break;
                }
                if (player.gameMode.destroyBlock(targetPos)) {
                    broken.add(targetPos);
                } else if (level.getBlockState(targetPos).isAir()) {
                    // A break-event handler removed the block during the attempt.
                    broken.add(targetPos);
                } else {
                    BlockState curState = level.getBlockState(targetPos);
                    if (!curState.isAir() && curState.getDestroySpeed(level, targetPos) >= 0) {
                        if (level.destroyBlock(targetPos, !playerService.isUnlimitedBuilding(), player)) {
                            broken.add(targetPos);
                        }
                    }
                }
                if (collectDrops) {
                    try {
                        collectNewDrops(level, new AABB(targetPos).inflate(2.0), existingDropIds, player, collectStats);
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn("[Ultimine] per-target drop collection failed at {}: {}", targetPos, t.toString());
                    }
                }
            }
            if (broken.isEmpty() && !level.getBlockState(pos).isAir()) {
                throw new IllegalStateException("无法破坏该方块（可能被权限/保护拦截或为不可破坏方块）");
            }
            if (collectDrops) {
                try {
                    // Final sweep: catches drops spawned outside a per-target box (e.g. attached blocks that popped off).
                    collectNewDrops(level, collectBox, existingDropIds, player, collectStats);
                } catch (Throwable t) {
                    WebModpacksBridgeMod.LOGGER.warn("[Ultimine] final drop sweep failed: {}", t.toString());
                }
            }
        } finally {
            if (data != null && setPressedMethod != null) {
                try {
                    setPressedMethod.invoke(data, false);
                } catch (Throwable ignored) {}
            }
            playerService.restoreIdleSpectator(player);
            if (collectDrops && collectStats != null && collectStats.entities > 0) {
                try {
                    playerService.saveCurrentAccountInventory();
                } catch (Throwable t) {
                    WebModpacksBridgeMod.LOGGER.warn("[Ultimine] inventory save failed: {}", t.toString());
                }
            }
        }
        long tDestroyEnd = System.nanoTime();

        if (collectDrops) {
            int invItemsAfter = countAllItems(player.getInventory());
            WebModpacksBridgeMod.LOGGER.info(
                "[Ultimine] targets={} broken={} newDropEntities={} movedStacks={} movedItems={} invItemsBefore={} invItemsAfter={} leftoverEntities={} leftoverItems={} mismatches={} stacks=[{}] tookMs={}",
                targets.size(), broken.size(), collectStats.entities, collectStats.movedStacks, collectStats.movedItems,
                invItemsBefore, invItemsAfter, collectStats.leftoverEntities, collectStats.leftoverItems, collectStats.mismatches,
                String.join(", ", collectStats.movedSummary), (System.nanoTime() - tStart) / 1_000_000L
            );
        }

        // Built once from the same executor FakePlayer/inventory that just received the drops.
        JsonObject playerState = playerService.getPlayerStateJson();
        if (collectDrops && broadcaster != null) {
            try {
                broadcaster.accept("player.updated", playerState);
            } catch (Throwable ignored) {}
        }
        emitNeighborhoodDelta(level, before);
        addHotZone(pos, 6);
        // Entity/mob polling is periodic in the server tick (drops every 1s, mobs every 0.1s); running it
        // inline here made every break wait on island-wide entity scans, so it is deliberately not called.
        try {
            playerService.saveCurrentAccountInventory();
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[Perf] inventory save failed after break: {}", t.toString());
        }
        long tEnd = System.nanoTime();

        JsonArray brokenArr = new JsonArray();
        for (BlockPos bp : broken) {
            JsonObject o = new JsonObject();
            o.addProperty("x", bp.getX());
            o.addProperty("y", bp.getY());
            o.addProperty("z", bp.getZ());
            brokenArr.add(o);
        }

        JsonObject out = new JsonObject();
        out.add("state", serializeBlockState(level, pos, level.getBlockState(pos)));
        out.add("player", playerState);
        out.add("brokenPositions", brokenArr);
        out.addProperty("revision", revision);
        long totalMs = (tEnd - tStart) / 1_000_000L;
        if (totalMs >= 50) {
            WebModpacksBridgeMod.LOGGER.info(
                "[Perf] world.break{} took {}ms (prep={}ms destroy+collect={}ms state+delta+save={}ms) targets={} broken={}",
                ultimine ? "(ultimine)" : "", totalMs,
                (tPrepEnd - tPrepStart) / 1_000_000L, (tDestroyEnd - tPrepEnd) / 1_000_000L, (tEnd - tDestroyEnd) / 1_000_000L,
                targets.size(), broken.size()
            );
        }
        return out;
    }

    public JsonObject useBlock(JsonObject params) {
        long tStart = System.nanoTime();
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        if (containerService != null) {
            BlockPos mainPos = containerService.resolveMainPos(level, pos);
            if (!mainPos.equals(pos)) {
                pos = mainPos;
                x = pos.getX();
                y = pos.getY();
                z = pos.getZ();
            }
        }
        checkFtbChunkPermission(player, pos, true);
        BlockState state = level.getBlockState(pos);
        String blockId = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
        String faceStr = params.has("face") && !params.get("face").isJsonNull() ? params.get("face").getAsString() : "up";
        Direction hitFace = Direction.byName(faceStr);
        if (hitFace == null) hitFace = Direction.UP;

        JsonObject out = new JsonObject();
        WebSessionContext sctx = playerService.getSessionManager().current();
        // Direct-terminal status is server-owned and only granted by an actual terminal right-click below.
        sctx.ae2DirectTerminal = false;
        sctx.ae2AccessError = null;
        boolean shiftDown = params.has("shift") && !params.get("shift").isJsonNull() && params.get("shift").getAsBoolean();
        Vec3 lookVec = parseLookParam(params);
        if (lookVec != null) applyLookDirection(player, lookVec);
        BlockHitResult earlyHit = buildBlockHit(params, pos, hitFace);
        if (state.isAir()) {
            out.addProperty("action", "none");
            out.addProperty("message", "No block to interact with");
            out.add("player", playerService.getPlayerStateJson());
            return out;
        }
        ItemStack preflightStack = player.getMainHandItem();
        if (shiftDown && !preflightStack.isEmpty() && isCreateBeltConnector(preflightStack.getItem())) {
            return handleCreateBeltConnector(level, player, pos, hitFace, earlyHit, true, false);
        }
        // Tools/wrenches/configurators/memory cards that override NeoForge onItemUseFirst run before
        // block GUI interaction (exact vanilla NeoForge order). Plain item placement (useOn / AE2
        // PartItem) must NEVER preempt block/part GUIs and runs only after block interaction passes.
        if (!preflightStack.isEmpty() && !(preflightStack.getItem() instanceof BlockItem)) {
            boolean prevShift = player.isShiftKeyDown();
            if (shiftDown) player.setShiftKeyDown(true);
            try {
                UseOnContext preCtx = new UseOnContext(level, player, InteractionHand.MAIN_HAND, preflightStack, earlyHit);
                InteractionResult preRes = preflightStack.onItemUseFirst(preCtx);
                if (preRes.consumesAction()) {
                    out.addProperty("action", "interacted");
                    out.addProperty("message", "Interacted with " + preflightStack.getHoverName().getString() + " (" + preRes.name() + ")");
                    out.add("player", playerService.getPlayerStateJson());
                    BlockEntity preBe = level.getBlockEntity(pos);
                    if (preBe != null) {
                        try { out.add("blockEntity", summarizeBlockEntity(level, preBe)); } catch (Throwable ignored) {}
                    }
                    return out;
                }
            } finally {
                if (shiftDown) player.setShiftKeyDown(prevShift);
            }
        }
        if (blockId.contains("crafting_table")) {
            out.addProperty("action", "open_crafting");
            out.addProperty("message", "Opened crafting table");
            return out;
        }
        if (blockId.equals("ae2:wireless_access_point")) {
            // Explicit network binding trigger: right-clicking a WAP binds that exact WAP/grid.
            // checkFtbChunkPermission(player, pos, true) already ran above, so unauthorized teams
            // cannot bind a WAP inside someone else's claim.
            sctx.hasAe2Pos = true;
            sctx.ae2X = x;
            sctx.ae2Y = y;
            sctx.ae2Z = z;
            sctx.ae2Dimension = level.dimension().location().toString();
            sctx.ae2DirectTerminal = false;
            sctx.ae2AccessError = null;
            out.addProperty("action", "bind_ae2_network");
            out.addProperty("message", "已绑定 AE2 无线网络（无线访问点 " + x + "," + y + "," + z + "）");
            return out;
        }
        // Controller / drive: only open their own container GUI; do not implicitly switch ME network.
        if (blockId.startsWith("ae2:") && (blockId.contains("controller") || blockId.contains("drive"))) {
            // Fall through so ae2:drive opens its 10-slot storage cell container GUI instead of ME Terminal!
        }
        if (blockId.equals("ae2:chest")) {
            BlockEntity chestBe = level.getBlockEntity(pos);
            Direction termFace = Direction.UP;
            if (chestBe != null) {
                try {
                    Object top = chestBe.getClass().getMethod("getTop").invoke(chestBe);
                    if (top instanceof Direction d) termFace = d;
                } catch (Throwable ignored) {}
            }
            if (hitFace == termFace) {
                sctx.hasAe2Pos = true;
                sctx.ae2X = x;
                sctx.ae2Y = y;
                sctx.ae2Z = z;
                sctx.ae2Dimension = level.dimension().location().toString();
                sctx.ae2DirectTerminal = true;
                out.addProperty("action", "open_ae2");
                out.addProperty("hasCraftingGrid", false);
                out.addProperty("message", "Opened ME Chest terminal at " + x + "," + y + "," + z);
                return out;
            }
            // Clicking any other face opens the ME Chest cell bay slot GUI!
        }
        Direction menuFace = hitFace;
        boolean clickedCenterCable = false;
        if (blockId.equals("ae2:cable_bus")) {
            BlockEntity busBe = level.getBlockEntity(pos);
            if (busBe != null) {
                try {
                    Method getPart = busBe.getClass().getMethod("getPart", Direction.class);
                    Object part = null;
                    Direction resolvedSide = null;
                    if (params.has("partSide") && !params.get("partSide").isJsonNull()) {
                        Direction reqSide = Direction.byName(params.get("partSide").getAsString());
                        if (reqSide != null) {
                            Object p = getPart.invoke(busBe, reqSide);
                            if (p != null) {
                                part = p;
                                resolvedSide = reqSide;
                            }
                        }
                    }
                    if (part == null) {
                        try {
                            Vec3 localHit = earlyHit.getLocation().subtract(pos.getX(), pos.getY(), pos.getZ());
                            Object selected = busBe.getClass().getMethod("selectPartLocal", Vec3.class).invoke(busBe, localHit);
                            if (selected != null) {
                                Object sp = selected.getClass().getField("part").get(selected);
                                Object ss = selected.getClass().getField("side").get(selected);
                                if (sp != null) {
                                    part = sp;
                                    resolvedSide = (ss instanceof Direction d) ? d : null;
                                    if (resolvedSide == null) {
                                        clickedCenterCable = true;
                                    }
                                }
                            }
                        } catch (Throwable ignored) {}
                    }
                    if (part == null && !clickedCenterCable && hitFace != null) {
                        Object p = getPart.invoke(busBe, hitFace);
                        if (p != null) {
                            part = p;
                            resolvedSide = hitFace;
                        }
                    }
                    if (resolvedSide != null) {
                        menuFace = resolvedSide;
                    } else if (clickedCenterCable) {
                        menuFace = null;
                    }
                    if (part != null && resolvedSide != null) {
                        String pCls = part.getClass().getName();
                        if (pCls.contains("PatternAccess")) {
                            sctx.hasAe2Pos = true;
                            sctx.ae2X = x;
                            sctx.ae2Y = y;
                            sctx.ae2Z = z;
                            sctx.ae2Dimension = level.dimension().location().toString();
                            sctx.ae2DirectTerminal = true;
                            out.addProperty("action", "open_ae2_pattern_access");
                            out.addProperty("message", "Opened AE2 Pattern Access Terminal (" + resolvedSide.getName() + ")");
                            return out;
                        }
                        if (pCls.contains("PatternEncoding")) {
                            sctx.hasAe2Pos = true;
                            sctx.ae2X = x;
                            sctx.ae2Y = y;
                            sctx.ae2Z = z;
                            sctx.ae2Dimension = level.dimension().location().toString();
                            sctx.ae2DirectTerminal = true;
                            out.addProperty("action", "open_ae2");
                            out.addProperty("hasCraftingGrid", true);
                            out.addProperty("initialMode", "crafting_pattern");
                            out.addProperty("message", "Opened AE2 Pattern Encoding Terminal (" + resolvedSide.getName() + ")");
                            return out;
                        }
                        if (pCls.contains("Terminal")) {
                            sctx.hasAe2Pos = true;
                            sctx.ae2X = x;
                            sctx.ae2Y = y;
                            sctx.ae2Z = z;
                            sctx.ae2Dimension = level.dimension().location().toString();
                            sctx.ae2DirectTerminal = true;
                            out.addProperty("action", "open_ae2");
                            out.addProperty("hasCraftingGrid", true);
                            out.addProperty("initialMode", "craft");
                            out.addProperty("message", "Opened AE2 " + part.getClass().getSimpleName() + " (" + resolvedSide.getName() + ")");
                            return out;
                        }
                    }
                } catch (Throwable ignored) {}
            }
        }
        if (blockId.startsWith("ae2:") && blockId.contains("terminal")) {
            sctx.hasAe2Pos = true;
            sctx.ae2X = x;
            sctx.ae2Y = y;
            sctx.ae2Z = z;
            sctx.ae2Dimension = level.dimension().location().toString();
            sctx.ae2DirectTerminal = true;
            out.addProperty("action", "open_ae2");
            out.addProperty("hasCraftingGrid", blockId.contains("crafting"));
            out.addProperty("message", "Bound and opened AE2 terminal at " + x + "," + y + "," + z);
            return out;
        }
        if (fluxAdapter != null && fluxAdapter.isFluxDevice(level.getBlockEntity(pos))) {
            out.addProperty("action", "open_flux");
            out.addProperty("message", "Opened Flux Network device: " + blockId);
            out.add("flux", fluxAdapter.buildDeviceState(level, pos));
            return out;
        }
        // Functional Storage Drawers: right-clicking front face with an item inserts into that slot;
        // empty hand, sneaking, or clicking other faces opens the Drawer capacity/upgrade GUI.
        BlockEntity drawerBe = level.getBlockEntity(pos);
        if (containerService != null && containerService.isFunctionalDrawer(drawerBe)) {
            Direction drawerFacing = Direction.NORTH;
            try {
                Object f = drawerBe.getClass().getMethod("getFacingDirection").invoke(drawerBe);
                if (f instanceof Direction d) drawerFacing = d;
            } catch (Throwable ignored) {}
            ItemStack heldNow = player.getMainHandItem();
            if (!shiftDown && !heldNow.isEmpty() && hitFace == drawerFacing) {
                int clickedSlot = computeDrawerSlotIndex(drawerBe, earlyHit.getLocation().subtract(pos.getX(), pos.getY(), pos.getZ()), drawerFacing);
                boolean acted = false;
                playerService.syncPlayerForAction(player, pos);
                try {
                    Vec3 loc = earlyHit.getLocation().subtract(pos.getX(), pos.getY(), pos.getZ());
                    Object res = drawerBe.getClass().getMethod(
                        "onSlotActivated",
                        Player.class, InteractionHand.class, Direction.class, double.class, double.class, double.class, int.class
                    ).invoke(drawerBe, player, InteractionHand.MAIN_HAND, hitFace, loc.x, loc.y, loc.z, clickedSlot);
                    if (res instanceof InteractionResult ir && ir.consumesAction()) {
                        acted = true;
                    }
                } catch (Throwable ignored) {
                } finally {
                    playerService.restoreIdleSpectator(player);
                }
                if (!acted) {
                    var storage = containerService.getFunctionalDrawerStorage(drawerBe);
                    if (storage != null && clickedSlot >= 0 && clickedSlot < storage.getSlots()) {
                        ItemStack rem = storage.insertItem(clickedSlot, heldNow.copy(), false);
                        int moved = heldNow.getCount() - rem.getCount();
                        if (moved > 0) {
                            if (!playerService.isUnlimitedBuilding()) {
                                heldNow.shrink(moved);
                                if (heldNow.isEmpty()) player.setItemInHand(InteractionHand.MAIN_HAND, ItemStack.EMPTY);
                            }
                            acted = true;
                        }
                    }
                }
                if (acted) {
                    drawerBe.setChanged();
                    level.sendBlockUpdated(pos, state, state, 3);
                    emitDelta(level, pos);
                    addHotZone(pos, 2);
                    out.addProperty("action", "interacted");
                    out.addProperty("message", "已存入抽屉槽 #" + (clickedSlot + 1));
                    out.add("player", playerService.getPlayerStateJson());
                    try { out.add("blockEntity", summarizeBlockEntity(level, drawerBe)); } catch (Throwable ignored) {}
                    return out;
                }
            }
            out.addProperty("action", "open_menu");
            out.addProperty("message", "Opened Functional Storage drawer: " + blockId);
            out.add("menu", containerService.buildMenuState(level, pos, hitFace));
            out.add("player", playerService.getPlayerStateJson());
            try { out.add("blockEntity", summarizeBlockEntity(level, drawerBe)); } catch (Throwable ignored) {}
            return out;
        }

        playerService.syncPlayerForAction(player, pos);
        Map<BlockPos, String> before = captureNeighborhood(level, List.of(pos), 1);
        BlockHitResult hit = earlyHit;

        AbstractContainerMenu menuBefore = player.containerMenu;
        boolean menuOpenedByBlock = false;
        boolean consumed = false;
        String resultName = "PASS";
        boolean prevShiftState = player.isShiftKeyDown();
        if (shiftDown) player.setShiftKeyDown(true);
        try {
            ItemStack held = player.getMainHandItem();
            ItemInteractionResult itemRes = state.useItemOn(held, level, player, InteractionHand.MAIN_HAND, hit);
            if (itemRes.consumesAction()) {
                consumed = true;
                resultName = itemRes.name();
            } else if (itemRes == ItemInteractionResult.PASS_TO_DEFAULT_BLOCK_INTERACTION) {
                InteractionResult blockRes = state.useWithoutItem(level, player, hit);
                if (blockRes.consumesAction()) {
                    consumed = true;
                    resultName = blockRes.name();
                } else {
                    resultName = blockRes.name();
                }
            } else {
                resultName = itemRes.name();
            }

            if (!consumed && !held.isEmpty() && held.getItem() instanceof BucketItem bucket) {
                if (bucket.content != Fluids.EMPTY) {
                    boolean canWaterlog = state.getBlock() instanceof LiquidBlockContainer lbc
                        && lbc.canPlaceLiquid(player, level, pos, state, bucket.content);
                    boolean isNonSourceFluid = !state.getFluidState().isEmpty() && !state.getFluidState().isSource();
                    boolean canReplaceNonSource = !state.getFluidState().isSource() && state.canBeReplaced(bucket.content);
                    BlockPos fluidPos = (canWaterlog || isNonSourceFluid || canReplaceNonSource) ? pos : pos.relative(hitFace);
                    Map<BlockPos, String> fluidBefore = captureNeighborhood(level, List.of(fluidPos), 1);
                    boolean emptied = bucket.emptyContents(player, level, fluidPos, hit, held);
                    if (!emptied && isNonSourceFluid && fluidPos.equals(pos)) {
                        BlockState sourceState = bucket.content.defaultFluidState().createLegacyBlock();
                        if (!sourceState.isAir() && level.setBlock(fluidPos, sourceState, 11)) {
                            emptied = true;
                        }
                    }
                    if (emptied) {
                        bucket.checkExtraContent(player, level, held, fluidPos);
                        if (!playerService.isUnlimitedBuilding()) {
                            player.setItemInHand(InteractionHand.MAIN_HAND, BucketItem.getEmptySuccessItem(held, player));
                        }
                        emitNeighborhoodDelta(level, fluidBefore);
                        addHotZone(fluidPos, 6);
                        consumed = true;
                        resultName = "BUCKET_EMPTY";
                    }
                } else {
                    BlockPos[] candidates = new BlockPos[] { pos, pos.relative(hitFace) };
                    for (BlockPos cand : candidates) {
                        BlockState cState = level.getBlockState(cand);
                        if (cState.getBlock() instanceof BucketPickup pickup) {
                            Map<BlockPos, String> fluidBefore = captureNeighborhood(level, List.of(cand), 1);
                            ItemStack filled = pickup.pickupBlock(player, level, cand, cState);
                            if (!filled.isEmpty()) {
                                if (!playerService.isUnlimitedBuilding()) {
                                    player.setItemInHand(
                                        InteractionHand.MAIN_HAND,
                                        ItemUtils.createFilledResult(held, player, filled)
                                    );
                                }
                                emitNeighborhoodDelta(level, fluidBefore);
                                addHotZone(cand, 6);
                                consumed = true;
                                resultName = "BUCKET_PICKUP";
                                break;
                            }
                        }
                    }
                }
            }

            boolean willOpenExplicitGui = containerService != null
                && !clickedCenterCable
                && !shiftDown
                && containerService.isExplicitWebGui(level, pos, menuFace);
            if (!consumed && !willOpenExplicitGui && !held.isEmpty() && !(held.getItem() instanceof BlockItem)) {
                InteractionResult useOnRes = usePlacementItemOn(held.getItem(), level, player, held, hit);
                if (useOnRes.consumesAction()) {
                    consumed = true;
                    resultName = useOnRes.name();
                }
            }
        } finally {
            if (shiftDown) player.setShiftKeyDown(prevShiftState);
            if (player.containerMenu != menuBefore) {
                try {
                    player.closeContainer();
                } catch (Throwable ignored) {}
                menuOpenedByBlock = true;
            }
            playerService.restoreIdleSpectator(player);
        }

        emitNeighborhoodDelta(level, before);
        BlockEntity be = level.getBlockEntity(pos);
        boolean itemDisplay = containerService != null && containerService.isItemDisplayHost(level, be);
        if (consumed && itemDisplay) {
            // Displayed item changes without a block state change; push the updated BE explicitly.
            emitDelta(level, pos);
        }
        addHotZone(pos, 6);
        // Entity/mob polling runs periodically in the server tick; doing it inline made every interaction
        // wait on island-wide entity scans, so it is deliberately not called here.

        boolean isProxyMode = "proxy".equals(sctx.executionMode);
        boolean openMenu = false;
        if (containerService != null && !clickedCenterCable) {
            if (menuOpenedByBlock) {
                openMenu = containerService.canBuildMenu(level, pos, menuFace);
            } else if (isProxyMode && !shiftDown && containerService.hasRealGui(level, pos, menuFace)) {
                openMenu = true;
            } else if (!shiftDown && containerService.isExplicitWebGui(level, pos, menuFace)) {
                openMenu = true;
            }
        }
        if (openMenu) {
            out.addProperty("action", "open_menu");
            out.addProperty("message", "Opened machine GUI: " + blockId);
            out.add("menu", containerService.buildMenuState(level, pos, menuFace));
        } else if (!consumed && !menuOpenedByBlock && isCreateBeltConnector(player.getMainHandItem().getItem())) {
            return handleCreateBeltConnector(level, player, pos, hitFace, earlyHit, shiftDown, false);
        } else {
            out.addProperty("action", (consumed || itemDisplay || menuOpenedByBlock) ? "interacted" : "none");
            out.addProperty("message", "Interacted with " + blockId + " (" + resultName + ")");
        }
        out.addProperty("chunkTicking", level.shouldTickBlocksAt(pos));
        out.add("player", playerService.getPlayerStateJson());
        if (be != null) {
            try {
                out.add("blockEntity", summarizeBlockEntity(level, be));
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[Perf] summarizeBlockEntity failed in useBlock at {}: {}", pos, t.toString());
            }
        }
        long useMs = (System.nanoTime() - tStart) / 1_000_000L;
        if (useMs >= 50) {
            WebModpacksBridgeMod.LOGGER.info("[Perf] world.use took {}ms block={} pos=[{}, {}, {}]", useMs, blockId, x, y, z);
        }
        return out;
    }

    private static Vec3 parseLookParam(JsonObject params) {
        if (!params.has("look") || !params.get("look").isJsonObject()) return null;
        try {
            JsonObject o = params.getAsJsonObject("look");
            double x = o.get("x").getAsDouble();
            double y = o.get("y").getAsDouble();
            double z = o.get("z").getAsDouble();
            if (x * x + y * y + z * z < 1e-9) return null;
            return new Vec3(x, y, z).normalize();
        } catch (Throwable ignored) { return null; }
    }

    private static void applyLookDirection(ServerPlayer player, Vec3 look) {
        try {
            double horiz = Math.sqrt(look.x * look.x + look.z * look.z);
            float yaw = (float) Math.toDegrees(Math.atan2(-look.x, look.z));
            float pitch = (float) Math.toDegrees(Math.atan2(-look.y, horiz));
            player.setYRot(yaw);
            player.setXRot(pitch);
            player.setYHeadRot(yaw);
            player.setYBodyRot(yaw);
        } catch (Throwable ignored) {}
    }

    private static BlockHitResult buildBlockHit(JsonObject params, BlockPos pos, Direction face) {
        Vec3 hitVec = Vec3.atCenterOf(pos).relative(face, 0.5);
        if (params.has("hit") && params.get("hit").isJsonObject()) {
            try {
                JsonObject o = params.getAsJsonObject("hit");
                double lx = Math.max(0.0, Math.min(1.0, o.get("x").getAsDouble()));
                double ly = Math.max(0.0, Math.min(1.0, o.get("y").getAsDouble()));
                double lz = Math.max(0.0, Math.min(1.0, o.get("z").getAsDouble()));
                hitVec = new Vec3(pos.getX() + lx, pos.getY() + ly, pos.getZ() + lz);
            } catch (Throwable ignored) {}
        }
        return new BlockHitResult(hitVec, face, pos, false);
    }

    /** Right-click in the air / active item use (Item.use), complementing block useOn. */
    public JsonObject useItem(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        WebSessionContext sctx = playerService.getSessionManager().current();
        sctx.ae2DirectTerminal = false;
        boolean shiftDown = params.has("shift") && !params.get("shift").isJsonNull() && params.get("shift").getAsBoolean();
        Vec3 look = parseLookParam(params);
        if (look != null) applyLookDirection(player, look);
        ItemStack stack = player.getMainHandItem();
        JsonObject out = new JsonObject();
        if (stack.isEmpty()) {
            out.addProperty("action", "none");
            out.addProperty("message", "当前没有手持物品");
            out.add("player", playerService.getPlayerStateJson());
            return out;
        }
        if (shiftDown && isCreateBeltConnector(stack.getItem())) {
            boolean cleared = PlayerContextService.clearCreateBeltFirstShaft(stack);
            try { playerService.saveCurrentAccountInventory(); } catch (Throwable ignored) {}
            out.addProperty("action", "interacted");
            out.addProperty("consumed", cleared);
            out.addProperty("itemId", "create:belt_connector");
            out.addProperty("message", cleared ? "已取消传送带起点选择" : "当前未选择传送带起点");
            out.add("player", playerService.getPlayerStateJson());
            return out;
        }
        boolean prevShift = player.isShiftKeyDown();
        if (shiftDown) player.setShiftKeyDown(true);
        try {
            ItemStack usedStack = stack.copy();
            net.minecraft.world.InteractionResultHolder<ItemStack> res = usedStack.use(level, player, InteractionHand.MAIN_HAND);
            ItemStack resultStack = res.getObject() != null ? res.getObject() : usedStack;
            if (resultStack != stack) player.setItemInHand(InteractionHand.MAIN_HAND, resultStack);
            boolean consumed = res.getResult().consumesAction();
            out.addProperty("action", consumed ? "interacted" : "none");
            out.addProperty("consumed", consumed);
            out.addProperty("usingItem", player.isUsingItem());
            out.addProperty("result", res.getResult().name());
            out.addProperty("itemId", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
            out.addProperty("message", consumed ? "Used " + stack.getHoverName().getString() : "Nothing happened");
        } catch (Throwable t) {
            out.addProperty("action", "none");
            out.addProperty("message", "物品使用失败: " + t.getMessage());
        } finally {
            if (shiftDown) player.setShiftKeyDown(prevShift);
            playerService.restoreIdleSpectator(player);
        }
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    private static boolean isCreateBeltConnector(Item item) {
        if (item == null) return false;
        ResourceLocation key = BuiltInRegistries.ITEM.getKey(item);
        return key != null && "create:belt_connector".equals(key.toString());
    }

    private JsonObject handleCreateBeltConnector(
        ServerLevel level,
        ServerPlayer player,
        BlockPos clickedPos,
        Direction hitFace,
        BlockHitResult hit,
        boolean shiftDown,
        boolean forPlaceRpc
    ) {
        Item beltItem = BuiltInRegistries.ITEM.get(ResourceLocation.parse("create:belt_connector"));
        ItemStack held = player.getMainHandItem();
        int heldSlot = player.getInventory().selected;
        if (held.isEmpty() || !isCreateBeltConnector(held.getItem())) {
            if (playerService.isUnlimitedBuilding()) {
                held = new ItemStack(beltItem, 1);
                player.setItemInHand(InteractionHand.MAIN_HAND, held);
            } else {
                ItemStack found = null;
                for (int i = 0; i < PlayerContextService.TOTAL_INVENTORY_SLOTS; i++) {
                    ItemStack st = playerService.getInventoryItem(player, i);
                    if (!st.isEmpty() && isCreateBeltConnector(st.getItem())) {
                        found = st;
                        heldSlot = i;
                        break;
                    }
                }
                if (found == null) {
                    throw new IllegalStateException("背包中没有机械传送带 (create:belt_connector)");
                }
                held = found;
            }
        }

        BlockPos firstBefore = PlayerContextService.readCreateBeltFirstShaft(held);
        if (firstBefore != null && !shiftDown) {
            checkFtbChunkPermission(player, firstBefore, true);
        }

        List<BlockPos> watchPositions = new ArrayList<>();
        watchPositions.add(clickedPos);
        if (firstBefore != null) {
            watchPositions.add(firstBefore);
            int dx = clickedPos.getX() - firstBefore.getX();
            int dy = clickedPos.getY() - firstBefore.getY();
            int dz = clickedPos.getZ() - firstBefore.getZ();
            int steps = Math.min(48, Math.max(Math.abs(dx), Math.max(Math.abs(dy), Math.abs(dz))));
            for (int s = 1; s < steps; s++) {
                double frac = (double) s / (double) steps;
                watchPositions.add(new BlockPos(
                    firstBefore.getX() + (int) Math.round(dx * frac),
                    firstBefore.getY() + (int) Math.round(dy * frac),
                    firstBefore.getZ() + (int) Math.round(dz * frac)
                ));
            }
        }

        Map<BlockPos, String> before = captureNeighborhood(level, watchPositions, 1);
        playerService.syncPlayerForAction(player, clickedPos);
        boolean prevShift = player.isShiftKeyDown();
        if (shiftDown) player.setShiftKeyDown(true);
        InteractionResult res = InteractionResult.FAIL;
        try {
            try {
                player.getCooldowns().removeCooldown(held.getItem());
            } catch (Throwable ignored) {}
            res = held.useOn(new UseOnContext(level, player, InteractionHand.MAIN_HAND, held, hit));
        } finally {
            if (shiftDown) player.setShiftKeyDown(prevShift);
            playerService.restoreIdleSpectator(player);
        }

        if (playerService.isUnlimitedBuilding() && held.isEmpty()) {
            held = new ItemStack(beltItem, 1);
            player.setItemInHand(InteractionHand.MAIN_HAND, held);
        } else if (!playerService.isUnlimitedBuilding() && heldSlot >= 0) {
            playerService.setInventoryItem(player, heldSlot, held.isEmpty() ? ItemStack.EMPTY : held);
        }

        BlockPos firstAfter = PlayerContextService.readCreateBeltFirstShaft(held);
        emitNeighborhoodDelta(level, before);
        addHotZone(clickedPos, 6);
        if (firstBefore != null) {
            addHotZone(firstBefore, 6);
            addHotZone(new BlockPos(
                (firstBefore.getX() + clickedPos.getX()) / 2,
                (firstBefore.getY() + clickedPos.getY()) / 2,
                (firstBefore.getZ() + clickedPos.getZ()) / 2
            ), 6);
        }
        try {
            playerService.saveCurrentAccountInventory();
        } catch (Throwable ignored) {}

        String message;
        if (shiftDown) {
            message = firstBefore != null ? "已取消传送带起点选择" : "当前未选择传送带起点";
        } else if (res.consumesAction()) {
            if (firstBefore == null && firstAfter != null) {
                message = "已选定传送带起点 (" + firstAfter.getX() + ", " + firstAfter.getY() + ", " + firstAfter.getZ()
                    + ")，请右键另一根同轴传动杆连接（Shift+右键取消）";
            } else if (firstBefore != null && firstAfter == null) {
                message = "已连接并放置机械传送带 ("
                    + firstBefore.getX() + "," + firstBefore.getY() + "," + firstBefore.getZ()
                    + " → " + clickedPos.getX() + "," + clickedPos.getY() + "," + clickedPos.getZ() + ")";
            } else {
                message = "已更新机械传送带连接点";
            }
        } else if (firstBefore != null) {
            if (firstAfter == null) {
                message = "原传送带起点已失效或距离过远，已重置；请重新右键一根传动杆作为起点";
            } else {
                message = "无法连接传送带：请右键另一根同轴且对齐的传动杆（距离 ≤ 20 格且路径无阻挡）";
            }
        } else {
            message = "机械传送带需要右键点击传动杆（Shaft）作为起点";
        }

        JsonObject out = new JsonObject();
        out.addProperty("action", "interacted");
        out.addProperty("message", message);
        out.addProperty("chunkTicking", level.shouldTickBlocksAt(clickedPos));
        out.add("player", playerService.getPlayerStateJson());
        if (forPlaceRpc) {
            out.add("state", serializeBlockState(level, clickedPos, level.getBlockState(clickedPos)));
            out.addProperty("revision", revision);
        }
        return out;
    }

    private static boolean isAe2PartItem(Item item) {
        return item != null && AE2_PART_ITEM_CLASS != null && AE2_PART_ITEM_CLASS.isInstance(item);
    }

    private InteractionResult usePlacementItemOn(Item item, ServerLevel level, ServerPlayer player, ItemStack stack, BlockHitResult hit) {
        if (isAe2PartItem(item)) return useAe2PartOn(level, player, stack, hit);
        return stack.useOn(new UseOnContext(level, player, InteractionHand.MAIN_HAND, stack, hit));
    }

    private InteractionResult useAe2PartOn(ServerLevel level, ServerPlayer player, ItemStack stack, BlockHitResult hit) {
        if (stack.isEmpty() || !isAe2PartItem(stack.getItem())) return InteractionResult.PASS;
        StringBuilder diag = new StringBuilder();
        InteractionResult normal = InteractionResult.FAIL;
        try {
            normal = stack.useOn(new UseOnContext(level, player, InteractionHand.MAIN_HAND, stack, hit));
            if (normal.consumesAction()) return normal;
        } catch (Throwable t) {
            normal = InteractionResult.FAIL;
            diag.append("normalErr=").append(t.getClass().getSimpleName()).append(':').append(String.valueOf(t.getMessage())).append(' ');
        }
        int before = stack.getCount();
        try {
            // AE2's PartPlacement fails to create a fresh cable-bus host for the isolated Web FakePlayer inside
            // FTB-Chunks-claimed chunks (existing hosts still accept parts). AE2 skips mayInteract and player
            // ownership hooks when the context player is null, so always retry that path whenever the normal one failed.
            InteractionResult bypass = stack.useOn(new UseOnContext(level, (Player) null, InteractionHand.MAIN_HAND, stack, hit));
            if (bypass.consumesAction()) {
                WebModpacksBridgeMod.LOGGER.info("[WebModpacksBridge] Placed AE2 part {} via null-player placement retry at {} (normal={})",
                    BuiltInRegistries.ITEM.getKey(stack.getItem()), hit.getBlockPos().toShortString(), normal.name());
                if (!playerService.isUnlimitedBuilding() && before > 0 && stack.getCount() == before) {
                    stack.shrink(1);
                }
                return bypass;
            }
            diag.append("bypass=").append(bypass.name()).append(' ');
        } catch (Throwable t) {
            diag.append("bypassErr=").append(t.getClass().getSimpleName()).append(':').append(String.valueOf(t.getMessage())).append(' ');
        }
        // Last resort: create the cable-bus host and attach the part directly through AE2's public part-host API.
        String directFail = placeAe2PartDirect(level, player, stack, hit);
        if (directFail == null) return InteractionResult.CONSUME;
        diag.append("direct=").append(directFail).append(' ');
        try {
            diag.append("mayInteractClicked=").append(level.mayInteract(player, hit.getBlockPos()))
                .append(" mayInteractTarget=").append(level.mayInteract(player, hit.getBlockPos().relative(hit.getDirection())))
                .append(" creative=").append(playerService.isUnlimitedBuilding())
                .append(" hit=").append(hit.getBlockPos().toShortString()).append('/').append(hit.getDirection().getName())
                .append(" loc=").append(hit.getLocation()).append(' ');
        } catch (Throwable ignored) {}
        LAST_AE2_PLACE_DIAG.set(diag.toString().trim());
        return normal;
    }

    private static Object getAe2PartHost(ServerLevel level, BlockPos pos) {
        BlockEntity be = level.getBlockEntity(pos);
        return (be != null && AE2_PART_HOST_CLASS != null && AE2_PART_HOST_CLASS.isInstance(be)) ? be : null;
    }

    private static boolean canAe2HostAddPart(Object host, ItemStack stack, Direction side) {
        try {
            return Boolean.TRUE.equals(AE2_PART_HOST_CLASS.getMethod("canAddPart", ItemStack.class, Direction.class).invoke(host, stack, side));
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean canCreateAe2HostAt(ServerLevel level, BlockPos pos) {
        return level.isEmptyBlock(pos) || level.getBlockState(pos).canBeReplaced();
    }

    private static Object getAe2PartAt(Object host, Direction side) {
        try {
            Method getPart = AE2_PART_HOST_CLASS.getMethod("getPart", Direction.class);
            Object p = getPart.invoke(host, side);
            if (p != null) return p;
            return getPart.invoke(host, (Object) null);
        } catch (Throwable t) {
            return null;
        }
    }

    private static Object ae2CableBusState(ServerLevel level, BlockPos pos) throws Exception {
        Class<?> aeBlocks = Class.forName("appeng.core.definitions.AEBlocks");
        Object cableBusDef = aeBlocks.getField("CABLE_BUS").get(null);
        Object block = cableBusDef.getClass().getMethod("block").invoke(cableBusDef);
        Method getState = block.getClass().getMethod("getStateForPlacement", Level.class, BlockPos.class);
        return getState.invoke(block, level, pos);
    }

    private static void rollbackAe2Host(ServerLevel level, BlockPos target, Object host) {
        try {
            Object empty = AE2_PART_HOST_CLASS.getMethod("isEmpty").invoke(host);
            if (Boolean.TRUE.equals(empty)) AE2_PART_HOST_CLASS.getMethod("cleanup").invoke(host);
        } catch (Throwable ignored) {}
        try {
            if (level.getBlockEntity(target) == host) level.removeBlock(target, false);
        } catch (Throwable ignored) {}
    }

    /**
     * Direct AE2 part placement fallback. Returns null on success, otherwise a short failure stage description.
     * Mirrors PartPlacement.getPartPlacement/placePart but never consults the FakePlayer's mayInteract permission
     * and tolerates a throwing onPlacement callback by falling back to a null-player addPart.
     */
    private String placeAe2PartDirect(ServerLevel level, ServerPlayer player, ItemStack stack, BlockHitResult hit) {
        if (AE2_PART_ITEM_CLASS == null || AE2_PART_HOST_CLASS == null || AE2_PART_CLASS == null) return "ae2-api-missing";
        Item item = stack.getItem();
        if (!AE2_PART_ITEM_CLASS.isInstance(item)) return "not-part-item";
        BlockPos clickedPos = hit.getBlockPos();
        Direction face = hit.getDirection();
        try {
            BlockPos target;
            Direction side;
            Object host = null;
            Object clickedHost = getAe2PartHost(level, clickedPos);
            boolean clickedOk = clickedHost != null ? canAe2HostAddPart(clickedHost, stack, face) : canCreateAe2HostAt(level, clickedPos);
            if (clickedOk) {
                target = clickedPos;
                side = face;
                host = clickedHost;
            } else {
                BlockPos adjacent = clickedPos.relative(face);
                Direction adjacentSide = face.getOpposite();
                Object adjacentHost = getAe2PartHost(level, adjacent);
                boolean adjacentOk = adjacentHost != null ? canAe2HostAddPart(adjacentHost, stack, adjacentSide) : canCreateAe2HostAt(level, adjacent);
                if (!adjacentOk) {
                    return "no-placement(target=" + adjacent.toShortString() + ", clicked=" + clickedPos.toShortString() + ", face=" + face.getName() + ")";
                }
                target = adjacent;
                side = adjacentSide;
                host = adjacentHost;
            }
            boolean createdHost = false;
            if (host == null) {
                Object stateObj = ae2CableBusState(level, target);
                if (!(stateObj instanceof BlockState state)) return "no-cablebus-state";
                boolean placed = level.setBlockAndUpdate(target, state);
                BlockEntity be = level.getBlockEntity(target);
                if (be == null || !AE2_PART_HOST_CLASS.isInstance(be)) {
                    if (placed) {
                        try { level.removeBlock(target, false); } catch (Throwable ignored) {}
                    }
                    return "host-create-failed(target=" + target.toShortString() + ", placed=" + placed + ", be=" + (be == null ? "null" : be.getClass().getName()) + ")";
                }
                host = be;
                createdHost = true;
            }
            Method addPart = AE2_PART_HOST_CLASS.getMethod("addPart", AE2_PART_ITEM_CLASS, Direction.class, Player.class);
            Object part = null;
            Throwable addErr = null;
            try {
                part = addPart.invoke(host, item, side, player);
            } catch (Throwable t) {
                addErr = t;
            }
            if (part == null && addErr != null) {
                // onPlacement may have thrown after the part was already registered on the host.
                Object existing = getAe2PartAt(host, side);
                if (existing != null) {
                    part = existing;
                    addErr = null;
                }
            }
            if (part == null) {
                try {
                    part = addPart.invoke(host, item, side, (Player) null);
                    addErr = null;
                } catch (Throwable t) {
                    addErr = t;
                }
            }
            if (part == null) {
                if (createdHost) rollbackAe2Host(level, target, host);
                return "addPart-null(target=" + target.toShortString() + ", side=" + side.getName() + ", createdHost=" + createdHost
                    + (addErr != null ? ", err=" + addErr : "") + ")";
            }
            boolean obstructed = false;
            try {
                Method getShape = AE2_PART_HOST_CLASS.getMethod("getCollisionShape", CollisionContext.class);
                Object shapeObj = getShape.invoke(host, (Object) null);
                if (shapeObj instanceof VoxelShape shape && !shape.isEmpty()) {
                    obstructed = !level.isUnobstructed(null, shape.move(target.getX(), target.getY(), target.getZ()));
                }
            } catch (Throwable ignored) {}
            if (obstructed) {
                try { AE2_PART_HOST_CLASS.getMethod("removePart", AE2_PART_CLASS).invoke(host, part); } catch (Throwable ignored) {}
                rollbackAe2Host(level, target, host);
                return "obstructed(target=" + target.toShortString() + ")";
            }
            try {
                Class<?> settingsFrom = Class.forName("appeng.util.SettingsFrom");
                Object dismantle = settingsFrom.getField("DISMANTLE_ITEM").get(null);
                Method importSettings = part.getClass().getMethod("importSettings", settingsFrom, net.minecraft.core.component.DataComponentMap.class, Player.class);
                importSettings.invoke(part, dismantle, stack.getComponents(), player);
            } catch (Throwable ignored) {}
            try {
                BlockState placedState = level.getBlockState(target);
                var sound = placedState.getSoundType(level, target, player);
                level.playSound(null, target, sound.getPlaceSound(), net.minecraft.sounds.SoundSource.BLOCKS,
                    (sound.getVolume() + 1.0f) / 2.0f, sound.getPitch() * 0.8f);
            } catch (Throwable ignored) {}
            if (!playerService.isUnlimitedBuilding()) stack.shrink(1);
            WebModpacksBridgeMod.LOGGER.info("[WebModpacksBridge] Placed AE2 part {} via direct host fallback at [{}, {}, {}] side={}",
                BuiltInRegistries.ITEM.getKey(item), target.getX(), target.getY(), target.getZ(), side.getName());
            return null;
        } catch (Throwable t) {
            return "direct-exception(" + t.getClass().getSimpleName() + ':' + t.getMessage() + ")";
        }
    }

    private static final Map<Class<?>, Boolean> CREATE_BEHAVIOUR_CLASS_CACHE = new ConcurrentHashMap<>();

    private static boolean hasCreateBehaviours(Class<?> cls) {
        return CREATE_BEHAVIOUR_CLASS_CACHE.computeIfAbsent(cls, c -> {
            boolean isCreateHierarchy = false;
            for (Class<?> cur = c; cur != null && cur != Object.class; cur = cur.getSuperclass()) {
                if (cur.getName().startsWith("com.simibubi.create.")) {
                    isCreateHierarchy = true;
                    break;
                }
            }
            if (!isCreateHierarchy) return false;
            try {
                c.getMethod("getAllBehaviours");
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        });
    }

    private static void addCreateFilter(BlockEntity be, JsonObject out) {
        if (!hasCreateBehaviours(be.getClass())) return;
        try {
            Method getAll = be.getClass().getMethod("getAllBehaviours");
            Object result = getAll.invoke(be);
            if (!(result instanceof Collection<?> behaviours)) return;
            for (Object behaviour : behaviours) {
                if (behaviour == null || !behaviour.getClass().getName().endsWith("FilteringBehaviour")) continue;
                ItemStack filter = null;
                try {
                    Object value = behaviour.getClass().getMethod("getFilter").invoke(behaviour);
                    if (value instanceof ItemStack stack) filter = stack;
                } catch (Throwable ignored) {}
                if (filter == null || filter.isEmpty()) continue;
                out.addProperty("filterItem", BuiltInRegistries.ITEM.getKey(filter.getItem()).toString());
                try {
                    Object value = behaviour.getClass().getMethod("getAmount").invoke(behaviour);
                    if (value instanceof Number n && n.intValue() > 0) out.addProperty("filterCount", n.intValue());
                } catch (Throwable ignored) {}
                return;
            }
        } catch (Throwable ignored) {}
    }

    private List<Object> findCreateScrollBehaviours(BlockEntity be) {
        List<Object> list = new ArrayList<>();
        if (be == null) return list;
        try {
            Method getAll = be.getClass().getMethod("getAllBehaviours");
            Object res = getAll.invoke(be);
            if (!(res instanceof Collection<?> behaviours)) return list;
            for (Object b : behaviours) {
                if (b == null) continue;
                boolean isScroll = false;
                for (Class<?> cur = b.getClass(); cur != null && cur != Object.class; cur = cur.getSuperclass()) {
                    if (cur.getName().equals("com.simibubi.create.foundation.blockEntity.behaviour.scrollValue.ScrollValueBehaviour")) {
                        isScroll = true;
                        break;
                    }
                }
                if (!isScroll) continue;
                try {
                    Method isActive = b.getClass().getMethod("isActive");
                    Object active = isActive.invoke(b);
                    if (active instanceof Boolean ab && !ab) continue;
                } catch (Throwable ignored) {}
                list.add(b);
            }
        } catch (Throwable ignored) {}
        return list;
    }

    private int readScrollFieldInt(Object behaviour, String fieldName, int fallback) {
        for (Class<?> cur = behaviour.getClass(); cur != null && cur != Object.class; cur = cur.getSuperclass()) {
            try {
                java.lang.reflect.Field f = cur.getDeclaredField(fieldName);
                f.setAccessible(true);
                Object v = f.get(behaviour);
                if (v instanceof Number n) return n.intValue();
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable t) {
                return fallback;
            }
        }
        return fallback;
    }

    private JsonObject serializeScrollBehaviour(Object b, int idx) {
        JsonObject item = new JsonObject();
        item.addProperty("index", idx);
        int value = 0;
        try {
            Object v = b.getClass().getMethod("getValue").invoke(b);
            if (v instanceof Number n) value = n.intValue();
        } catch (Throwable ignored) {}
        int min = readScrollFieldInt(b, "min", 0);
        int max = readScrollFieldInt(b, "max", 256);
        String formatted = String.valueOf(value);
        try {
            Object f = b.getClass().getMethod("formatValue").invoke(b);
            if (f != null) formatted = f.toString();
        } catch (Throwable ignored) {}
        String label = "参数";
        try {
            for (Class<?> cur = b.getClass(); cur != null && cur != Object.class; cur = cur.getSuperclass()) {
                try {
                    java.lang.reflect.Field lf = cur.getDeclaredField("label");
                    lf.setAccessible(true);
                    Object lv = lf.get(b);
                    if (lv instanceof net.minecraft.network.chat.Component comp) {
                        label = comp.getString();
                    } else if (lv != null) {
                        label = lv.toString();
                    }
                    break;
                } catch (NoSuchFieldException ignored) {}
            }
        } catch (Throwable ignored) {}
        item.addProperty("label", label);
        item.addProperty("value", value);
        item.addProperty("min", min);
        item.addProperty("max", max);
        item.addProperty("formatted", formatted);
        return item;
    }

    public JsonObject getCreateScrollValues(JsonObject params) {
        ServerLevel level = activeActionLevel();
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        BlockEntity be = level.getBlockEntity(pos);
        JsonObject out = new JsonObject();
        JsonArray items = new JsonArray();
        List<Object> behaviours = findCreateScrollBehaviours(be);
        for (int i = 0; i < behaviours.size(); i++) {
            items.add(serializeScrollBehaviour(behaviours.get(i), i));
        }
        out.add("items", items);
        return out;
    }

    public JsonObject setCreateScrollValue(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        int idx = params.has("index") ? params.get("index").getAsInt() : 0;
        int nextVal = params.get("value").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        checkFtbChunkPermission(player, pos, true);
        BlockEntity be = level.getBlockEntity(pos);
        List<Object> behaviours = findCreateScrollBehaviours(be);
        JsonObject out = new JsonObject();
        if (idx < 0 || idx >= behaviours.size()) {
            out.addProperty("ok", false);
            return out;
        }
        Object b = behaviours.get(idx);
        int min = readScrollFieldInt(b, "min", Integer.MIN_VALUE);
        int max = readScrollFieldInt(b, "max", Integer.MAX_VALUE);
        int clamped = Math.max(min, Math.min(max, nextVal));
        Map<BlockPos, String> before = captureNeighborhood(level, List.of(pos), 1);
        try {
            b.getClass().getMethod("setValue", int.class).invoke(b, clamped);
            be.setChanged();
            try {
                be.getClass().getMethod("sendData").invoke(be);
            } catch (Throwable ignored) {}
        } catch (Throwable t) {
            throw new IllegalStateException("Failed to set Create scroll value: " + t.getMessage(), t);
        }
        emitNeighborhoodDelta(level, before);
        addHotZone(pos, 6);
        out.addProperty("ok", true);
        out.add("item", serializeScrollBehaviour(b, idx));
        out.addProperty("chunkTicking", level.shouldTickBlocksAt(pos));
        return out;
    }

    public JsonObject inspectBlock(JsonObject params) {
        ServerLevel level = activeActionLevel();
        ServerPlayer player = playerService.resolvePlayer(level);
        int x = params.get("x").getAsInt();
        int y = params.get("y").getAsInt();
        int z = params.get("z").getAsInt();
        BlockPos pos = new BlockPos(x, y, z);
        BlockState state = level.getBlockState(pos);
        ResourceLocation key = BuiltInRegistries.BLOCK.getKey(state.getBlock());

        float progressPerTick;
        int destroyTicks;
        boolean canHarvest;
        playerService.syncPlayerForAction(player, pos);
        try {
            progressPerTick = state.getDestroyProgress(player, level, pos);
            destroyTicks = progressPerTick <= 0f ? -1 : (int) Math.ceil(1.0f / progressPerTick);
            canHarvest = !state.requiresCorrectToolForDrops() || player.hasCorrectToolForDrops(state, level, pos);
        } finally {
            playerService.restoreIdleSpectator(player);
        }

        JsonObject posObj = new JsonObject();
        posObj.addProperty("x", x);
        posObj.addProperty("y", y);
        posObj.addProperty("z", z);

        JsonObject out = new JsonObject();
        out.add("pos", posObj);
        out.add("state", serializeBlockState(level, pos, state));
        out.addProperty("name", state.getBlock().getName().getString());
        out.addProperty("modId", key.getNamespace());
        out.addProperty("modName", key.getNamespace());
        out.addProperty("hardness", state.getDestroySpeed(level, pos));
        float safeProgress = (Float.isInfinite(progressPerTick) || Float.isNaN(progressPerTick)) ? 1000.0f : progressPerTick;
        out.addProperty("destroyProgressPerTick", safeProgress);
        out.addProperty("destroyTicks", destroyTicks);
        out.addProperty("canHarvest", canHarvest);

        BlockEntity be = level.getBlockEntity(pos);
        if (be != null) {
            out.add("blockEntity", summarizeBlockEntity(level, be));
        }
        return out;
    }

    public void notifyExternalBlockChange(ServerLevel level, BlockPos pos) {
        String dim = level.dimension().location().toString();
        boolean relevant = (playerService.isLoggedIn() && dim.equals(playerService.getStandingDimension()))
            || viewports.values().stream().anyMatch(vp -> dim.equals(vp.syncDim));
        if (!relevant) return;
        emitDelta(level, pos);
    }

    private Map<BlockPos, String> captureNeighborhood(ServerLevel level, Collection<BlockPos> centers, int radius) {
        Map<BlockPos, String> snapshot = new LinkedHashMap<>();
        for (BlockPos c : centers) {
            for (int dx = -radius; dx <= radius; dx++) {
                for (int dy = -radius; dy <= radius; dy++) {
                    for (int dz = -radius; dz <= radius; dz++) {
                        BlockPos p = c.offset(dx, dy, dz);
                        if (!snapshot.containsKey(p)) {
                            String key = canonicalKey(level.getBlockState(p));
                            BlockEntity nbe = level.getBlockEntity(p);
                            if (nbe != null && isAe2CableBus(nbe)) {
                                try {
                                    key = key + "#" + buildCableBusExtra(nbe);
                                } catch (Throwable ignored) {}
                            }
                            snapshot.put(p, key);
                        }
                    }
                }
            }
        }
        return snapshot;
    }

    private void addHotZone(BlockPos center, int radius) {
        ViewportState vp = currentViewport(false);
        if (vp == null) return;
        long expire = lastTickCounter + 600L;
        for (int i = 0; i < vp.hotZones.size(); i++) {
            HotZone hz = vp.hotZones.get(i);
            if (Math.abs(hz.cx - center.getX()) <= 3 && Math.abs(hz.cy - center.getY()) <= 3 && Math.abs(hz.cz - center.getZ()) <= 3) {
                vp.hotZones.set(i, new HotZone(hz.cx, hz.cy, hz.cz, Math.max(hz.radius, radius), expire));
                return;
            }
        }
        if (vp.hotZones.size() >= 12) {
            vp.hotZones.remove(0);
        }
        vp.hotZones.add(new HotZone(center.getX(), center.getY(), center.getZ(), radius, expire));
    }

    private void updateSyncCache(BlockPos pos, BlockState state) {
        int id = state.isAir() ? 0 : Block.getId(state);
        for (ViewportState vp : viewports.values()) {
            if (vp.syncStateIds == null || vp.syncSx <= 0) continue;
            int lx = pos.getX() - vp.syncMinX;
            int ly = pos.getY() - vp.syncMinY;
            int lz = pos.getZ() - vp.syncMinZ;
            if (lx < 0 || lx >= vp.syncSx || ly < 0 || ly >= vp.syncSy || lz < 0 || lz >= vp.syncSz) continue;
            vp.syncStateIds[lx + vp.syncSx * (lz + vp.syncSz * ly)] = id;
        }
    }

    private int getFastStateId(ServerLevel level, int wx, int wy, int wz) {
        LevelChunk chunk = level.getChunkSource().getChunkNow(wx >> 4, wz >> 4);
        if (chunk == null) return Integer.MIN_VALUE;
        int secIdx = chunk.getSectionIndex(wy);
        LevelChunkSection[] sections = chunk.getSections();
        if (secIdx < 0 || secIdx >= sections.length) return 0;
        LevelChunkSection sec = sections[secIdx];
        if (sec == null || sec.hasOnlyAir()) return 0;
        BlockState st = sec.getBlockState(wx & 15, wy & 15, wz & 15);
        return st.isAir() ? 0 : Block.getId(st);
    }

    public void tickViewportSync(long tickCounter) {
        this.lastTickCounter = tickCounter;
        if (broadcaster == null || viewports.isEmpty()) return;

        // Collect valid active viewports; cap total Y-layers scanned across ALL viewports to 2 layers/tick
        List<ViewportState> active = new ArrayList<>(viewports.size());
        for (ViewportState vp : viewports.values()) {
            if (vp.syncStateIds != null && vp.syncSx > 0 && vp.syncSy > 0 && vp.syncSz > 0) {
                active.add(vp);
            }
        }
        if (active.isEmpty()) return;

        for (int pass = 0; pass < 2; pass++) {
            ViewportState vp = active.get((viewportRoundRobin++) % active.size());
            ServerLevel level = resolveLevel(vp.syncDim);
            int dy = vp.syncCursorY;
            vp.syncCursorY = (vp.syncCursorY + 1) % vp.syncSy;
            int wy = vp.syncMinY + dy;
            int yBase = dy * vp.syncSx * vp.syncSz;
            for (int dz = 0; dz < vp.syncSz; dz++) {
                int wz = vp.syncMinZ + dz;
                int rowBase = yBase + dz * vp.syncSx;
                for (int dx = 0; dx < vp.syncSx; dx++) {
                    int wx = vp.syncMinX + dx;
                    int curId = getFastStateId(level, wx, wy, wz);
                    if (curId == Integer.MIN_VALUE) continue;
                    int idx = rowBase + dx;
                    if (curId != vp.syncStateIds[idx]) {
                        vp.syncStateIds[idx] = curId;
                        vp.pendingSyncPositions.add(new BlockPos(wx, wy, wz));
                    }
                }
            }
        }

        // Tracked animation BEs (Create press/mixer etc.) run on game ticks; press cycles last only
        // 8 ticks at 256 RPM, so sample them every 2 ticks (0.1s) and flush changes immediately.
        boolean animChanged = false;
        if (tickCounter % 2 == 0) {
            for (ViewportState vp : active) {
                if (vp.trackedAnimBeStates.isEmpty()) continue;
                ServerLevel level = resolveLevel(vp.syncDim);
                Iterator<Map.Entry<BlockPos, String>> beIt = vp.trackedAnimBeStates.entrySet().iterator();
                while (beIt.hasNext()) {
                    Map.Entry<BlockPos, String> entry = beIt.next();
                    BlockPos p = entry.getKey();
                    if (level.getChunkSource().getChunkNow(p.getX() >> 4, p.getZ() >> 4) == null) continue;
                    BlockEntity be = level.getBlockEntity(p);
                    if (be == null || (!isOritechEntity(be) && !isCreateKineticEntity(be) && !isAe2Inscriber(be) && !isAe2CableBus(be) && !isMekGeneratorAnim(be) && !isFunctionalDrawerBe(be))) {
                        beIt.remove();
                        continue;
                    }
                    String nextKey = computeTrackedAnimKey(level.getBlockState(p), be);
                    if (!nextKey.equals(entry.getValue())) {
                        entry.setValue(nextKey);
                        vp.pendingSyncPositions.add(p);
                        animChanged = true;
                    }
                }
            }
        }
        // Every 10 ticks (0.5s): flush hot zones + batched world.delta; anim-only changes flush at 0.1s cadence.
        if (tickCounter % 10 != 0 && !animChanged) return;

        for (ViewportState vp : active) {
            ServerLevel level = resolveLevel(vp.syncDim);
            if (tickCounter % 10 == 0) {
            Iterator<HotZone> it = vp.hotZones.iterator();
            while (it.hasNext()) {
                HotZone hz = it.next();
                if (hz.expireTick < tickCounter) {
                    it.remove();
                    continue;
                }
                int x0 = Math.max(vp.syncMinX, hz.cx - hz.radius);
                int x1 = Math.min(vp.syncMinX + vp.syncSx - 1, hz.cx + hz.radius);
                int y0 = Math.max(vp.syncMinY, hz.cy - hz.radius);
                int y1 = Math.min(vp.syncMinY + vp.syncSy - 1, hz.cy + hz.radius);
                int z0 = Math.max(vp.syncMinZ, hz.cz - hz.radius);
                int z1 = Math.min(vp.syncMinZ + vp.syncSz - 1, hz.cz + hz.radius);
                for (int wy = y0; wy <= y1; wy++) {
                    int dy = wy - vp.syncMinY;
                    int yBase = dy * vp.syncSx * vp.syncSz;
                    for (int wz = z0; wz <= z1; wz++) {
                        int dz = wz - vp.syncMinZ;
                        int rowBase = yBase + dz * vp.syncSx;
                        for (int wx = x0; wx <= x1; wx++) {
                            int curId = getFastStateId(level, wx, wy, wz);
                            if (curId == Integer.MIN_VALUE) continue;
                            int idx = rowBase + (wx - vp.syncMinX);
                            if (curId != vp.syncStateIds[idx]) {
                                vp.syncStateIds[idx] = curId;
                                vp.pendingSyncPositions.add(new BlockPos(wx, wy, wz));
                            }
                        }
                    }
                }
            }
            } // end tickCounter % 10 hot-zone scan

            if (vp.pendingSyncPositions.isEmpty()) continue;

            JsonArray changes = new JsonArray();
            int flushed = 0;
            Iterator<BlockPos> pIt = vp.pendingSyncPositions.iterator();
            while (pIt.hasNext() && flushed < 512) {
                BlockPos p = pIt.next();
                pIt.remove();
                flushed++;
                BlockState st = level.getBlockState(p);
                JsonObject change = new JsonObject();
                change.addProperty("x", p.getX());
                change.addProperty("y", p.getY());
                change.addProperty("z", p.getZ());
                change.add("state", serializeBlockState(level, p, st));
                BlockEntity be = level.getBlockEntity(p);
                if (be != null) {
                    change.add("blockEntity", summarizeBlockEntity(level, be));
                } else {
                    change.add("blockEntity", com.google.gson.JsonNull.INSTANCE);
                }
                changes.add(change);
            }

            revision++;
            JsonObject delta = new JsonObject();
            delta.addProperty("dimension", level.dimension().location().toString());
            delta.addProperty("revision", revision);
            delta.add("changes", changes);
            broadcaster.accept("world.delta", delta);
        }
    }

    private void emitNeighborhoodDelta(ServerLevel level, Map<BlockPos, String> before) {
        JsonArray changes = new JsonArray();
        for (Map.Entry<BlockPos, String> entry : before.entrySet()) {
            BlockPos p = entry.getKey();
            BlockState afterState = level.getBlockState(p);
            String afterKey = canonicalKey(afterState);
            BlockEntity afterBe = level.getBlockEntity(p);
            if (afterBe != null && isAe2CableBus(afterBe)) {
                try {
                    afterKey = afterKey + "#" + buildCableBusExtra(afterBe);
                } catch (Throwable ignored) {}
            }
            if (!afterKey.equals(entry.getValue())) {
                updateSyncCache(p, afterState);
                JsonObject change = new JsonObject();
                change.addProperty("x", p.getX());
                change.addProperty("y", p.getY());
                change.addProperty("z", p.getZ());
                change.add("state", serializeBlockState(level, p, afterState));
                BlockEntity be = level.getBlockEntity(p);
                if (be != null) {
                    try {
                        change.add("blockEntity", summarizeBlockEntity(level, be));
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn("[Delta] summarizeBlockEntity failed at {}: {}", p, t.toString());
                        change.add("blockEntity", com.google.gson.JsonNull.INSTANCE);
                    }
                } else {
                    change.add("blockEntity", com.google.gson.JsonNull.INSTANCE);
                }
                changes.add(change);
            }
        }
        if (changes.isEmpty()) return;
        revision++;
        if (broadcaster == null) return;
        JsonObject delta = new JsonObject();
        delta.addProperty("dimension", level.dimension().location().toString());
        delta.addProperty("revision", revision);
        delta.add("changes", changes);
        broadcaster.accept("world.delta", delta);
    }

    private void emitDelta(ServerLevel level, BlockPos pos) {
        BlockState st = level.getBlockState(pos);
        updateSyncCache(pos, st);
        revision++;
        if (broadcaster == null) return;
        JsonObject change = new JsonObject();
        change.addProperty("x", pos.getX());
        change.addProperty("y", pos.getY());
        change.addProperty("z", pos.getZ());
        change.add("state", serializeBlockState(level, pos, st));
        BlockEntity be = level.getBlockEntity(pos);
        if (be != null) {
            try {
                change.add("blockEntity", summarizeBlockEntity(level, be));
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[Delta] summarizeBlockEntity failed at {}: {}", pos, t.toString());
            }
        }
        JsonArray changes = new JsonArray();
        changes.add(change);

        JsonObject delta = new JsonObject();
        delta.addProperty("dimension", level.dimension().location().toString());
        delta.addProperty("revision", revision);
        delta.add("changes", changes);
        broadcaster.accept("world.delta", delta);
    }

    private String canonicalKey(BlockState state) {
        StringBuilder sb = new StringBuilder(BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString()).append('|');
        for (Property<?> prop : state.getProperties()) {
            sb.append(prop.getName()).append('=').append(state.getValue(prop)).append(',');
        }
        return sb.toString();
    }

    private JsonObject serializeBlockState(BlockState state) {
        Block block = state.getBlock();
        String id = BuiltInRegistries.BLOCK.getKey(block).toString();
        JsonObject obj = new JsonObject();
        obj.addProperty("id", id);

        if (!state.getProperties().isEmpty()) {
            JsonObject props = new JsonObject();
            for (Property<?> prop : state.getProperties()) {
                props.addProperty(prop.getName(), state.getValue(prop).toString());
            }
            obj.add("props", props);
        }

        boolean waterlogged = state.hasProperty(BlockStateProperties.WATERLOGGED)
            && state.getValue(BlockStateProperties.WATERLOGGED);
        if (waterlogged) obj.addProperty("waterlogged", true);

        obj.addProperty("shape", classifyShape(state, id));
        int light = state.getLightEmission();
        if (light > 0) obj.addProperty("lightLevel", light);
        return obj;
    }

    /**
     * Serializes a block state together with its real outline/selection boxes (vanilla OUTLINE
     * shape) so the Web client can raycast partial blocks accurately and pass through their empty
     * space. Full cubes omit "boxes"; blocks with no targetable shape get an empty array. Pure
     * fluids are skipped: they are never regular selection targets and are handled by the
     * client's dedicated bucket/fluid targeting.
     */
    private JsonObject serializeBlockState(ServerLevel level, BlockPos pos, BlockState state) {
        JsonObject obj = serializeBlockState(state);
        String shape = obj.has("shape") ? obj.get("shape").getAsString() : "cube";
        if ("fluid".equals(shape)) return obj;
        String id = obj.has("id") ? obj.get("id").getAsString() : "";
        if ("minecraft:air".equals(id) || "minecraft:cave_air".equals(id) || "minecraft:void_air".equals(id)) return obj;
        // AE2 cable_bus shares one BlockState across all cables/buses while its VoxelShape depends
        // entirely on per-position BlockEntity parts; never bake one position's boxes into the palette.
        if ("ae2:cable_bus".equals(id)) return obj;
        try {
            VoxelShape vs = state.getShape(level, pos, CollisionContext.empty());
            if (vs == null) return obj;
            List<AABB> aabbs = vs.toAabbs();
            if (aabbs.isEmpty()) {
                obj.add("boxes", new JsonArray());
                return obj;
            }
            boolean fullCube = aabbs.size() == 1 && isFullUnitBox(aabbs.get(0));
            if (fullCube) return obj;
            JsonArray arr = new JsonArray();
            for (AABB bb : aabbs) {
                double sx = bb.maxX - bb.minX;
                double sy = bb.maxY - bb.minY;
                double sz = bb.maxZ - bb.minZ;
                if (sx <= 1e-6 || sy <= 1e-6 || sz <= 1e-6) continue;
                JsonArray box = new JsonArray();
                box.add(roundBoxCoord(bb.minX));
                box.add(roundBoxCoord(bb.minY));
                box.add(roundBoxCoord(bb.minZ));
                box.add(roundBoxCoord(bb.maxX));
                box.add(roundBoxCoord(bb.maxY));
                box.add(roundBoxCoord(bb.maxZ));
                arr.add(box);
            }
            obj.add("boxes", arr);
        } catch (Throwable ignored) {
            // Shape computation failed for an exotic block: leaving "boxes" absent makes the
            // client fall back to a full-cube target so the block stays usable.
        }
        return obj;
    }

    private static boolean isFullUnitBox(AABB bb) {
        return Math.abs(bb.minX) < 1e-4 && Math.abs(bb.minY) < 1e-4 && Math.abs(bb.minZ) < 1e-4
            && Math.abs(bb.maxX - 1.0) < 1e-4 && Math.abs(bb.maxY - 1.0) < 1e-4 && Math.abs(bb.maxZ - 1.0) < 1e-4;
    }

    private static double roundBoxCoord(double v) {
        return Math.round(v * 10000.0) / 10000.0;
    }

    private String classifyShape(BlockState state, String id) {
        Block block = state.getBlock();
        if (!state.getFluidState().isEmpty() && state.canBeReplaced()) return "fluid";
        if (block instanceof SlabBlock) {
            SlabType type = state.getValue(SlabBlock.TYPE);
            return type == SlabType.TOP ? "slab_top" : (type == SlabType.DOUBLE ? "cube" : "slab_bottom");
        }
        if (block instanceof StairBlock) return "stairs";
        if (block instanceof TorchBlock) return "torch";
        if (id.contains("cable") || id.contains("pipe") || id.contains("conduit")) return "cable";
        if (id.contains("sapling") || id.contains("flower") || id.contains("grass") && !id.contains("block")) return "cross";
        return "cube";
    }

    private boolean isOritechEntity(BlockEntity be) {
        return be != null && be.getClass().getName().startsWith("rearth.oritech.");
    }

    private boolean isAe2Inscriber(BlockEntity be) {
        return be != null && be.getClass().getName().endsWith(".InscriberBlockEntity");
    }

    private JsonObject buildInscriberExtra(BlockState state, BlockEntity be) {
        JsonObject extra = new JsonObject();
        boolean smash = false;
        int prog = 0;
        try {
            Object sm = be.getClass().getMethod("isSmash").invoke(be);
            if (sm instanceof Boolean b) smash = b;
        } catch (Throwable ignored) {}
        try {
            Object pr = be.getClass().getMethod("getProcessingTime").invoke(be);
            if (pr instanceof Number n) prog = n.intValue();
        } catch (Throwable ignored) {}
        extra.addProperty("inscriberSmash", smash);
        extra.addProperty("inscriberProgress", prog);

        try {
            Object top = be.getClass().getMethod("getTop").invoke(be);
            if (top != null) extra.addProperty("inscriberUp", top.toString().toLowerCase());
        } catch (Throwable ignored) {}
        try {
            Object front = be.getClass().getMethod("getFront").invoke(be);
            if (front != null) extra.addProperty("inscriberFacing", front.toString().toLowerCase());
        } catch (Throwable ignored) {}

        try {
            Object inv = be.getClass().getMethod("getInternalInventory").invoke(be);
            if (inv != null) {
                Method getStack = inv.getClass().getMethod("getStackInSlot", int.class);
                String[] keys = { "inscriberTop", "inscriberBottom", "inscriberMiddle", "inscriberOutput" };
                for (int i = 0; i < 4; i++) {
                    Object stObj = getStack.invoke(inv, i);
                    if (stObj instanceof ItemStack st && !st.isEmpty()) {
                        extra.addProperty(keys[i], BuiltInRegistries.ITEM.getKey(st.getItem()).toString());
                    }
                }
            }
        } catch (Throwable ignored) {}
        return extra;
    }

    private static final java.util.Map<Class<?>, Boolean> CREATE_KINETIC_CLASS_CACHE =
        new java.util.concurrent.ConcurrentHashMap<>();

    private boolean isCreateKineticEntity(BlockEntity be) {
        if (be == null) return false;
        return CREATE_KINETIC_CLASS_CACHE.computeIfAbsent(be.getClass(), cls -> {
            // Walk superclass chain so Create addons (createaddition, create_enchantment_industry, etc.)
            // subclassing KineticBlockEntity are detected automatically alongside Create itself.
            boolean isCreateHierarchy = false;
            for (Class<?> cur = cls; cur != null && cur != Object.class; cur = cur.getSuperclass()) {
                if (cur.getName().startsWith("com.simibubi.create.")) {
                    isCreateHierarchy = true;
                    break;
                }
            }
            if (!isCreateHierarchy) return false;
            try {
                cls.getMethod("getSpeed");
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        });
    }

    private String readAxisOrInfer(BlockState state) {
        for (Property<?> prop : state.getProperties()) {
            if (prop.getName().equals("axis")) {
                return state.getValue(prop).toString().toLowerCase();
            }
        }
        String dir = readDirProp(state);
        if (dir != null) {
            if ("east".equals(dir) || "west".equals(dir)) return "x";
            if ("up".equals(dir) || "down".equals(dir)) return "y";
            if ("north".equals(dir) || "south".equals(dir)) return "z";
        }
        return "y";
    }

    private JsonObject buildCreateExtra(BlockState state, BlockEntity be) {
        JsonObject extra = new JsonObject();
        double speed = 0;
        try {
            Method m = be.getClass().getMethod("getSpeed");
            Object res = m.invoke(be);
            if (res instanceof Number n && Double.isFinite(n.doubleValue())) {
                speed = Math.round(n.doubleValue() * 10.0) / 10.0;
            }
        } catch (Throwable ignored) {}
        if (speed == 0) {
            // Multi-block kinetic BEs (e.g. non-controller belt segments) may only report speed on
            // their controller; fall back to it so every segment animates consistently.
            try {
                Object ctrl = be.getClass().getMethod("getControllerBE").invoke(be);
                if (ctrl != null && ctrl != be) {
                    Object cs = ctrl.getClass().getMethod("getSpeed").invoke(ctrl);
                    if (cs instanceof Number n && Double.isFinite(n.doubleValue())) {
                        speed = Math.round(n.doubleValue() * 10.0) / 10.0;
                    }
                }
            } catch (Throwable ignored) {}
        }
        extra.addProperty("createSpeed", speed);
        extra.addProperty("createAxis", readAxisOrInfer(state));
        try {
            Method m = be.getClass().getMethod("isOverStressed");
            Object res = m.invoke(be);
            if (res instanceof Boolean b) extra.addProperty("overStressed", b);
        } catch (Throwable ignored) {}

        // Side of the network a directional shaft block receives rotation from (gearbox / clutch /
        // gearshift). Flywheel flips per-side spin direction / disengages sides based on it.
        try {
            Object res = be.getClass().getMethod("getSourceFacing").invoke(be);
            if (res instanceof Direction dir) extra.addProperty("createSource", dir.getName());
        } catch (Throwable ignored) {}

        // Mechanical Press working animation: PressingBehaviour running/runningTicks + head mode.
        try {
            Object pb = be.getClass().getMethod("getPressingBehaviour").invoke(be);
            if (pb != null) {
                boolean running = readFieldBool(pb, "running");
                int runningTicks = readFieldInt(pb, "runningTicks");
                int prevTicks = readFieldInt(pb, "prevRunningTicks");
                int tickSpeed = 1;
                try {
                    Object ts = pb.getClass().getMethod("getRunningTickSpeed").invoke(pb);
                    if (ts instanceof Number n && n.intValue() > 0) tickSpeed = n.intValue();
                } catch (Throwable ignored2) {}
                float modeOffset = 1f;
                try {
                    Object mode = pb.getClass().getField("mode").get(pb);
                    if (mode != null) {
                        Object ho = mode.getClass().getField("headOffset").get(mode);
                        if (ho instanceof Number n && Float.isFinite(n.floatValue())) modeOffset = n.floatValue();
                    }
                } catch (Throwable ignored2) {}
                float rendered = 0f;
                try {
                    Object ro = pb.getClass().getMethod("getRenderedHeadOffset", float.class).invoke(pb, 0f);
                    if (ro instanceof Number n && Float.isFinite(n.floatValue())) rendered = n.floatValue() * modeOffset;
                } catch (Throwable ignored2) {}
                extra.addProperty("createRunning", running);
                extra.addProperty("createRunningTicks", runningTicks);
                extra.addProperty("createPrevTicks", prevTicks);
                extra.addProperty("createTickSpeed", tickSpeed);
                extra.addProperty("createHeadMode", round3(modeOffset));
                extra.addProperty("createHeadOffset", round3(rendered));
            }
        } catch (Throwable ignored) {}

        // Mechanical Mixer working animation: head bob offset + head rotation speed.
        try {
            Method offsetM = be.getClass().getMethod("getRenderedHeadOffset", float.class);
            Method spinM = be.getClass().getMethod("getRenderedHeadRotationSpeed", float.class);
            Object offObj = offsetM.invoke(be, 0f);
            Object spdObj = spinM.invoke(be, 0f);
            if (offObj instanceof Number off && spdObj instanceof Number spin) {
                extra.addProperty("createRunning", readFieldBool(be, "running"));
                extra.addProperty("createRunningTicks", readFieldInt(be, "runningTicks"));
                extra.addProperty("createHeadOffset", round3(off.floatValue()));
                extra.addProperty("createHeadSpeed", round3(spin.floatValue()));
            }
        } catch (Throwable ignored) {}
        return extra;
    }

    private static boolean readFieldBool(Object obj, String name) {
        try {
            Object v = obj.getClass().getField(name).get(obj);
            return v instanceof Boolean b && b;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static int readFieldInt(Object obj, String name) {
        try {
            Object v = obj.getClass().getField(name).get(obj);
            return v instanceof Number n ? n.intValue() : 0;
        } catch (Throwable ignored) {
            return 0;
        }
    }

    private static double round3(double v) {
        return Math.round(v * 1000.0) / 1000.0;
    }

    private boolean isAe2CableBus(BlockEntity be) {
        return be != null && be.getClass().getName().endsWith(".CableBusBlockEntity");
    }

    private String classifyCableBusPartKind(String partCls, String itemId) {
        String s = (partCls + " " + itemId).toLowerCase();
        if (s.contains("terminal") || s.contains("monitor")) return "panel";
        if (s.contains("pattern_provider") || s.contains("interface") || s.contains("plane")) return "plate";
        if (s.contains("bus")) return "bus";
        if (s.contains("p2p")) return "p2p";
        if (s.contains("fiber") || s.contains("anchor")) return "fiber";
        return "panel";
    }

    private JsonObject buildCableBusExtra(BlockEntity be) {
        JsonObject cb = new JsonObject();
        String cableCoreType = null;
        JsonObject attachConns = new JsonObject();
        try {
            Method getPart = be.getClass().getMethod("getPart", Direction.class);
            Object center = getPart.invoke(be, new Object[] { null });
            if (center != null) {
                // Refresh server-side connection set and per-side visual channel bytes using AE2's
                // own visual-state serialization (writeToStream -> readFromStream). Without this,
                // CablePart.channelsOnSide stays zero on the server and getChannelsOnSide() returns
                // 0 even on a powered network with active channels.
                try {
                    Method syncVisual = center.getClass().getMethod("writeVisualStateToNBT", CompoundTag.class);
                    syncVisual.invoke(center, new CompoundTag());
                } catch (Throwable ignored) {}
                try {
                    Object pi = center.getClass().getMethod("getPartItem").invoke(center);
                    if (pi != null) {
                        Object itemObj = pi.getClass().getMethod("asItem").invoke(pi);
                        if (itemObj instanceof Item it) {
                            cb.addProperty("cableItem", BuiltInRegistries.ITEM.getKey(it).toString());
                        }
                    }
                } catch (Throwable ignored) {}
                Object ownTypeObj = null;
                try {
                    ownTypeObj = center.getClass().getMethod("getCableConnectionType").invoke(center);
                    if (ownTypeObj != null) cb.addProperty("cableType", ownTypeObj.toString());
                } catch (Throwable ignored) {}
                String ownTypeName = ownTypeObj != null ? ownTypeObj.toString() : "";
                cableCoreType = ownTypeName.contains("DENSE") ? "DENSE" : "GLASS".equals(ownTypeName) ? "GLASS" : "COVERED";
                boolean smartCable = ownTypeName.contains("SMART");
                // True in-world cable connections come from the grid node. writeVisualStateToNBT's
                // readFromStream also marks attached-part sides in `connections`; those are rendered
                // as constrained attachment arms instead of full cable connections.
                java.util.Set<Direction> connectedSides = new java.util.HashSet<>();
                try {
                    Object gridNode = center.getClass().getMethod("getGridNode").invoke(center);
                    if (gridNode != null) {
                        Object cs = gridNode.getClass().getMethod("getConnectedSides").invoke(gridNode);
                        if (cs instanceof java.util.Collection<?> col) {
                            for (Object o : col) if (o instanceof Direction dd) connectedSides.add(dd);
                        }
                    }
                } catch (Throwable ignored) {}
                JsonArray conns = new JsonArray();
                JsonObject connTypesObj = new JsonObject();
                JsonArray adjacentArr = new JsonArray();
                JsonObject channelsObj = new JsonObject();
                int maxSideChannels = 0;
                Method getCh = null;
                try { getCh = center.getClass().getMethod("getChannelsOnSide", Direction.class); } catch (Throwable ignored) {}
                Method getNodeHostM = null;
                Method hostGetTypeM = null;
                Method minTypeM = null;
                try {
                    Class<?> gridHelperCls = Class.forName("appeng.api.networking.GridHelper");
                    getNodeHostM = gridHelperCls.getMethod("getNodeHost", net.minecraft.world.level.Level.class, BlockPos.class);
                    Class<?> hostIface = Class.forName("appeng.api.networking.IInWorldGridNodeHost");
                    hostGetTypeM = hostIface.getMethod("getCableConnectionType", Direction.class);
                    Class<?> cableTypeCls = Class.forName("appeng.api.util.AECableType");
                    minTypeM = cableTypeCls.getMethod("min", cableTypeCls, cableTypeCls);
                } catch (Throwable ignored) {}
                net.minecraft.world.level.Level beLevel = be.getLevel();
                BlockPos bePos = be.getBlockPos();
                for (Direction d : Direction.values()) {
                    if (connectedSides.contains(d)) {
                        conns.add(d.getName());
                        Object connType = ownTypeObj;
                        try {
                            if (beLevel != null && getNodeHostM != null && hostGetTypeM != null && minTypeM != null && ownTypeObj != null) {
                                Object adjacentHost = getNodeHostM.invoke(null, beLevel, bePos.relative(d));
                                if (adjacentHost != null) {
                                    Object adjacentType = hostGetTypeM.invoke(adjacentHost, d.getOpposite());
                                    if (adjacentType != null) connType = minTypeM.invoke(null, ownTypeObj, adjacentType);
                                    if (adjacentHost.getClass().getName().endsWith(".CableBusContainer")) adjacentArr.add(d.getName());
                                }
                            }
                        } catch (Throwable ignored) {}
                        connTypesObj.addProperty(d.getName(), connType != null ? connType.toString() : ownTypeName);
                    }
                    if (getCh != null) {
                        try {
                            Object chVal = getCh.invoke(center, d);
                            if (chVal instanceof Number n) {
                                int c = Math.max(0, n.intValue());
                                if (smartCable || connectedSides.contains(d)) channelsObj.addProperty(d.getName(), c);
                                if (c > maxSideChannels) maxSideChannels = c;
                            }
                        } catch (Throwable ignored) {}
                    }
                }
                cb.add("connections", conns);
                cb.add("connectionTypes", connTypesObj);
                if (adjacentArr.size() > 0) cb.add("cableBusAdjacent", adjacentArr);
                if (channelsObj.size() > 0) cb.add("channels", channelsObj);
                // Per-side values are already AE2's visual channel levels (0..8 smart, 0..32 dense).
                cb.addProperty("usedChannels", maxSideChannels);
                boolean centerPowered = false;
                try {
                    Object pow = center.getClass().getMethod("isPowered").invoke(center);
                    if (Boolean.TRUE.equals(pow)) centerPowered = true;
                } catch (Throwable ignored) {
                    try {
                        Object act = center.getClass().getMethod("isActive").invoke(center);
                        if (Boolean.TRUE.equals(act)) centerPowered = true;
                    } catch (Throwable ignored2) {}
                }
                cb.addProperty("powered", centerPowered);
            }
            try {
                Object color = be.getClass().getMethod("getColor").invoke(be);
                if (color != null) {
                    int medium = color.getClass().getField("mediumVariant").getInt(color);
                    cb.addProperty("colorHex", String.format("#%06x", medium & 0xFFFFFF));
                    cb.addProperty("colorName", color.toString());
                    try {
                        int dark = color.getClass().getField("blackVariant").getInt(color);
                        cb.addProperty("colorDarkHex", String.format("#%06x", dark & 0xFFFFFF));
                    } catch (Throwable ignored) {}
                    try {
                        int bright = color.getClass().getField("whiteVariant").getInt(color);
                        cb.addProperty("colorBrightHex", String.format("#%06x", bright & 0xFFFFFF));
                    } catch (Throwable ignored) {}
                    String colorKey = null;
                    try {
                        Object rp = color.getClass().getField("registryPrefix").get(color);
                        if (rp != null && !rp.toString().isBlank()) colorKey = rp.toString();
                    } catch (Throwable ignored) {}
                    if (colorKey == null) {
                        try {
                            Object sn = color.getClass().getMethod("getSerializedName").invoke(color);
                            if (sn != null && !sn.toString().isBlank()) colorKey = sn.toString();
                        } catch (Throwable ignored) {}
                    }
                    if (colorKey == null) {
                        colorKey = color.toString().toLowerCase(java.util.Locale.ROOT);
                    }
                    cb.addProperty("colorKey", colorKey);
                }
            } catch (Throwable ignored) {}

            JsonObject partsObj = new JsonObject();
            for (Direction d : Direction.values()) {
                Object part = getPart.invoke(be, d);
                if (part == null) continue;
                try {
                    Object desired = part.getClass().getMethod("getDesiredConnectionType").invoke(part);
                    if ("GLASS".equals(cableCoreType) && desired != null) {
                        String dn = desired.toString();
                        if ("SMART".equals(dn) || "COVERED".equals(dn)) cableCoreType = "COVERED";
                    }
                } catch (Throwable ignored) {}
                try {
                    Class<?> cableTypeCls = Class.forName("appeng.api.util.AECableType");
                    Object lenObj = part.getClass().getMethod("getCableConnectionLength", cableTypeCls).invoke(part, new Object[] { null });
                    if (lenObj instanceof Number n) {
                        float len = n.floatValue();
                        if (len > 0 && len <= 8) attachConns.addProperty(d.getName(), (int) len);
                    }
                } catch (Throwable ignored) {}
                JsonObject po = new JsonObject();
                String itemId = "";
                try {
                    Object pi = part.getClass().getMethod("getPartItem").invoke(part);
                    if (pi != null) {
                        Object itemObj = pi.getClass().getMethod("asItem").invoke(pi);
                        if (itemObj instanceof Item it) {
                            itemId = BuiltInRegistries.ITEM.getKey(it).toString();
                        }
                    }
                } catch (Throwable ignored) {}
                po.addProperty("itemId", itemId);
                po.addProperty("kind", classifyCableBusPartKind(part.getClass().getName(), itemId));
                boolean powered = false;
                boolean hasChannel = false;
                try {
                    Object pow = part.getClass().getMethod("isPowered").invoke(part);
                    if (Boolean.TRUE.equals(pow)) powered = true;
                } catch (Throwable ignored) {}
                try {
                    Object act = part.getClass().getMethod("isActive").invoke(part);
                    if (Boolean.TRUE.equals(act)) hasChannel = true;
                } catch (Throwable ignored) {}
                boolean online = hasChannel || powered;
                po.addProperty("online", online);
                po.addProperty("powered", powered);
                po.addProperty("hasChannel", hasChannel);
                int spin = 0;
                try {
                    Object sp = part.getClass().getMethod("getSpin").invoke(part);
                    if (sp instanceof Number n) spin = n.intValue();
                } catch (Throwable ignored) {}
                po.addProperty("spin", spin);
                partsObj.add(d.getName(), po);
            }
            cb.add("parts", partsObj);
            if (attachConns.size() > 0) cb.add("attachmentConnections", attachConns);
            if (cableCoreType != null) cb.addProperty("coreType", cableCoreType);
        } catch (Throwable ignored) {}
        JsonObject extra = new JsonObject();
        extra.add("cableBus", cb);
        return extra;
    }

    private boolean isMekGeneratorAnim(BlockEntity be) {
        if (be == null) return false;
        String cn = be.getClass().getName();
        return "mekanism.generators.common.tile.TileEntityWindGenerator".equals(cn)
            || "mekanism.generators.common.tile.turbine.TileEntityTurbineRotor".equals(cn);
    }

    private JsonObject buildMekGeneratorExtra(BlockEntity be) {
        if (be == null) return null;
        String cn = be.getClass().getName();
        if ("mekanism.generators.common.tile.TileEntityWindGenerator".equals(cn)) {
            JsonObject extra = new JsonObject();
            JsonObject wind = new JsonObject();
            boolean active = true;
            float speedRatio = 0.25f;
            try {
                Object a = be.getClass().getMethod("getActive").invoke(be);
                if (a instanceof Boolean b) active = b;
            } catch (Throwable ignored) {}
            try {
                Object sr = be.getClass().getMethod("getHeightSpeedRatio").invoke(be);
                if (sr instanceof Number n) speedRatio = n.floatValue();
            } catch (Throwable ignored) {}
            wind.addProperty("active", active);
            wind.addProperty("speedRatio", speedRatio);
            extra.add("mekWind", wind);
            return extra;
        }
        if ("mekanism.generators.common.tile.turbine.TileEntityTurbineRotor".equals(cn)) {
            JsonObject extra = new JsonObject();
            JsonObject rotor = new JsonObject();
            int blades = 0;
            int hIndex = 0;
            boolean rotating = false;
            try {
                Object b = be.getClass().getMethod("getBlades").invoke(be);
                if (b instanceof Number n) blades = n.intValue();
            } catch (Throwable ignored) {
                try {
                    Field f = be.getClass().getDeclaredField("blades");
                    f.setAccessible(true);
                    Object b = f.get(be);
                    if (b instanceof Number n) blades = n.intValue();
                } catch (Throwable ignored2) {}
            }
            try {
                Object h = be.getClass().getMethod("getHIndex").invoke(be);
                if (h instanceof Number n) hIndex = n.intValue();
            } catch (Throwable ignored) {}
            try {
                Object rot = be.getClass().getMethod("getRotation").invoke(be);
                if (rot instanceof Number n) rotating = n.floatValue() > 0.001f;
            } catch (Throwable ignored) {}
            rotor.addProperty("blades", blades);
            rotor.addProperty("hIndex", hIndex);
            rotor.addProperty("rotating", rotating);
            extra.add("mekTurbine", rotor);
            return extra;
        }
        return null;
    }

    private boolean isFunctionalDrawerBe(BlockEntity be) {
        return containerService != null && containerService.isFunctionalDrawer(be);
    }

    private int computeDrawerSlotIndex(BlockEntity be, Vec3 local, Direction facing) {
        // Map front-face local coordinates (u left->right facing the drawer, v bottom->top) to slot index.
        double u;
        switch (facing) {
            case NORTH -> u = 1.0 - local.x;
            case SOUTH -> u = local.x;
            case WEST -> u = local.z;
            case EAST -> u = 1.0 - local.z;
            default -> u = local.x;
        }
        double v = local.y;
        String dt = "X_1";
        try {
            Object t = be.getClass().getMethod("getDrawerType").invoke(be);
            if (t != null) dt = t.toString();
        } catch (Throwable ignored) {
            String cn = be.getClass().getSimpleName();
            if (cn.contains("SimpleCompacting")) dt = "SIMPLE_COMPACTING";
            else if (cn.contains("Compacting")) dt = "COMPACTING";
        }
        if ("X_2".equals(dt) || "SIMPLE_COMPACTING".equals(dt)) {
            return v >= 0.5 ? 0 : 1;
        }
        if ("COMPACTING".equals(dt)) {
            if (v >= 0.5) return 0;
            return u < 0.5 ? 1 : 2;
        }
        if ("X_4".equals(dt)) {
            int row = v >= 0.5 ? 0 : 1;
            int col = u < 0.5 ? 0 : 1;
            return row * 2 + col;
        }
        return 0;
    }

    private String computeTrackedAnimKey(BlockState state, BlockEntity be) {
        if (isFunctionalDrawerBe(be)) {
            JsonObject d = containerService.buildFunctionalDrawerJson(be);
            return "fsd|" + (d != null ? d.toString() : "");
        }
        if (isOritechEntity(be)) {
            return "ori|" + computeOritechAnimKey(state, be);
        }
        if (isCreateKineticEntity(be)) {
            JsonObject extra = buildCreateExtra(state, be);
            double spd = extra.has("createSpeed") ? extra.get("createSpeed").getAsDouble() : 0;
            String ax = extra.has("createAxis") ? extra.get("createAxis").getAsString() : "y";
            String ov = extra.has("overStressed") ? String.valueOf(extra.get("overStressed").getAsBoolean()) : "false";
            String src = extra.has("createSource") ? extra.get("createSource").getAsString() : "";
            String run = extra.has("createRunning") ? String.valueOf(extra.get("createRunning").getAsBoolean()) : "";
            String rt = extra.has("createRunningTicks") ? String.valueOf(extra.get("createRunningTicks").getAsInt()) : "";
            String pt = extra.has("createPrevTicks") ? String.valueOf(extra.get("createPrevTicks").getAsInt()) : "";
            String ho = extra.has("createHeadOffset") ? String.valueOf(extra.get("createHeadOffset").getAsDouble()) : "";
            String hs = extra.has("createHeadSpeed") ? String.valueOf(extra.get("createHeadSpeed").getAsDouble()) : "";
            String ts = extra.has("createTickSpeed") ? String.valueOf(extra.get("createTickSpeed").getAsInt()) : "";
            String hm = extra.has("createHeadMode") ? String.valueOf(extra.get("createHeadMode").getAsDouble()) : "";
            return "crt|" + spd + "|" + ax + "|" + ov + "|" + src + "|" + run + "|" + rt + "|" + pt + "|" + ho + "|" + hs + "|" + ts + "|" + hm;
        }
        if (isAe2Inscriber(be)) {
            JsonObject extra = buildInscriberExtra(state, be);
            return "ins|"
                + (extra.has("inscriberSmash") ? extra.get("inscriberSmash").getAsBoolean() : false) + "|"
                + (extra.has("inscriberTop") ? extra.get("inscriberTop").getAsString() : "") + "|"
                + (extra.has("inscriberBottom") ? extra.get("inscriberBottom").getAsString() : "") + "|"
                + (extra.has("inscriberMiddle") ? extra.get("inscriberMiddle").getAsString() : "") + "|"
                + (extra.has("inscriberOutput") ? extra.get("inscriberOutput").getAsString() : "");
        }
        if (isAe2CableBus(be)) {
            return "cb|" + buildCableBusExtra(be).toString();
        }
        if (isMekGeneratorAnim(be)) {
            JsonObject extra = buildMekGeneratorExtra(be);
            if (extra != null && extra.has("mekWind")) {
                JsonObject w = extra.getAsJsonObject("mekWind");
                return "mekw|" + (w.has("active") ? w.get("active").getAsBoolean() : true)
                    + "|" + (w.has("speedRatio") ? w.get("speedRatio").getAsFloat() : 0.25f);
            }
            if (extra != null && extra.has("mekTurbine")) {
                JsonObject r = extra.getAsJsonObject("mekTurbine");
                return "mekt|" + (r.has("blades") ? r.get("blades").getAsInt() : 0)
                    + "|" + (r.has("hIndex") ? r.get("hIndex").getAsInt() : 0)
                    + "|" + (r.has("rotating") ? r.get("rotating").getAsBoolean() : false);
            }
        }
        return "";
    }

    private Boolean readBoolProp(BlockState state, String name) {
        for (Property<?> prop : state.getProperties()) {
            if (prop.getName().equals(name)) {
                Object val = state.getValue(prop);
                if (val instanceof Boolean b) return b;
                String s = val.toString().toLowerCase();
                if ("true".equals(s)) return true;
                if ("false".equals(s)) return false;
            }
        }
        return null;
    }

    private String readDirProp(BlockState state) {
        for (String target : List.of("facing", "horizontal_facing", "target_direction")) {
            for (Property<?> prop : state.getProperties()) {
                if (prop.getName().equals(target)) {
                    return state.getValue(prop).toString().toLowerCase();
                }
            }
        }
        return null;
    }

    private JsonObject buildOritechExtra(BlockState state, BlockEntity be) {
        JsonObject extra = new JsonObject();
        Boolean assembled = readBoolProp(state, "assembled");
        if (assembled != null) extra.addProperty("assembled", assembled);
        Boolean open = readBoolProp(state, "open");
        if (open != null) extra.addProperty("open", open);

        String facing = null;
        for (String mName : List.of("getFacingForMultiblock", "getFacing")) {
            try {
                Method m = be.getClass().getMethod(mName);
                Object res = m.invoke(be);
                if (res != null) {
                    facing = res.toString().toLowerCase();
                    break;
                }
            } catch (Throwable ignored) {}
        }
        if (facing == null) facing = readDirProp(state);
        if (facing != null && !facing.isBlank()) extra.addProperty("facing", facing);

        boolean working = false;
        try {
            Method m = be.getClass().getMethod("isActivelyWorking");
            Object res = m.invoke(be);
            if (res instanceof Boolean b) working = b;
        } catch (Throwable ignored) {}
        if (!working) {
            try {
                Method m = be.getClass().getMethod("getProgress");
                Object res = m.invoke(be);
                if (res instanceof Number n && n.doubleValue() > 0) working = true;
            } catch (Throwable ignored) {}
        }
        extra.addProperty("working", working);

        double animSpeed = 1.0;
        try {
            Method m = be.getClass().getMethod("getAnimationSpeed");
            Object res = m.invoke(be);
            if (res instanceof Number n && Double.isFinite(n.doubleValue()) && n.doubleValue() > 0) {
                animSpeed = n.doubleValue();
            }
        } catch (Throwable ignored) {}
        extra.addProperty("animSpeed", animSpeed);

        return extra;
    }

    private String computeOritechAnimKey(BlockState state, BlockEntity be) {
        JsonObject extra = buildOritechExtra(state, be);
        String a = extra.has("assembled") ? String.valueOf(extra.get("assembled").getAsBoolean()) : "";
        String w = extra.has("working") ? String.valueOf(extra.get("working").getAsBoolean()) : "";
        String o = extra.has("open") ? String.valueOf(extra.get("open").getAsBoolean()) : "";
        String f = extra.has("facing") ? extra.get("facing").getAsString() : "";
        return a + "|" + w + "|" + o + "|" + f;
    }

    private JsonObject summarizeBlockEntity(ServerLevel level, BlockEntity be) {
        JsonObject out = new JsonObject();
        ResourceLocation typeKey = BuiltInRegistries.BLOCK_ENTITY_TYPE.getKey(be.getType());
        out.addProperty("type", typeKey != null ? typeKey.toString() : be.getClass().getSimpleName());
        try {
            CompoundTag tag = be.saveWithoutMetadata(level.registryAccess());
            if (tag.contains("CustomName")) {
                out.addProperty("customName", tag.getString("CustomName"));
            }
            if (tag.contains("Energy")) {
                JsonObject energy = new JsonObject();
                energy.addProperty("stored", tag.getInt("Energy"));
                energy.addProperty("capacity", tag.contains("MaxEnergy") ? tag.getInt("MaxEnergy") : 100000);
                energy.addProperty("unit", "FE");
                out.add("energy", energy);
            }
        } catch (Exception ignored) {}
        if (containerService != null && containerService.isItemDisplayHost(level, be)) {
            ItemStack stack = containerService.readDisplayedStack(level, be);
            if (stack != null && !stack.isEmpty()) {
                out.addProperty("heldItem", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                out.addProperty("heldCount", stack.getCount());
            }
        }
        addCreateFilter(be, out);
        if (isOritechEntity(be)) {
            BlockPos pos = be.getBlockPos();
            BlockState st = level.getBlockState(pos);
            JsonObject extra = buildOritechExtra(st, be);
            if (!extra.isEmpty()) {
                out.add("extra", extra);
            }
            ViewportState vp = currentViewport(false);
            if (vp != null && vp.trackedAnimBeStates.size() < 2048) {
                vp.trackedAnimBeStates.put(pos.immutable(), computeTrackedAnimKey(st, be));
            }
        } else if (isCreateKineticEntity(be)) {
            BlockPos pos = be.getBlockPos();
            BlockState st = level.getBlockState(pos);
            JsonObject extra = buildCreateExtra(st, be);
            if (!extra.isEmpty()) {
                out.add("extra", extra);
            }
            ViewportState vp = currentViewport(false);
            if (vp != null && vp.trackedAnimBeStates.size() < 2048) {
                vp.trackedAnimBeStates.put(pos.immutable(), computeTrackedAnimKey(st, be));
            }
        } else if (isAe2Inscriber(be)) {
            BlockPos pos = be.getBlockPos();
            BlockState st = level.getBlockState(pos);
            JsonObject extra = buildInscriberExtra(st, be);
            if (!extra.isEmpty()) {
                out.add("extra", extra);
            }
            ViewportState vp = currentViewport(false);
            if (vp != null && vp.trackedAnimBeStates.size() < 2048) {
                vp.trackedAnimBeStates.put(pos.immutable(), computeTrackedAnimKey(st, be));
            }
        } else if (isAe2CableBus(be)) {
            BlockPos pos = be.getBlockPos();
            BlockState st = level.getBlockState(pos);
            JsonObject extra = buildCableBusExtra(be);
            if (!extra.isEmpty()) {
                out.add("extra", extra);
            }
            ViewportState vp = currentViewport(false);
            if (vp != null && vp.trackedAnimBeStates.size() < 2048) {
                vp.trackedAnimBeStates.put(pos.immutable(), computeTrackedAnimKey(st, be));
            }
        } else if (isMekGeneratorAnim(be)) {
            JsonObject extra = buildMekGeneratorExtra(be);
            if (extra != null && !extra.isEmpty()) {
                out.add("extra", extra);
            }
            BlockPos pos = be.getBlockPos();
            ViewportState vp = currentViewport(false);
            if (vp != null && vp.trackedAnimBeStates.size() < 2048) {
                vp.trackedAnimBeStates.put(pos.immutable(), computeTrackedAnimKey(level.getBlockState(pos), be));
            }
        } else if (isFunctionalDrawerBe(be)) {
            JsonObject drawer = containerService.buildFunctionalDrawerJson(be);
            if (drawer != null) {
                JsonObject extra = new JsonObject();
                extra.add("drawer", drawer);
                out.add("extra", extra);
            }
            BlockPos pos = be.getBlockPos();
            ViewportState vp = currentViewport(false);
            if (vp != null && vp.trackedAnimBeStates.size() < 2048) {
                vp.trackedAnimBeStates.put(pos.immutable(), computeTrackedAnimKey(level.getBlockState(pos), be));
            }
        }
        return out;
    }
}
