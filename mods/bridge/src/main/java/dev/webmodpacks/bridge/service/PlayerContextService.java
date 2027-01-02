package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import com.mojang.authlib.yggdrasil.ProfileResult;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.Tag;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ClientInformation;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.CommonListenerCookie;
import net.minecraft.world.Container;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.food.FoodProperties;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.Rarity;
import net.minecraft.world.item.TooltipFlag;
import net.minecraft.world.item.component.ItemLore;
import net.minecraft.world.item.enchantment.ItemEnchantments;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;
import net.neoforged.neoforge.common.util.FakePlayerFactory;

import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

public class PlayerContextService {
    private final MinecraftServer server;
    private final BridgeConfig config;
    private dev.webmodpacks.bridge.adapter.Ae2BridgeAdapter ae2Adapter;
    private BiConsumer<String, JsonElement> controlBroadcaster;

    public void setAe2Adapter(dev.webmodpacks.bridge.adapter.Ae2BridgeAdapter ae2Adapter) {
        this.ae2Adapter = ae2Adapter;
    }

    /** Targeted event sink (sessionId, payload) for player.moved control state updates. */
    public void setControlBroadcaster(BiConsumer<String, JsonElement> controlBroadcaster) {
        this.controlBroadcaster = controlBroadcaster;
    }
    private final SessionManager sessionManager;
    private final Map<String, ShadowHandle> shadowsBySession = new ConcurrentHashMap<>();
    private final Map<UUID, ShadowHandle> shadowsByUuid = new ConcurrentHashMap<>();
    private final Map<String, ServerPlayer> proxyExecutors = new ConcurrentHashMap<>();
    private final Map<String, ViewChunkLease> viewChunkLeases = new HashMap<>();
    private final Map<String, Integer> viewChunkRefs = new HashMap<>();

    private static final class ViewChunkLease {
        final String dimension;
        final int centerChunkX;
        final int centerChunkZ;
        final int radius;
        final Set<Long> chunks;

        ViewChunkLease(String dimension, int centerChunkX, int centerChunkZ, int radius, Set<Long> chunks) {
            this.dimension = dimension;
            this.centerChunkX = centerChunkX;
            this.centerChunkZ = centerChunkZ;
            this.radius = radius;
            this.chunks = chunks;
        }
    }
    private static final Field PLAYER_INVENTORY_FIELD = findField(Player.class, "inventory");
    private static final Field PLAYER_ENDER_CHEST_FIELD = findField(Player.class, "enderChestInventory");

    private static final class ShadowHandle {
        final String sessionId;
        final UUID accountUuid;
        final ServerPlayer player;
        volatile boolean released;

        ShadowHandle(String sessionId, UUID accountUuid, ServerPlayer player) {
            this.sessionId = sessionId;
            this.accountUuid = accountUuid;
            this.player = player;
        }
    }

    private static Field findField(Class<?> type, String name) {
        try {
            Field field = type.getDeclaredField(name);
            field.setAccessible(true);
            return field;
        } catch (Throwable t) {
            return null;
        }
    }

    /** Main inventory (hotbar 0..8 + backpack 9..35). */
    public static final int MAIN_INVENTORY_SLOTS = 36;
    /** Vanilla ender chest storage exposed to the web client as part of the same unified backpack. */
    public static final int ENDER_INVENTORY_SLOTS = 27;
    /** Unified web backpack: 0..35 main inventory + 36..62 ender chest slots. */
    public static final int TOTAL_INVENTORY_SLOTS = MAIN_INVENTORY_SLOTS + ENDER_INVENTORY_SLOTS;

    private WebSessionContext s() {
        return sessionManager.current();
    }

    public SessionManager getSessionManager() {
        return sessionManager;
    }

    public boolean isCreative() {
        return s().creative;
    }

    public boolean isGuestBuilder() {
        return config.guestSpawnEditEnabled && !s().loggedIn;
    }

    /** Creative-style unlimited placement for logged-in creative users and spawn-plot guests. */
    public boolean isUnlimitedBuilding() {
        return isCreative() || isGuestBuilder();
    }

    public boolean isGuestSpawnEditEnabled() {
        return config.guestSpawnEditEnabled;
    }

    public int getGuestBuildRadiusChunks() {
        return Math.max(0, Math.min(8, config.guestBuildRadiusChunks));
    }

    private ServerLevel guestBuildLevel() {
        String dim = config.dimension;
        if (dim != null && !dim.isBlank()) {
            ResourceLocation rl = ResourceLocation.tryParse(dim);
            if (rl != null) {
                ServerLevel lvl = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
                if (lvl != null) return lvl;
            }
        }
        return server.overworld();
    }

    /** Inclusive block bounds [minX, maxX, minZ, maxZ] of the chunk-square visitor plot around spawn. */
    public int[] getGuestBuildBounds() {
        ServerLevel level = guestBuildLevel();
        BlockPos spawn = level.getSharedSpawnPos();
        int radius = getGuestBuildRadiusChunks();
        int cx = spawn.getX() >> 4;
        int cz = spawn.getZ() >> 4;
        return new int[] {
            (cx - radius) << 4,
            ((cx + radius) << 4) + 15,
            (cz - radius) << 4,
            ((cz + radius) << 4) + 15
        };
    }

    public boolean isInGuestBuildZone(ServerLevel level, BlockPos pos) {
        if (!config.guestSpawnEditEnabled || level == null || pos == null) return false;
        ServerLevel zoneLevel = guestBuildLevel();
        if (level.dimension() != zoneLevel.dimension()) return false;
        int[] bounds = getGuestBuildBounds();
        if (pos.getX() < bounds[0] || pos.getX() > bounds[1] || pos.getZ() < bounds[2] || pos.getZ() > bounds[3]) return false;
        return pos.getY() >= level.getMinBuildHeight() && pos.getY() < level.getMaxBuildHeight();
    }

    private void ensureGuestPalette(ServerPlayer player) {
        WebSessionContext ctx = s();
        Inventory inv = player.getInventory();
        List<String> palette = config.guestBuildPalette != null ? config.guestBuildPalette : List.of();
        // Only (re)fill the palette hotbar slots. Backpack (9..35), remaining hotbar slots and the
        // ender-chest part (36..62) are preserved so items a temporary guest picks up stay in their
        // session backpack instead of being wiped on the next RPC.
        int paletteSlots = Math.min(9, palette.size());
        for (int i = 0; i < paletteSlots; i++) {
            ItemStack desired = ItemStack.EMPTY;
            if (palette.get(i) != null) {
                ResourceLocation rl = ResourceLocation.tryParse(palette.get(i));
                if (rl != null) {
                    Item item = BuiltInRegistries.ITEM.get(rl);
                    if (item != Items.AIR) desired = new ItemStack(item, 64);
                }
            }
            inv.setItem(i, desired);
        }
        inv.selected = Math.max(0, Math.min(8, ctx.selectedHotbar));
    }

    private static Container enderChestFor(Inventory inv) {
        if (inv != null && inv.player instanceof ServerPlayer sp && inv == sp.getInventory()) {
            return sp.getEnderChestInventory();
        }
        return null;
    }

    /** Reads a unified web backpack slot (0..35 main inventory, 36..62 ender chest). */
    public ItemStack getInventoryItem(ServerPlayer player, int slot) {
        if (player == null || slot < 0) return ItemStack.EMPTY;
        if (slot < MAIN_INVENTORY_SLOTS) return player.getInventory().getItem(slot);
        Container ender = player.getEnderChestInventory();
        int e = slot - MAIN_INVENTORY_SLOTS;
        if (ender != null && e < ender.getContainerSize()) return ender.getItem(e);
        return ItemStack.EMPTY;
    }

    /** Writes a unified web backpack slot (0..35 main inventory, 36..62 ender chest). */
    public void setInventoryItem(ServerPlayer player, int slot, ItemStack stack) {
        if (player == null || slot < 0) return;
        ItemStack value = stack == null || stack.isEmpty() ? ItemStack.EMPTY : stack;
        if (slot < MAIN_INVENTORY_SLOTS) {
            player.getInventory().setItem(slot, value);
            return;
        }
        Container ender = player.getEnderChestInventory();
        int e = slot - MAIN_INVENTORY_SLOTS;
        if (ender != null && e < ender.getContainerSize()) {
            ender.setItem(e, value);
        }
    }

    private static ItemStack unifiedGet(Inventory inv, Container ender, int slot) {
        if (slot < MAIN_INVENTORY_SLOTS) return inv.getItem(slot);
        int e = slot - MAIN_INVENTORY_SLOTS;
        if (ender != null && e >= 0 && e < ender.getContainerSize()) return ender.getItem(e);
        return ItemStack.EMPTY;
    }

    private static void unifiedSet(Inventory inv, Container ender, int slot, ItemStack stack) {
        ItemStack value = stack == null || stack.isEmpty() ? ItemStack.EMPTY : stack;
        if (slot < MAIN_INVENTORY_SLOTS) {
            inv.setItem(slot, value);
            return;
        }
        int e = slot - MAIN_INVENTORY_SLOTS;
        if (ender != null && e >= 0 && e < ender.getContainerSize()) {
            ender.setItem(e, value);
        }
    }

    private static int unifiedSlotCount(Container ender) {
        return MAIN_INVENTORY_SLOTS + (ender != null ? ender.getContainerSize() : 0);
    }

    public int getSelectedHotbar() {
        return s().selectedHotbar;
    }

    public boolean isLoggedIn() {
        return s().loggedIn;
    }

    public boolean isOp() {
        return s().isOp();
    }

    public int getOpLevel() {
        return s().opLevel;
    }

    public boolean hasSavedLocation() {
        return s().hasSavedLocation;
    }

    public UUID getActiveUuid() {
        return s().activeUuid;
    }

    public String getActiveName() {
        return s().activeName;
    }

    public String getActiveSkinUrl() {
        return s().activeSkinUrl;
    }

    public Vec3 getStandingPos() {
        return s().standingPos;
    }

    public String getStandingDimension() {
        return s().standingDimension;
    }

    /**
     * Moves only the Web free-camera / logical action origin. The real player entity stays at its
     * body anchor, so panning or jumping the Web view no longer drags the player around.
     */
    public void updateStandingPos(Vec3 pos, String dim) {
        WebSessionContext ctx = s();
        // In first-person gameplay the camera is the body, so free-camera sync must not drag the
        // logical action origin away from it. RTS path movement keeps the free camera independent.
        if (ctx.controlling && "firstPerson".equals(ctx.controlMode)) return;
        if (pos != null) ctx.standingPos = pos;
        if (dim != null && !dim.isBlank()) ctx.standingDimension = dim;
        if (pos != null) {
            try {
                String targetDim = (ctx.standingDimension != null && !ctx.standingDimension.isBlank())
                    ? ctx.standingDimension : config.dimension;
                ResourceLocation rl = ResourceLocation.tryParse(targetDim);
                ServerLevel level = rl != null ? server.getLevel(ResourceKey.create(Registries.DIMENSION, rl)) : null;
                if (level != null) updateViewChunks(ctx.sessionId, level, (int) Math.floor(pos.x), (int) Math.floor(pos.z));
            } catch (Throwable ignored) {}
        }
    }

    /** Explicit in-game teleport (e.g. /sky home, /tp): moves the body and brings the camera along. */
    public void onCommandTeleported(Vec3 pos, String dim) {
        if (pos == null) return;
        WebSessionContext ctx = s();
        ctx.bodyPos = pos;
        ctx.standingPos = pos;
        if (dim != null && !dim.isBlank()) {
            ctx.bodyDimension = dim;
            ctx.standingDimension = dim;
        }
        if ("shadow".equals(ctx.executionMode)) {
            ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
            if (handle != null && !handle.released) moveShadowPlayer(handle.player, pos, ctx.bodyDimension);
        }
        try {
            ResourceLocation rl = ResourceLocation.tryParse(ctx.standingDimension);
            ServerLevel level = rl != null ? server.getLevel(ResourceKey.create(Registries.DIMENSION, rl)) : null;
            if (level != null) updateViewChunks(ctx.sessionId, level, (int) Math.floor(pos.x), (int) Math.floor(pos.z));
        } catch (Throwable ignored) {}
    }

    public Vec3 getBodyPos() {
        return s().bodyPos;
    }

    private void moveShadowPlayer(ServerPlayer shadow, Vec3 pos, String dim) {
        try {
            ServerLevel target = shadow.serverLevel();
            if (dim != null && !dim.isBlank()) {
                ResourceLocation rl = ResourceLocation.tryParse(dim);
                if (rl != null) {
                    ServerLevel resolved = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
                    if (resolved != null) target = resolved;
                }
            }
            if (target != shadow.serverLevel()) {
                shadow.teleportTo(target, pos.x, pos.y, pos.z, shadow.getYRot(), shadow.getXRot());
            } else {
                shadow.setPos(pos.x, pos.y, pos.z);
                shadow.setDeltaMovement(Vec3.ZERO);
                shadow.fallDistance = 0.0f;
                shadow.setOnGround(true);
            }
        } catch (Throwable ignored) {}
    }

    public ServerLevel resolveStandingLevel() {
        WebSessionContext ctx = s();
        String dim = ctx.standingDimension;
        if ((dim == null || dim.isBlank()) && ctx.loggedIn) {
            try {
                ShadowHandle shadow = shadowsBySession.get(ctx.sessionId);
                if (shadow != null && !shadow.released && shadow.player != null) return shadow.player.serverLevel();
                if (ctx.activeUuid != null) {
                    ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
                    if (real != null) return real.serverLevel();
                }
            } catch (Throwable ignored) {}
        }
        String target = (dim != null && !dim.isBlank()) ? dim : config.dimension;
        ResourceLocation rl = ResourceLocation.tryParse(target);
        if (rl != null) {
            ServerLevel lvl = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
            if (lvl != null) return lvl;
        }
        if (ctx.loggedIn) {
            try {
                ShadowHandle shadow = shadowsBySession.get(ctx.sessionId);
                if (shadow != null && !shadow.released && shadow.player != null) return shadow.player.serverLevel();
                if (ctx.activeUuid != null) {
                    ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
                    if (real != null) return real.serverLevel();
                }
            } catch (Throwable ignored) {}
        }
        return server.overworld();
    }

    private Vec3 readPlayerDataPos(UUID uuid, String[] outDim) {
        if (uuid == null) return null;
        try {
            Path playerDat = server.getWorldPath(LevelResource.PLAYER_DATA_DIR).resolve(uuid.toString() + ".dat");
            if (Files.exists(playerDat)) {
                CompoundTag tag = NbtIo.readCompressed(playerDat, NbtAccounter.unlimitedHeap());
                if (tag.contains("Pos", Tag.TAG_LIST)) {
                    ListTag posList = tag.getList("Pos", Tag.TAG_DOUBLE);
                    if (posList.size() >= 3) {
                        if (tag.contains("Dimension", Tag.TAG_STRING)) {
                            outDim[0] = tag.getString("Dimension");
                        }
                        return new Vec3(posList.getDouble(0), posList.getDouble(1), posList.getDouble(2));
                    }
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private UUID offlineUuidForName(String name) {
        return UUID.nameUUIDFromBytes(("OfflinePlayer:" + name).getBytes(StandardCharsets.UTF_8));
    }

    /**
     * The skin site can hand back the offline-style UUID for a profile name even when the
     * server's real account uses a different online-mode UUID (as recorded in ops.json /
     * usercache.json / playerdata). Binding to that offline UUID would silently lose OP,
     * the island team and inventory, so reconcile it to the server's known online UUID.
     */
    private UUID reconcileOnlineAccountUuid(UUID authUuid, String name) {
        if (authUuid == null || name == null || name.isBlank() || !server.usesAuthentication()) return authUuid;
        UUID offline = offlineUuidForName(name);
        if (!authUuid.equals(offline)) return authUuid;

        UUID fromOps = null;
        try {
            Path opsPath = server.getServerDirectory().resolve("ops.json");
            if (Files.exists(opsPath)) {
                JsonElement root = JsonParser.parseString(Files.readString(opsPath, StandardCharsets.UTF_8));
                if (root != null && root.isJsonArray()) {
                    for (JsonElement el : root.getAsJsonArray()) {
                        if (!el.isJsonObject()) continue;
                        JsonObject entry = el.getAsJsonObject();
                        String opName = entry.has("name") ? entry.get("name").getAsString() : "";
                        String opUuid = entry.has("uuid") ? entry.get("uuid").getAsString() : "";
                        if (!opName.equalsIgnoreCase(name) || opUuid.isBlank()) continue;
                        try {
                            UUID candidate = UUID.fromString(opUuid);
                            if (!candidate.equals(offline)) {
                                fromOps = candidate;
                                break;
                            }
                        } catch (IllegalArgumentException ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
        if (fromOps != null) return fromOps;

        UUID fromCache = null;
        try {
            Path cachePath = server.getServerDirectory().resolve("usercache.json");
            if (Files.exists(cachePath)) {
                JsonElement root = JsonParser.parseString(Files.readString(cachePath, StandardCharsets.UTF_8));
                if (root != null && root.isJsonArray()) {
                    for (JsonElement el : root.getAsJsonArray()) {
                        if (!el.isJsonObject()) continue;
                        JsonObject entry = el.getAsJsonObject();
                        String cachedName = entry.has("name") ? entry.get("name").getAsString() : "";
                        String cachedUuid = entry.has("uuid") ? entry.get("uuid").getAsString() : "";
                        if (!cachedName.equalsIgnoreCase(name) || cachedUuid.isBlank()) continue;
                        try {
                            UUID candidate = UUID.fromString(cachedUuid);
                            if (candidate.equals(offline)) continue;
                            Path playerDat = server.getWorldPath(LevelResource.PLAYER_DATA_DIR).resolve(candidate + ".dat");
                            if (Files.exists(playerDat)) return candidate;
                            if (fromCache == null) fromCache = candidate;
                        } catch (IllegalArgumentException ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
        return fromCache != null ? fromCache : authUuid;
    }

    public boolean hasPermissionLevel(int requiredLevel) {
        return s().hasPermissionLevel(requiredLevel);
    }

    /**
     * Force-load a small square of chunks around the active Web view. The radius is capped by
     * the server's own view distance, and chunks are reference-counted across Web sessions so
     * moving one camera never unloads another session's view.
     */
    public void updateViewChunks(String sessionId, ServerLevel level, int blockX, int blockZ) {
        if (sessionId == null || level == null) return;
        if (!server.isSameThread()) {
            final String sid = sessionId;
            final int bx = blockX;
            final int bz = blockZ;
            server.execute(() -> updateViewChunks(sid, level, bx, bz));
            return;
        }
        String normalized = SessionManager.normalizeSessionId(sessionId);
        int serverViewDistance = 0;
        try {
            serverViewDistance = Math.max(0, server.getPlayerList().getViewDistance());
        } catch (Throwable ignored) {}
        int radius = Math.max(0, Math.min(config.forceLoadViewRadiusChunks, serverViewDistance));
        if (radius <= 0) {
            releaseViewChunks(normalized);
            return;
        }
        String dim = level.dimension().location().toString();
        int cx = Math.floorDiv(blockX, 16);
        int cz = Math.floorDiv(blockZ, 16);
        ViewChunkLease old = viewChunkLeases.get(normalized);
        if (old != null && old.dimension.equals(dim) && old.centerChunkX == cx && old.centerChunkZ == cz && old.radius == radius) {
            return;
        }
        Set<Long> next = new HashSet<>();
        for (int dx = -radius; dx <= radius; dx++) {
            for (int dz = -radius; dz <= radius; dz++) {
                next.add(ChunkPos.asLong(cx + dx, cz + dz));
            }
        }
        // Release chunks that are no longer in this session's view first.
        if (old != null) {
            ServerLevel oldLevel = level;
            if (!old.dimension.equals(dim)) {
                ResourceLocation oldRl = ResourceLocation.tryParse(old.dimension);
                ServerLevel resolvedOld = oldRl != null ? server.getLevel(ResourceKey.create(Registries.DIMENSION, oldRl)) : null;
                if (resolvedOld != null) oldLevel = resolvedOld;
            }
            for (long pos : old.chunks) {
                if (next.contains(pos)) continue;
                releaseViewChunkRef(oldLevel, old.dimension, pos);
            }
        }
        for (long pos : next) {
            if (old != null && old.dimension.equals(dim) && old.chunks.contains(pos)) continue;
            acquireViewChunkRef(level, dim, pos);
        }
        viewChunkLeases.put(normalized, new ViewChunkLease(dim, cx, cz, radius, next));
    }

    private void acquireViewChunkRef(ServerLevel level, String dim, long pos) {
        String key = dim + ":" + pos;
        Integer refs = viewChunkRefs.get(key);
        if (refs != null) {
            viewChunkRefs.put(key, refs + 1);
            return;
        }
        try {
            if (level.getForcedChunks().contains(pos)) return; // already forced by an admin/other mod; leave ownership alone
            if (level.setChunkForced(ChunkPos.getX(pos), ChunkPos.getZ(pos), true)) {
                viewChunkRefs.put(key, 1);
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] force-load chunk {} failed: {}", key, t.toString());
        }
    }

    private void releaseViewChunkRef(ServerLevel level, String dim, long pos) {
        String key = dim + ":" + pos;
        Integer refs = viewChunkRefs.get(key);
        if (refs == null) return;
        if (refs > 1) {
            viewChunkRefs.put(key, refs - 1);
            return;
        }
        viewChunkRefs.remove(key);
        try {
            if (level != null) level.setChunkForced(ChunkPos.getX(pos), ChunkPos.getZ(pos), false);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] unforce chunk {} failed: {}", key, t.toString());
        }
    }

    public void releaseViewChunks(String sessionId) {
        if (sessionId == null) return;
        String normalized = SessionManager.normalizeSessionId(sessionId);
        if (!server.isSameThread()) {
            server.execute(() -> releaseViewChunks(normalized));
            return;
        }
        ViewChunkLease lease = viewChunkLeases.remove(normalized);
        if (lease == null) return;
        ServerLevel level = null;
        try {
            ResourceLocation rl = ResourceLocation.tryParse(lease.dimension);
            if (rl != null) level = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
        } catch (Throwable ignored) {}
        for (long pos : lease.chunks) releaseViewChunkRef(level, lease.dimension, pos);
    }

    public void releaseAllViewChunks() {
        if (!server.isSameThread()) {
            server.execute(this::releaseAllViewChunks);
            return;
        }
        for (String sid : List.copyOf(viewChunkLeases.keySet())) releaseViewChunks(sid);
        viewChunkLeases.clear();
        viewChunkRefs.clear();
    }

    /** Clear god flags left in real playerdata by older bridge builds. */
    public void clearShadowGodFlags(ServerPlayer player) {
        if (player == null) return;
        try {
            player.setInvulnerable(false);
            player.getAbilities().invulnerable = false;
            player.setNoGravity(false);
        } catch (Throwable ignored) {}
    }

    /** On real-client login, strip the exact residual triple (Invulnerable + abilities.invulnerable + NoGravity). */
    public void clearResidualGodOnLogin(ServerPlayer player) {
        if (player == null || player.isCreative() || player.isSpectator()) return;
        try {
            boolean residualTriple = player.isInvulnerable()
                && player.getAbilities().invulnerable
                && player.isNoGravity();
            if (!residualTriple) return;
            player.setInvulnerable(false);
            player.getAbilities().invulnerable = false;
            player.setNoGravity(false);
            WebModpacksBridgeMod.LOGGER.info(
                "[WebModpacksBridge] Cleared residual Web god flags from {} ({})",
                player.getGameProfile().getName(), player.getUUID()
            );
        } catch (Throwable ignored) {}
    }

    /** Before vanilla saves players on shutdown, clear transient shadow flags and release view chunks. */
    public void prepareShutdown() {
        if (!server.isSameThread()) {
            server.execute(this::prepareShutdown);
            return;
        }
        for (ShadowHandle handle : List.copyOf(shadowsBySession.values())) {
            if (handle != null && !handle.released && handle.player != null) clearShadowGodFlags(handle.player);
        }
        releaseAllViewChunks();
    }

    public Vec3 bindAccount(UUID uuid, String name, String skinUrl) {
        WebSessionContext ctx = s();
        if (ctx.controlling) exitControlInternal(ctx, false);
        UUID originalAuthUuid = uuid;
        uuid = reconcileOnlineAccountUuid(uuid, name);
        if (uuid != null && !uuid.equals(originalAuthUuid)) {
            WebModpacksBridgeMod.LOGGER.warn(
                "[WebModpacksBridge] Auth returned offline UUID {} for {}; reconciled to server account UUID {}",
                originalAuthUuid, name, uuid
            );
        }
        ctx.activeName = name;
        ctx.activeSkinUrl = skinUrl;
        ctx.loggedIn = true;
        ctx.hasAe2Pos = false;
        ctx.ae2DirectTerminal = false;
        ctx.ae2AccessError = null;

        // Release a shadow owned by this browser session if it was bound to another account.
        ShadowHandle own = shadowsBySession.get(ctx.sessionId);
        if (own != null && (uuid == null || !own.accountUuid.equals(uuid))) {
            releaseShadow(ctx.sessionId, true);
        }

        // Prefer the exact account UUID currently online in a real MC client. On an offline-mode
        // server the Yggdrasil UUID can differ, so fall back to a matching online username.
        ServerPlayer realOnline = getRealOnlinePlayer(uuid);
        UUID effectiveUuid = uuid;
        // Name-based fallback is only safe on offline-mode servers; on an online-mode server it
        // could bind to a different UUID that happens to share the name and lose OP/playerdata.
        if (realOnline == null && !server.usesAuthentication() && name != null && !name.isBlank()) {
            ServerPlayer byName = server.getPlayerList().getPlayerByName(name);
            if (byName != null && !isShadowPlayer(byName)) {
                realOnline = byName;
                effectiveUuid = byName.getUUID();
            }
        }

        // Never keep two headless shadows for one account. A new Web login replaces the old
        // shadow; PlayerList.remove saves its playerdata before the new login loads it.
        ShadowHandle other = effectiveUuid != null ? shadowsByUuid.get(effectiveUuid) : null;
        if (other != null && !other.sessionId.equals(ctx.sessionId)) {
            releaseShadow(other.sessionId, true);
        }

        ctx.activeUuid = effectiveUuid;
        int opLevel = 0;
        try {
            opLevel = Math.max(
                server.getProfilePermissions(new GameProfile(effectiveUuid, name)),
                server.getProfilePermissions(new GameProfile(uuid, name))
            );
        } catch (Throwable ignored) {}
        ctx.opLevel = opLevel;
        if (opLevel < config.creativePermissionLevel) {
            ctx.creative = false;
        }

        try {
            if (server.getProfileCache() != null && name != null && !name.isBlank()) {
                server.getProfileCache().add(new GameProfile(effectiveUuid, name));
            }
        } catch (Throwable ignored) {}

        ServerLevel level = resolveStandingLevel();

        if (realOnline != null) {
            // A real MC client is already online for this account. Do NOT create a second
            // ServerPlayer for the same UUID (vanilla would kick one of them); use a proxy
            // FakePlayer with the real account identity and share the online player's inventory.
            ctx.executionMode = "proxy";
            ctx.hasSavedLocation = true;
            ctx.standingPos = realOnline.position();
            ctx.standingDimension = realOnline.level().dimension().location().toString();
            ctx.bodyPos = ctx.standingPos;
            ctx.bodyDimension = ctx.standingDimension;
            ctx.creative = realOnline.isCreative();
            resolveProxyPlayer(ctx, level, realOnline);
            WebModpacksBridgeMod.LOGGER.info(
                "[WebModpacksBridge] Web session {} bound to online client {} ({}) in proxy mode",
                ctx.sessionId, name, effectiveUuid
            );
            return ctx.standingPos;
        }

        ShadowHandle shadow = ensureShadowPlayer(ctx, effectiveUuid, name, skinUrl);
        if (shadow != null) {
            ctx.executionMode = "shadow";
            ctx.hasSavedLocation = true;
            ctx.standingPos = shadow.player.position();
            ctx.standingDimension = shadow.player.level().dimension().location().toString();
            ctx.bodyPos = ctx.standingPos;
            ctx.bodyDimension = ctx.standingDimension;
            ctx.creative = shadow.player.isCreative();
            WebModpacksBridgeMod.LOGGER.info(
                "[WebModpacksBridge] Web session {} logged in headless real player {} ({})",
                ctx.sessionId, name, effectiveUuid
            );
            return ctx.standingPos;
        }

        // Last-resort fallback: keep the session usable even if the headless login threw.
        ctx.executionMode = "proxy";
        ctx.hasSavedLocation = readPlayerDataPos(effectiveUuid, new String[1]) != null;
        if (ctx.standingPos == null) {
            BlockPos sp = level.getSharedSpawnPos();
            ctx.standingPos = new Vec3(sp.getX() + 0.5, sp.getY() + 1.0, sp.getZ() + 0.5);
        }
        ctx.bodyPos = ctx.standingPos;
        ctx.bodyDimension = ctx.standingDimension;
        ctx.creative = false;
        ServerPlayer proxy = resolveProxyPlayer(ctx, level, null);
        if (proxy != null) proxy.setPos(ctx.standingPos.x, ctx.standingPos.y, ctx.standingPos.z);
        return ctx.standingPos;
    }

    private GameProfile resolveGameProfile(UUID uuid, String name) {
        String safeName = name != null && !name.isBlank() ? name : uuid.toString().substring(0, 8);
        try {
            ProfileResult result = server.getSessionService().fetchProfile(uuid, false);
            if (result != null && result.profile() != null) {
                GameProfile out = new GameProfile(uuid, safeName);
                out.getProperties().putAll(result.profile().getProperties());
                return out;
            }
        } catch (Throwable ignored) {}
        return new GameProfile(uuid, safeName);
    }

    /**
     * Creates and registers a real headless ServerPlayer through the vanilla login flow. This
     * fires PlayerLoggedInEvent and loads/creates playerdata, FTB Teams, SkyblockBuilder state,
     * advancements and stats exactly like a normal client login.
     */
    private ShadowHandle ensureShadowPlayer(WebSessionContext ctx, UUID uuid, String name, String skinUrl) {
        if (uuid == null) return null;
        if (!server.isSameThread()) {
            throw new IllegalStateException("Headless login must run on the server thread");
        }
        ShadowHandle current = shadowsBySession.get(ctx.sessionId);
        if (current != null && current.accountUuid.equals(uuid) && !current.released
            && server.getPlayerList().getPlayer(uuid) == current.player) {
            return current;
        }
        if (current != null) releaseShadow(ctx.sessionId, true);
        ShadowHandle other = shadowsByUuid.get(uuid);
        if (other != null) releaseShadow(other.sessionId, true);
        if (server.getPlayerList().getPlayer(uuid) != null) {
            // A real client (or another shadow) is already online for this UUID; use proxy mode.
            return null;
        }

        ServerPlayer player = null;
        try {
            GameProfile profile = resolveGameProfile(uuid, name);
            HeadlessConnection connection = new HeadlessConnection();
            player = new ServerPlayer(server, server.overworld(), profile, ClientInformation.createDefault());
            CommonListenerCookie cookie = CommonListenerCookie.createInitial(profile, false);
            server.getPlayerList().placeNewPlayer(connection, player, cookie);
            HeadlessGamePacketListener listener = new HeadlessGamePacketListener(
                server, connection, player, cookie, this::onShadowConnectionClosed
            );
            player.connection = listener;
            applyGodMode(player);
            try {
                player.setHealth(player.getMaxHealth());
                player.getFoodData().setFoodLevel(20);
            } catch (Throwable ignored) {}
            ShadowHandle handle = new ShadowHandle(ctx.sessionId, uuid, player);
            shadowsBySession.put(ctx.sessionId, handle);
            shadowsByUuid.put(uuid, handle);
            return handle;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn(
                "[WebModpacksBridge] Headless real player login failed for {} ({}): {}",
                name, uuid, t.toString(), t
            );
            try {
                if (player != null) {
                    if (server.getPlayerList().getPlayer(uuid) == player) server.getPlayerList().remove(player);
                    else player.discard();
                }
            } catch (Throwable ignored) {}
            return null;
        }
    }

    private void onShadowConnectionClosed(ServerPlayer player) {
        if (player == null) return;
        if (!server.isSameThread()) {
            server.execute(() -> onShadowConnectionClosed(player));
            return;
        }
        ShadowHandle handle = shadowsByUuid.get(player.getUUID());
        if (handle == null || handle.player != player) return;
        releaseShadowHandle(handle, true);
        WebSessionContext ctx = sessionManager.getExisting(handle.sessionId);
        if (ctx != null && ctx.loggedIn && handle.accountUuid.equals(ctx.activeUuid)) {
            exitControlInternal(ctx, true);
            ctx.executionMode = "proxy";
            ServerPlayer real = getRealOnlinePlayer(handle.accountUuid);
            if (real != null) {
                ctx.standingPos = real.position();
                ctx.standingDimension = real.level().dimension().location().toString();
                resolveProxyPlayer(ctx, real.serverLevel(), real);
                WebModpacksBridgeMod.LOGGER.info(
                    "[WebModpacksBridge] Session {} switched to proxy mode (real client online)",
                    ctx.sessionId
                );
            } else {
                // The real client is in the middle of completing its login; the next server tick
                // binds the proxy to it, or recreates a shadow if no real client arrives.
                WebModpacksBridgeMod.LOGGER.info(
                    "[WebModpacksBridge] Headless player {} disconnected; session {} waiting for handover",
                    handle.accountUuid, ctx.sessionId
                );
            }
        }
    }

    private void releaseShadow(String sessionId, boolean removeFromList) {
        if (sessionId == null) return;
        ShadowHandle handle = shadowsBySession.get(sessionId);
        if (handle != null) releaseShadowHandle(handle, removeFromList);
    }

    private void releaseShadowHandle(ShadowHandle handle, boolean removeFromList) {
        if (handle == null || handle.released) return;
        handle.released = true;
        try {
            if (handle.player != null) clearShadowGodFlags(handle.player);
        } catch (Throwable ignored) {}
        shadowsBySession.remove(handle.sessionId, handle);
        shadowsByUuid.remove(handle.accountUuid, handle);
        if (!removeFromList) return;
        Runnable remove = () -> {
            try {
                if (server.getPlayerList().getPlayer(handle.accountUuid) == handle.player) {
                    server.getPlayerList().remove(handle.player);
                }
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn(
                    "[WebModpacksBridge] Failed to remove headless player {}: {}",
                    handle.accountUuid, t.toString()
                );
            }
        };
        if (server.isSameThread()) remove.run();
        else server.execute(remove);
    }

    public void endSession(String sessionId) {
        if (sessionId == null) return;
        if (!server.isSameThread()) {
            server.execute(() -> endSession(sessionId));
            return;
        }
        WebSessionContext ctx = sessionManager.getExisting(sessionId);
        if (ctx != null) {
            exitControlInternal(ctx, false);
            flushProxyForContext(ctx);
        }
        releaseShadow(sessionId, true);
        proxyExecutors.remove(sessionId);
        releaseViewChunks(sessionId);
        if (ctx != null) ctx.clearAccount(config.dimension);
    }

    private void applyGodMode(ServerPlayer player) {
        if (player == null) return;
        if (isShadowPlayer(player)) {
            // Never persist god flags into real playerdata. Shadow damage is cancelled transiently
            // by WebModpacksBridgeMod's LivingIncomingDamageEvent handler, and the body anchor
            // keeps the real entity in place without saving NoGravity/Invulnerable.
            clearShadowGodFlags(player);
            return;
        }
        try {
            // Proxy FakePlayer is transient and never saved to playerdata.
            player.setInvulnerable(true);
            player.getAbilities().invulnerable = true;
            player.setNoGravity(true);
        } catch (Throwable ignored) {}
    }

    public boolean isShadowPlayer(ServerPlayer player) {
        if (player == null) return false;
        ShadowHandle handle = shadowsByUuid.get(player.getUUID());
        if (handle != null && handle.player == player) return true;
        return player.connection instanceof HeadlessGamePacketListener;
    }

    /** True when {@code player} is the executor entity of the active logged-in Web session (shadow or proxy). */
    public WebSessionContext findActiveWebSession(ServerPlayer player) {
        if (player == null) return null;
        for (WebSessionContext c : sessionManager.allSessions()) {
            if (c != null && c.loggedIn && c.activeUuid != null && c.activeUuid.equals(player.getUUID())
                && ("shadow".equals(c.executionMode) || "proxy".equals(c.executionMode))) {
                return c;
            }
        }
        return null;
    }

    public boolean isActiveWebExecutor(ServerPlayer player) {
        return findActiveWebSession(player) != null;
    }

    public ServerPlayer getRealOnlinePlayer(UUID uuid) {
        if (uuid == null) return null;
        ServerPlayer online = server.getPlayerList().getPlayer(uuid);
        if (online == null || isShadowPlayer(online)) return null;
        return online;
    }

    public String getExecutionMode() {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) return "guest";
        return ctx.executionMode;
    }

    // ---------------------------------------------------------------------------------------------
    // Web player entity control: right-click select / click-to-move / first-person WASD gameplay.
    // The shadow player is a real ServerPlayer, so vanilla server-side travel physics (collision,
    // gravity, jumping, sprinting) moves the authoritative entity once its input fields are set.
    // ---------------------------------------------------------------------------------------------

    public boolean hasControllingSession() {
        for (WebSessionContext c : sessionManager.sessionsSnapshot()) {
            if (c != null && c.loggedIn && c.controlling && "shadow".equals(c.executionMode)) return true;
        }
        return false;
    }

    public boolean isControlling() {
        WebSessionContext ctx = s();
        return ctx != null && ctx.loggedIn && ctx.controlling;
    }

    /** Explicitly leave entity control (e.g. before a map teleport moves the free camera). */
    public void exitControl() {
        exitControlInternal(s(), true);
    }

    public JsonObject playerControlRpc(JsonObject params) {
        WebSessionContext ctx = s();
        String action = params.has("action") && !params.get("action").isJsonNull()
            ? params.get("action").getAsString() : "enter";
        JsonObject out = new JsonObject();
        if ("exit".equalsIgnoreCase(action)) {
            exitControlInternal(ctx, true);
            out.addProperty("ok", true);
            out.addProperty("controlling", false);
            out.addProperty("mode", "off");
            return out;
        }
        if (!ctx.loggedIn || ctx.activeUuid == null) {
            throw new IllegalStateException("请先登录账号再控制角色");
        }
        if (!"shadow".equals(ctx.executionMode)) {
            throw new IllegalStateException("真实 MC 客户端正在线，无法由网页接管该角色");
        }
        ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
        if (handle == null || handle.released || handle.player == null) {
            throw new IllegalStateException("网页角色实体尚未就绪，请稍后重试");
        }
        ServerPlayer player = handle.player;
        String mode = params.has("mode") && !params.get("mode").isJsonNull()
            ? params.get("mode").getAsString() : "follow";
        mode = "firstPerson".equals(mode) ? "firstPerson" : "follow";
        boolean wasControlling = ctx.controlling;
        ctx.controlling = true;
        ctx.controlMode = mode;
        ctx.controlKeepSelected = "follow".equals(mode);
        ctx.movingTo = false;
        ctx.movePath = null;
        ctx.movePathIndex = 0;
        ctx.moveStuckTicks = 0;
        ctx.inputForward = 0f;
        ctx.inputStrafe = 0f;
        ctx.inputJump = false;
        ctx.inputSneak = false;
        ctx.inputSprint = false;
        ctx.inputSeq = 0;
        ctx.lastInputMs = System.currentTimeMillis();
        player.setJumping(false);
        player.setSprinting(false);
        player.setShiftKeyDown(false);
        player.zza = 0f;
        player.xxa = 0f;
        if (!wasControlling) player.setDeltaMovement(Vec3.ZERO);
        float yaw = params.has("yaw") && !params.get("yaw").isJsonNull()
            ? (float) params.get("yaw").getAsDouble() : player.getYRot();
        float pitch = params.has("pitch") && !params.get("pitch").isJsonNull()
            ? (float) params.get("pitch").getAsDouble() : player.getXRot();
        yaw = normalizeYaw(yaw);
        pitch = clampFloat(pitch, -90f, 90f);
        ctx.controlYaw = yaw;
        ctx.controlPitch = pitch;
        if ("firstPerson".equals(mode) || params.has("yaw") || params.has("pitch")) {
            applyPlayerRotation(player, yaw, pitch);
        }
        syncControlledBody(ctx, player);
        out.addProperty("ok", true);
        out.addProperty("controlling", true);
        out.addProperty("mode", mode);
        sendControlState(ctx, player, 0);
        return out;
    }

    public JsonObject playerMoveToRpc(JsonObject params) {
        WebSessionContext ctx = s();
        JsonObject out = new JsonObject();
        if (!ctx.loggedIn || ctx.activeUuid == null) {
            throw new IllegalStateException("请先登录账号再指挥角色移动");
        }
        if (!"shadow".equals(ctx.executionMode)) {
            throw new IllegalStateException("真实 MC 客户端正在线，无法由网页接管该角色");
        }
        if (ctx.controlling && "firstPerson".equals(ctx.controlMode)) {
            throw new IllegalStateException("第一视角下请使用 WASD 移动");
        }
        ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
        if (handle == null || handle.released || handle.player == null) {
            out.addProperty("ok", false);
            out.addProperty("message", "角色实体尚未就绪");
            return out;
        }
        ServerPlayer player = handle.player;
        boolean wasControlling = ctx.controlling;
        if (!wasControlling) {
            // One-shot RTS command straight from free camera: no selection step required.
            ctx.controlling = true;
            ctx.controlMode = "follow";
            ctx.controlKeepSelected = false;
            ctx.inputForward = 0f;
            ctx.inputStrafe = 0f;
            ctx.inputJump = false;
            ctx.inputSneak = false;
            ctx.inputSprint = false;
            ctx.inputSeq = 0;
            ctx.lastInputMs = System.currentTimeMillis();
            player.setJumping(false);
            player.setSprinting(false);
            player.setShiftKeyDown(false);
            player.zza = 0f;
            player.xxa = 0f;
            player.setDeltaMovement(Vec3.ZERO);
            syncControlledBody(ctx, player);
        }
        // Direct commands are one-shot: after arriving or getting stuck the entity returns to idle.
        ctx.controlKeepSelected = false;
        ServerLevel level = player.serverLevel();
        double tx = params.has("x") && !params.get("x").isJsonNull() ? params.get("x").getAsDouble() : player.getX();
        double ty = params.has("y") && !params.get("y").isJsonNull() ? params.get("y").getAsDouble() : player.getY();
        double tz = params.has("z") && !params.get("z").isJsonNull() ? params.get("z").getAsDouble() : player.getZ();
        GroundPathfinder.Point start = new GroundPathfinder.Point(
            (int) Math.floor(player.getX()),
            (int) Math.floor(player.getY() + 0.1),
            (int) Math.floor(player.getZ())
        );
        GroundPathfinder.Point goal = new GroundPathfinder.Point(
            (int) Math.floor(tx), (int) Math.floor(ty), (int) Math.floor(tz)
        );
        List<GroundPathfinder.Point> path = GroundPathfinder.findPath(level, start, goal, 16000, 128.0);
        if (path == null) {
            ctx.movingTo = false;
            ctx.movePath = null;
            ctx.movePathIndex = 0;
            ctx.moveStuckTicks = 0;
            exitControlInternal(ctx, true);
            out.addProperty("ok", false);
            out.addProperty("message", "无法到达该位置（被阻挡、悬空或超出 128 格范围）");
            return out;
        }
        ctx.movePath = path;
        ctx.movePathIndex = 1;
        ctx.moveStuckTicks = 0;
        ctx.moveLastX = player.getX();
        ctx.moveLastZ = player.getZ();
        ctx.movingTo = path.size() > 1;
        out.addProperty("ok", true);
        out.addProperty("pathLength", Math.max(0, path.size() - 1));
        out.addProperty("arrived", !ctx.movingTo);
        if (!ctx.movingTo) {
            out.addProperty("message", "已在该位置");
            exitControlInternal(ctx, true);
        } else {
            sendControlState(ctx, player, 0);
        }
        return out;
    }

    public JsonObject playerStopMoveRpc(JsonObject params) {
        WebSessionContext ctx = s();
        JsonObject out = new JsonObject();
        if (!ctx.controlling || !"follow".equals(ctx.controlMode)) {
            out.addProperty("ok", true);
            out.addProperty("stopped", false);
            return out;
        }
        ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
        ServerPlayer player = handle != null && !handle.released ? handle.player : null;
        ctx.movingTo = false;
        ctx.movePath = null;
        ctx.movePathIndex = 0;
        ctx.moveStuckTicks = 0;
        if (player != null) {
            player.zza = 0f;
            player.xxa = 0f;
            player.setJumping(false);
            player.setSprinting(false);
            player.setShiftKeyDown(false);
            Vec3 dm = player.getDeltaMovement();
            player.setDeltaMovement(0.0, Math.min(0.0, dm.y), 0.0);
            syncControlledBody(ctx, player);
        }
        if (!ctx.controlKeepSelected) {
            exitControlInternal(ctx, true);
        } else if (player != null) {
            sendControlState(ctx, player, 0);
        }
        out.addProperty("ok", true);
        out.addProperty("stopped", true);
        return out;
    }

    public JsonObject playerInputRpc(JsonObject params) {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) throw new IllegalStateException("请先登录账号");
        JsonObject out = new JsonObject();
        if (!ctx.controlling || !"firstPerson".equals(ctx.controlMode)) {
            out.addProperty("ok", false);
            out.addProperty("ignored", true);
            return out;
        }
        ctx.inputForward = clampFloat(paramFloat(params, "forward", 0f), -1f, 1f);
        ctx.inputStrafe = clampFloat(paramFloat(params, "strafe", 0f), -1f, 1f);
        ctx.inputJump = paramBool(params, "jump", false);
        ctx.inputSneak = paramBool(params, "sneak", false);
        ctx.inputSprint = paramBool(params, "sprint", false);
        if (params.has("yaw") && !params.get("yaw").isJsonNull()) {
            ctx.controlYaw = normalizeYaw((float) params.get("yaw").getAsDouble());
        }
        if (params.has("pitch") && !params.get("pitch").isJsonNull()) {
            ctx.controlPitch = clampFloat((float) params.get("pitch").getAsDouble(), -90f, 90f);
        }
        if (params.has("seq") && !params.get("seq").isJsonNull()) {
            ctx.inputSeq = params.get("seq").getAsInt();
        }
        ctx.lastInputMs = System.currentTimeMillis();
        out.addProperty("ok", true);
        out.addProperty("seq", ctx.inputSeq);
        return out;
    }

    private void exitControlInternal(WebSessionContext ctx, boolean notify) {
        if (ctx == null) return;
        boolean was = ctx.controlling;
        boolean wasFirstPerson = "firstPerson".equals(ctx.controlMode);
        ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
        ServerPlayer player = handle != null && !handle.released ? handle.player : null;
        ctx.controlling = false;
        ctx.controlMode = "off";
        ctx.controlKeepSelected = false;
        ctx.movingTo = false;
        ctx.movePath = null;
        ctx.movePathIndex = 0;
        ctx.moveStuckTicks = 0;
        ctx.inputForward = 0f;
        ctx.inputStrafe = 0f;
        ctx.inputJump = false;
        ctx.inputSneak = false;
        ctx.inputSprint = false;
        ctx.inputSeq = 0;
        if (player != null) {
            player.zza = 0f;
            player.xxa = 0f;
            player.setJumping(false);
            player.setSprinting(false);
            player.setShiftKeyDown(false);
            Vec3 dm = player.getDeltaMovement();
            player.setDeltaMovement(0.0, Math.min(0.0, dm.y), 0.0);
            if (was) syncControlledBody(ctx, player);
        }
        if (wasFirstPerson) {
            // Leaving first person: the free camera resumes where the body stands.
            if (ctx.bodyPos != null) {
                ctx.standingPos = ctx.bodyPos;
                ctx.standingDimension = ctx.bodyDimension;
            } else if (player != null) {
                ctx.standingPos = player.position();
                ctx.standingDimension = player.level().dimension().location().toString();
            }
        }
        ctx.hasControlStateSnapshot = false;
        if (notify && was) sendControlState(ctx, player, 0);
    }

    private static void syncControlledBody(WebSessionContext ctx, ServerPlayer player) {
        if (ctx == null || player == null) return;
        Vec3 pos = player.position();
        String dim = player.level().dimension().location().toString();
        ctx.bodyPos = pos;
        ctx.bodyDimension = dim;
        // Only first-person gameplay owns the camera origin. During RTS movement the free camera
        // keeps its own standingPos so the player can look around and build independently.
        if ("firstPerson".equals(ctx.controlMode)) {
            ctx.standingPos = pos;
            ctx.standingDimension = dim;
        }
    }

    private void sendControlState(WebSessionContext ctx, ServerPlayer player, int status) {
        if (controlBroadcaster == null || ctx == null) return;
        JsonObject o = new JsonObject();
        o.addProperty("controlling", ctx.controlling);
        o.addProperty("mode", ctx.controlMode);
        o.addProperty("uuid", ctx.activeUuid != null ? ctx.activeUuid.toString() : "");
        double x = 0.0, y = 0.0, z = 0.0;
        float yaw = 0f, pitch = 0f;
        boolean onGround = false;
        String dim = ctx.bodyDimension != null ? ctx.bodyDimension : "minecraft:overworld";
        if (player != null) {
            x = player.getX();
            y = player.getY();
            z = player.getZ();
            yaw = player.getYRot();
            pitch = player.getXRot();
            onGround = player.onGround();
            dim = player.level().dimension().location().toString();
        } else if (ctx.bodyPos != null) {
            x = ctx.bodyPos.x;
            y = ctx.bodyPos.y;
            z = ctx.bodyPos.z;
            yaw = ctx.controlYaw;
            pitch = ctx.controlPitch;
        }
        o.addProperty("x", Math.round(x * 1000.0) / 1000.0);
        o.addProperty("y", Math.round(y * 1000.0) / 1000.0);
        o.addProperty("z", Math.round(z * 1000.0) / 1000.0);
        o.addProperty("yaw", Math.round(normalizeYaw(yaw) * 100.0) / 100.0);
        o.addProperty("pitch", Math.round(pitch * 100.0) / 100.0);
        o.addProperty("dimension", dim);
        o.addProperty("moving", ctx.movingTo);
        o.addProperty("selected", ctx.controlKeepSelected);
        o.addProperty("onGround", onGround);
        o.addProperty("seq", ctx.inputSeq);
        if (status == 1) o.addProperty("arrived", true);
        if (status == 2) o.addProperty("stuck", true);
        ctx.lastControlStateMs = System.currentTimeMillis();
        ctx.hasControlStateSnapshot = true;
        ctx.lastControlStateX = x;
        ctx.lastControlStateY = y;
        ctx.lastControlStateZ = z;
        ctx.lastControlStateYaw = normalizeYaw(yaw);
        ctx.lastControlStatePitch = pitch;
        controlBroadcaster.accept(ctx.sessionId, o);
    }

    /**
     * Called right before the shadow player's vanilla tick while a Web session controls it.
     * @return 0 = normal/moving, 1 = click-to-move arrived this tick, 2 = path blocked (stuck).
     */
    private int prepareControlledTick(WebSessionContext ctx, ServerPlayer player) {
        if (player == null || !player.isAlive()) return 0;
        try {
            if (player.isPassenger()) player.stopRiding();
        } catch (Throwable ignored) {}
        ServerLevel level = player.serverLevel();
        long now = System.currentTimeMillis();
        if ("firstPerson".equals(ctx.controlMode)) {
            boolean fresh = now - ctx.lastInputMs <= 900L;
            float forward = fresh ? clampFloat(ctx.inputForward, -1f, 1f) : 0f;
            float strafe = fresh ? clampFloat(ctx.inputStrafe, -1f, 1f) : 0f;
            boolean jump = fresh && ctx.inputJump;
            boolean sneak = fresh && ctx.inputSneak;
            boolean sprint = fresh && ctx.inputSprint;
            float yaw = normalizeYaw(ctx.controlYaw);
            float pitch = clampFloat(ctx.controlPitch, -90f, 90f);
            applyPlayerRotation(player, yaw, pitch);
            // Vanilla clients scale movement input by 0.3 while sneaking before sending it.
            float inputScale = sneak ? 0.3f : 1f;
            player.zza = forward * inputScale;
            // Web strafe is right-positive; vanilla xxa is left-positive.
            player.xxa = -strafe * inputScale;
            player.setShiftKeyDown(sneak);
            player.setSprinting(sprint && forward > 0.1f && !sneak);
            boolean autoJump = false;
            if (forward > 0.1f && player.onGround() && player.horizontalCollision) {
                double yawRad = Math.toRadians(yaw);
                double dirX = -Math.sin(yawRad) * forward - Math.cos(yawRad) * strafe;
                double dirZ = Math.cos(yawRad) * forward - Math.sin(yawRad) * strafe;
                autoJump = canStepUp(level, player, dirX, dirZ);
            }
            player.setJumping(jump || autoJump);
            return 0;
        }
        player.setShiftKeyDown(false);
        if ("follow".equals(ctx.controlMode) && ctx.movingTo && ctx.movePath != null) {
            return steerAlongPath(ctx, player, level);
        }
        player.zza = 0f;
        player.xxa = 0f;
        player.setJumping(false);
        player.setSprinting(false);
        return 0;
    }

    private int steerAlongPath(WebSessionContext ctx, ServerPlayer player, ServerLevel level) {
        List<GroundPathfinder.Point> path = ctx.movePath;
        if (path == null || path.isEmpty()) {
            ctx.movingTo = false;
            return 0;
        }
        int idx = Math.max(1, ctx.movePathIndex);
        while (idx < path.size()) {
            GroundPathfinder.Point wp = path.get(idx);
            double dx = (wp.x() + 0.5) - player.getX();
            double dz = (wp.z() + 0.5) - player.getZ();
            double horizSq = dx * dx + dz * dz;
            if (horizSq < 0.30 * 0.30 && player.getY() >= wp.y() - 0.75) {
                idx++;
                continue;
            }
            break;
        }
        ctx.movePathIndex = idx;
        if (idx >= path.size()) {
            ctx.movingTo = false;
            ctx.movePath = null;
            ctx.movePathIndex = 0;
            ctx.moveStuckTicks = 0;
            player.zza = 0f;
            player.xxa = 0f;
            player.setJumping(false);
            player.setSprinting(false);
            Vec3 dm = player.getDeltaMovement();
            player.setDeltaMovement(0.0, dm.y, 0.0);
            return 1;
        }
        GroundPathfinder.Point wp = path.get(idx);
        double dx = (wp.x() + 0.5) - player.getX();
        double dz = (wp.z() + 0.5) - player.getZ();
        double horiz = Math.hypot(dx, dz);
        if (horiz < 1e-4) {
            player.zza = 0f;
            return 0;
        }
        float desiredYaw = (float) Math.toDegrees(Math.atan2(-dx, dz));
        float nextYaw = approachAngle(player.getYRot(), desiredYaw, 28f);
        applyPlayerRotation(player, nextYaw, 0f);
        ctx.controlYaw = nextYaw;
        ctx.controlPitch = 0f;
        // Turn in place first when the target is behind us so we never walk off the path.
        boolean facingTarget = Math.abs(angleDelta(nextYaw, desiredYaw)) <= 75f;
        player.zza = facingTarget ? 1.0f : 0.0f;
        player.xxa = 0f;
        player.setSprinting(facingTarget);
        player.setShiftKeyDown(false);
        boolean autoJump = player.onGround() && player.horizontalCollision && canStepUp(level, player, dx, dz);
        player.setJumping(autoJump);
        double moved = Math.hypot(player.getX() - ctx.moveLastX, player.getZ() - ctx.moveLastZ);
        if (moved < 0.002) {
            ctx.moveStuckTicks++;
        } else {
            ctx.moveStuckTicks = 0;
            ctx.moveLastX = player.getX();
            ctx.moveLastZ = player.getZ();
        }
        if (ctx.moveStuckTicks > 50) {
            ctx.movingTo = false;
            ctx.movePath = null;
            ctx.movePathIndex = 0;
            ctx.moveStuckTicks = 0;
            player.zza = 0f;
            player.xxa = 0f;
            player.setJumping(false);
            player.setSprinting(false);
            Vec3 dm = player.getDeltaMovement();
            player.setDeltaMovement(0.0, dm.y, 0.0);
            return 2;
        }
        return 0;
    }

    private void afterControlledTick(WebSessionContext ctx, ServerPlayer player, int status) {
        if (player == null) return;
        syncControlledBody(ctx, player);
        ctx.creative = player.isCreative();
        if ("firstPerson".equals(ctx.controlMode)) {
            try {
                updateViewChunks(ctx.sessionId, player.serverLevel(), (int) Math.floor(player.getX()), (int) Math.floor(player.getZ()));
            } catch (Throwable ignored) {}
        }
        // Throttle player.moved: stream immediately while the body moves or turns, but fall back
        // to a 5 Hz heartbeat when idle so a standing first-person session does not spam packets.
        boolean shouldSend = status != 0 || !ctx.hasControlStateSnapshot;
        if (!shouldSend) {
            long now = System.currentTimeMillis();
            double dx = player.getX() - ctx.lastControlStateX;
            double dy = player.getY() - ctx.lastControlStateY;
            double dz = player.getZ() - ctx.lastControlStateZ;
            double movedSq = dx * dx + dy * dy + dz * dz;
            float yawDiff = Math.abs(angleDelta(ctx.lastControlStateYaw, normalizeYaw(player.getYRot())));
            float pitchDiff = Math.abs(player.getXRot() - ctx.lastControlStatePitch);
            shouldSend = movedSq > 0.0001 || yawDiff > 0.5f || pitchDiff > 0.5f
                || (now - ctx.lastControlStateMs) >= 200L;
        }
        if (shouldSend) sendControlState(ctx, player, status);
        if (status != 0 && "follow".equals(ctx.controlMode) && !ctx.controlKeepSelected) {
            // One-shot RTS command finished (arrived or stuck): return the entity to idle.
            exitControlInternal(ctx, true);
        }
    }

    private static boolean canStepUp(ServerLevel level, ServerPlayer player, double dirX, double dirZ) {
        double len = Math.hypot(dirX, dirZ);
        if (len < 1e-4) return false;
        dirX /= len;
        dirZ /= len;
        BlockPos ahead = BlockPos.containing(player.getX() + dirX * 0.62, player.getY() + 0.1, player.getZ() + dirZ * 0.62);
        BlockState st = level.getBlockState(ahead);
        if (st.getCollisionShape(level, ahead).isEmpty()) return false;
        BlockPos up1 = ahead.above();
        BlockPos up2 = up1.above();
        return level.getBlockState(up1).getCollisionShape(level, up1).isEmpty()
            && level.getBlockState(up2).getCollisionShape(level, up2).isEmpty();
    }

    private static void applyPlayerRotation(ServerPlayer player, float yaw, float pitch) {
        player.setYRot(yaw);
        player.setXRot(pitch);
        player.setYHeadRot(yaw);
        player.setYBodyRot(yaw);
    }

    private static float normalizeYaw(float yaw) {
        float y = yaw % 360f;
        if (y >= 180f) y -= 360f;
        if (y < -180f) y += 360f;
        return y;
    }

    private static float angleDelta(float from, float to) {
        float delta = to - from;
        return ((delta + 180f) % 360f + 360f) % 360f - 180f;
    }

    private static float approachAngle(float current, float target, float maxStep) {
        float delta = angleDelta(current, target);
        if (Math.abs(delta) <= maxStep) return normalizeYaw(target);
        return normalizeYaw(current + Math.signum(delta) * maxStep);
    }

    private static float clampFloat(float value, float min, float max) {
        return Math.max(min, Math.min(max, value));
    }

    private static float paramFloat(JsonObject params, String key, float fallback) {
        try {
            if (params.has(key) && !params.get(key).isJsonNull()) return params.get(key).getAsFloat();
        } catch (Throwable ignored) {}
        return fallback;
    }

    private static boolean paramBool(JsonObject params, String key, boolean fallback) {
        try {
            if (params.has(key) && !params.get(key).isJsonNull()) return params.get(key).getAsBoolean();
        } catch (Throwable ignored) {}
        return fallback;
    }

    public void setAuthProvider(String provider) {
        WebSessionContext ctx = s();
        ctx.authProvider = (provider != null && !provider.isBlank()) ? provider : "yggdrasil";
    }

    public String getAuthProvider() {
        WebSessionContext ctx = s();
        return (ctx.authProvider != null && !ctx.authProvider.isBlank()) ? ctx.authProvider : "yggdrasil";
    }

    public void clearBoundAccount() {
        WebSessionContext ctx = s();
        exitControlInternal(ctx, true);
        releaseShadow(ctx.sessionId, true);
        proxyExecutors.remove(ctx.sessionId);
        releaseViewChunks(ctx.sessionId);
        ctx.clearAccount(config.dimension);
    }

    public void restoreIdleSpectator(ServerPlayer player) {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) return;
        if ("shadow".equals(ctx.executionMode)) {
            Vec3 anchor = ctx.bodyPos != null ? ctx.bodyPos : ctx.standingPos;
            String dim = ctx.bodyPos != null ? ctx.bodyDimension : ctx.standingDimension;
            if (anchor == null) return;
            if (ctx.controlling) {
                // Controlled entity: actions temporarily move the body for interaction reach;
                // put it back at its tick position without wiping movement velocity.
                ServerLevel target = player.serverLevel();
                if (dim != null && !dim.isBlank()) {
                    ResourceLocation rl = ResourceLocation.tryParse(dim);
                    if (rl != null) {
                        ServerLevel resolved = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
                        if (resolved != null) target = resolved;
                    }
                }
                if (target != player.serverLevel()) {
                    player.teleportTo(target, anchor.x, anchor.y, anchor.z, player.getYRot(), player.getXRot());
                } else {
                    player.setPos(anchor.x, anchor.y, anchor.z);
                }
            } else {
                moveShadowPlayer(player, anchor, dim);
            }
        } else {
            Vec3 anchor = ctx.bodyPos != null ? ctx.bodyPos : ctx.standingPos;
            if (anchor != null) player.setPos(anchor.x, anchor.y, anchor.z);
        }
    }

    public void syncPlayerForAction(ServerPlayer player, BlockPos pos) {
        WebSessionContext ctx = s();
        player.getInventory().selected = ctx.selectedHotbar;
        player.getAbilities().instabuild = ctx.creative;
        player.setPos(pos.getX() + 0.5, pos.getY() + 1.0, pos.getZ() + 0.5);
        player.setOnGround(true);
        player.setSwimming(false);
    }

    public PlayerContextService(MinecraftServer server, BridgeConfig config, SessionManager sessionManager) {
        this.server = server;
        this.config = config;
        this.sessionManager = sessionManager;
    }

    /** Real logged-in account identity (read-only for permissions, teams, quests, and skin head). */
    public UUID getAccountUuid() {
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.activeUuid != null) return ctx.activeUuid;
        return UUID.nameUUIDFromBytes(("WebGuest:" + ctx.sessionId).getBytes(StandardCharsets.UTF_8));
    }

    public String getAccountName() {
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.activeName != null && !ctx.activeName.isBlank()) return ctx.activeName;
        return ctx.guestName;
    }

    public GameProfile getAccountProfile() {
        return new GameProfile(getAccountUuid(), getAccountName());
    }

    private GameProfile getGuestExecutorProfile(WebSessionContext ctx) {
        UUID guestUuid = UUID.nameUUIDFromBytes(("WebGuest:" + ctx.sessionId).getBytes(StandardCharsets.UTF_8));
        UUID execUuid = UUID.nameUUIDFromBytes(("WebModpacksExecutor:" + guestUuid).getBytes(StandardCharsets.UTF_8));
        String baseName = ctx.guestName;
        String execName = (baseName.length() > 12 ? baseName.substring(0, 12) : baseName) + "_Web";
        return new GameProfile(execUuid, execName);
    }

    /**
     * Proxy identity for fallback mode: the FakePlayer carries the real account UUID/name, so
     * command sources, FTB Teams, FTB Chunks and SkyblockBuilder resolve the real player's team.
     * Guests keep the isolated derived identity.
     */
    public GameProfile getExecutorProfile() {
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.activeUuid != null) {
            String name = ctx.activeName != null && !ctx.activeName.isBlank()
                ? ctx.activeName : ctx.activeUuid.toString().substring(0, 8);
            return new GameProfile(ctx.activeUuid, name);
        }
        return getGuestExecutorProfile(ctx);
    }

    private ServerPlayer resolveProxyPlayer(WebSessionContext ctx, ServerLevel level, ServerPlayer realOnline) {
        if (ctx.activeUuid == null) {
            ServerPlayer guest = FakePlayerFactory.get(level, getGuestExecutorProfile(ctx));
            if (config.guestSpawnEditEnabled) ensureGuestPalette(guest);
            return guest;
        }
        String name = ctx.activeName != null && !ctx.activeName.isBlank()
            ? ctx.activeName : ctx.activeUuid.toString().substring(0, 8);
        ServerPlayer proxy = FakePlayerFactory.get(level, new GameProfile(ctx.activeUuid, name));
        applyGodMode(proxy);
        if (realOnline != null) {
            bindProxyInventory(proxy, realOnline);
            syncProxyVitalsFromReal(proxy, realOnline);
            try {
                proxy.setPos(realOnline.getX(), realOnline.getY(), realOnline.getZ());
                proxy.setYRot(realOnline.getYRot());
                proxy.setXRot(realOnline.getXRot());
                proxy.setYHeadRot(realOnline.getYHeadRot());
            } catch (Throwable ignored) {}
        }
        proxyExecutors.put(ctx.sessionId, proxy);
        return proxy;
    }

    /** Shares the real online player's main inventory and ender chest with the proxy FakePlayer. */
    private void bindProxyInventory(ServerPlayer proxy, ServerPlayer real) {
        if (proxy == null || real == null || proxy == real) return;
        try {
            if (proxy.getInventory() != real.getInventory() && PLAYER_INVENTORY_FIELD != null) {
                PLAYER_INVENTORY_FIELD.set(proxy, real.getInventory());
            }
            if (proxy.getEnderChestInventory() != real.getEnderChestInventory() && PLAYER_ENDER_CHEST_FIELD != null) {
                PLAYER_ENDER_CHEST_FIELD.set(proxy, real.getEnderChestInventory());
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] Proxy inventory share failed: {}", t.toString());
        }
    }

    private boolean sharesInventory(ServerPlayer proxy, ServerPlayer real) {
        return proxy != null && real != null
            && proxy.getInventory() == real.getInventory()
            && proxy.getEnderChestInventory() == real.getEnderChestInventory();
    }

    private void syncProxyVitalsFromReal(ServerPlayer proxy, ServerPlayer real) {
        if (proxy == null || real == null) return;
        try {
            proxy.experienceLevel = real.experienceLevel;
            proxy.experienceProgress = real.experienceProgress;
            proxy.totalExperience = real.totalExperience;
        } catch (Throwable ignored) {}
    }

    private void copyInventoryState(ServerPlayer from, ServerPlayer to) {
        if (from == null || to == null || from == to) return;
        try {
            ListTag invTag = from.getInventory().save(new ListTag());
            to.getInventory().load(invTag);
            ListTag enderTag = from.getEnderChestInventory().createTag(from.level().registryAccess());
            to.getEnderChestInventory().fromTag(enderTag, to.level().registryAccess());
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] Proxy inventory copy failed: {}", t.toString());
        }
    }

    private void flushProxyForContext(WebSessionContext ctx) {
        if (ctx == null || !ctx.loggedIn || ctx.activeUuid == null) return;
        ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
        if (real == null) return;
        String name = ctx.activeName != null && !ctx.activeName.isBlank()
            ? ctx.activeName : ctx.activeUuid.toString().substring(0, 8);
        ServerPlayer proxy = proxyExecutors.get(ctx.sessionId);
        if (proxy == null) {
            proxy = FakePlayerFactory.get(real.serverLevel(), new GameProfile(ctx.activeUuid, name));
        }
        if (!sharesInventory(proxy, real)) copyInventoryState(proxy, real);
        try {
            real.experienceLevel = proxy.experienceLevel;
            real.experienceProgress = proxy.experienceProgress;
            real.totalExperience = proxy.totalExperience;
        } catch (Throwable ignored) {}
    }

    /** Called around every RPC so the fallback proxy sees the online client's latest inventory/XP. */
    public void beforeAction() {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn || ctx.activeUuid == null || !"proxy".equals(ctx.executionMode)) return;
        ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
        if (real == null) return;
        ServerPlayer proxy = resolveProxyPlayer(ctx, real.serverLevel(), real);
        if (!sharesInventory(proxy, real)) copyInventoryState(real, proxy);
    }

    public void afterAction() {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn || ctx.activeUuid == null || !"proxy".equals(ctx.executionMode)) return;
        flushProxyForContext(ctx);
    }

    public ServerPlayer resolvePlayer(ServerLevel level) {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) {
            ServerPlayer guest = FakePlayerFactory.get(level, getGuestExecutorProfile(ctx));
            if (config.guestSpawnEditEnabled) ensureGuestPalette(guest);
            return guest;
        }
        if ("shadow".equals(ctx.executionMode) && ctx.activeUuid != null) {
            ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
            if (handle != null && !handle.released && handle.accountUuid.equals(ctx.activeUuid)
                && server.getPlayerList().getPlayer(ctx.activeUuid) == handle.player) {
                applyGodMode(handle.player);
                return handle.player;
            }
        }
        ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
        if (real == null && "proxy".equals(ctx.executionMode) && ctx.activeUuid != null) {
            ShadowHandle shadow = ensureShadowPlayer(ctx, ctx.activeUuid, ctx.activeName, ctx.activeSkinUrl);
            if (shadow != null) return shadow.player;
        }
        return resolveProxyPlayer(ctx, level, real);
    }

    /** Shadow lifecycle + real/proxy handover reconciliation, run once per server tick. */
    public void tick() {
        if (!server.isSameThread()) return;
        for (WebSessionContext ctx : sessionManager.sessionsSnapshot()) {
            if (!ctx.loggedIn || ctx.activeUuid == null) continue;
            if ("shadow".equals(ctx.executionMode)) {
                ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
                boolean alive = handle != null && !handle.released
                    && server.getPlayerList().getPlayer(ctx.activeUuid) == handle.player;
                if (!alive) {
                    if (ctx.controlling) exitControlInternal(ctx, false);
                    if (handle != null) releaseShadowHandle(handle, false);
                    ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
                    if (real != null) {
                        ctx.executionMode = "proxy";
                        ctx.standingPos = real.position();
                        ctx.standingDimension = real.level().dimension().location().toString();
                        ctx.bodyPos = ctx.standingPos;
                        ctx.bodyDimension = ctx.standingDimension;
                        ctx.creative = real.isCreative();
                        resolveProxyPlayer(ctx, real.serverLevel(), real);
                    } else {
                        ShadowHandle shadow = ensureShadowPlayer(ctx, ctx.activeUuid, ctx.activeName, ctx.activeSkinUrl);
                        if (shadow != null) {
                            ctx.standingPos = shadow.player.position();
                            ctx.standingDimension = shadow.player.level().dimension().location().toString();
                            ctx.bodyPos = ctx.standingPos;
                            ctx.bodyDimension = ctx.standingDimension;
                            ctx.creative = shadow.player.isCreative();
                        }
                    }
                } else {
                    applyGodMode(handle.player);
                    if (ctx.controlling) {
                        // Entity is being driven by the Web session: the body follows vanilla physics,
                        // so only mirror its current position into the session anchors here.
                        syncControlledBody(ctx, handle.player);
                        ctx.creative = handle.player.isCreative();
                        if ("firstPerson".equals(ctx.controlMode)) {
                            updateViewChunks(ctx.sessionId, handle.player.serverLevel(), (int) Math.floor(handle.player.getX()), (int) Math.floor(handle.player.getZ()));
                        } else if (ctx.standingPos != null) {
                            // RTS movement keeps the free camera independent: force-load around it.
                            ServerLevel viewLevel = handle.player.serverLevel();
                            if (ctx.standingDimension != null && !ctx.standingDimension.isBlank()) {
                                ResourceLocation rl = ResourceLocation.tryParse(ctx.standingDimension);
                                if (rl != null) {
                                    ServerLevel resolved = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
                                    if (resolved != null) viewLevel = resolved;
                                }
                            }
                            updateViewChunks(ctx.sessionId, viewLevel, (int) Math.floor(ctx.standingPos.x), (int) Math.floor(ctx.standingPos.z));
                        }
                    } else {
                        // Free-camera: the real body stays anchored; actions may move it only temporarily.
                        // Snap back here as a safety net if an action threw before its restore block ran.
                        if (ctx.bodyPos == null) {
                            ctx.bodyPos = handle.player.position();
                            ctx.bodyDimension = handle.player.level().dimension().location().toString();
                        }
                        String currentDim = handle.player.level().dimension().location().toString();
                        if (handle.player.position().distanceToSqr(ctx.bodyPos) > 1.0e-6
                            || (ctx.bodyDimension != null && !ctx.bodyDimension.isBlank() && !ctx.bodyDimension.equals(currentDim))) {
                            moveShadowPlayer(handle.player, ctx.bodyPos, ctx.bodyDimension);
                        }
                        ctx.creative = handle.player.isCreative();
                        if (ctx.standingPos != null) {
                            updateViewChunks(ctx.sessionId, handle.player.serverLevel(), (int) Math.floor(ctx.standingPos.x), (int) Math.floor(ctx.standingPos.z));
                        }
                    }
                    if (handle.player.isDeadOrDying()) {
                        try {
                            handle.player.revive();
                            handle.player.setHealth(handle.player.getMaxHealth());
                        } catch (Throwable ignored) {}
                    }
                }
            } else if ("proxy".equals(ctx.executionMode)) {
                ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
                if (real != null) {
                    ctx.standingPos = real.position();
                    ctx.standingDimension = real.level().dimension().location().toString();
                    ctx.bodyPos = ctx.standingPos;
                    ctx.bodyDimension = ctx.standingDimension;
                    ctx.creative = real.isCreative();
                    updateViewChunks(ctx.sessionId, real.serverLevel(), (int) Math.floor(real.getX()), (int) Math.floor(real.getZ()));
                    ServerPlayer proxy = resolveProxyPlayer(ctx, real.serverLevel(), real);
                    if (proxy != null && !sharesInventory(proxy, real)) copyInventoryState(real, proxy);
                } else {
                    ShadowHandle shadow = ensureShadowPlayer(ctx, ctx.activeUuid, ctx.activeName, ctx.activeSkinUrl);
                    if (shadow != null) {
                        ctx.executionMode = "shadow";
                        ctx.hasSavedLocation = true;
                        ctx.standingPos = shadow.player.position();
                        ctx.standingDimension = shadow.player.level().dimension().location().toString();
                        ctx.bodyPos = ctx.standingPos;
                        ctx.bodyDimension = ctx.standingDimension;
                        ctx.creative = shadow.player.isCreative();
                        WebModpacksBridgeMod.LOGGER.info(
                            "[WebModpacksBridge] Session {} upgraded to headless real player {}",
                            ctx.sessionId, ctx.activeUuid
                        );
                    }
                }
            }
        }
        for (ShadowHandle handle : List.copyOf(shadowsBySession.values())) {
            if (handle.released) continue;
            try {
                WebSessionContext ctx = sessionManager.getExisting(handle.sessionId);
                boolean controlled = ctx != null && ctx.loggedIn && ctx.controlling && "shadow".equals(ctx.executionMode);
                int controlStatus = 0;
                if (controlled) {
                    try {
                        controlStatus = prepareControlledTick(ctx, handle.player);
                    } catch (Throwable t) {
                        WebModpacksBridgeMod.LOGGER.warn(
                            "[WebModpacksBridge] Control input failed for {}: {}",
                            handle.player.getGameProfile().getName(), t.toString()
                        );
                    }
                }
                if (handle.player.connection != null) handle.player.connection.tick();
                if (controlled) {
                    afterControlledTick(ctx, handle.player, controlStatus);
                } else if (ctx != null && ctx.loggedIn && "shadow".equals(ctx.executionMode) && ctx.bodyPos != null) {
                    // Free-camera body anchor: keep the real entity exactly at its anchor even after
                    // its own player tick (gravity, effects, or a failed action before restore).
                    String currentDim = handle.player.level().dimension().location().toString();
                    if (handle.player.position().distanceToSqr(ctx.bodyPos) > 1.0e-6
                        || (ctx.bodyDimension != null && !ctx.bodyDimension.isBlank() && !ctx.bodyDimension.equals(currentDim))) {
                        moveShadowPlayer(handle.player, ctx.bodyPos, ctx.bodyDimension);
                    }
                }
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn(
                    "[WebModpacksBridge] Headless tick failed for {}: {}",
                    handle.player.getGameProfile().getName(), t.toString()
                );
            }
        }
    }

    public void saveCurrentAccountInventory() {
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.activeUuid != null && "proxy".equals(ctx.executionMode)) {
            flushProxyForContext(ctx);
        }
    }

    public void saveAllInventories() {
        for (WebSessionContext ctx : sessionManager.sessionsSnapshot()) {
            if (ctx.loggedIn && ctx.activeUuid != null && "proxy".equals(ctx.executionMode)) {
                flushProxyForContext(ctx);
            }
        }
    }

    public boolean isOnlineRealPlayer(ServerPlayer player) {
        return player != null && server.getPlayerList().getPlayer(player.getUUID()) != null;
    }

    public boolean isAccountOnlineInGame(UUID uuid) {
        return uuid != null && server.getPlayerList().getPlayer(uuid) != null;
    }

    public JsonObject getPlayerStateJson() {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) {
            ServerLevel level = resolveStandingLevel();
            BlockPos sp = level.getSharedSpawnPos();
            ServerPlayer guestPlayer = resolvePlayer(level);
            Inventory guestInv = guestPlayer.getInventory();
            JsonArray hotbar = new JsonArray();
            for (int i = 0; i < 9; i++) {
                ItemStack st = guestInv.getItem(i);
                if (st.isEmpty()) hotbar.add(JsonNull.INSTANCE);
                else hotbar.add(BuiltInRegistries.ITEM.getKey(st.getItem()).toString());
            }
            Map<String, Integer> counts = new LinkedHashMap<>();
            JsonArray slots = new JsonArray();
            for (int i = 0; i < TOTAL_INVENTORY_SLOTS; i++) {
                ItemStack st = getInventoryItem(guestPlayer, i);
                if (st.isEmpty()) {
                    slots.add(JsonNull.INSTANCE);
                } else {
                    String id = BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
                    counts.merge(id, st.getCount(), Integer::sum);
                    JsonObject slotObj = new JsonObject();
                    slotObj.addProperty("id", id);
                    slotObj.addProperty("count", st.getCount());
                    slots.add(slotObj);
                }
            }
            JsonObject invObj = new JsonObject();
            counts.forEach(invObj::addProperty);
            JsonObject posObj = new JsonObject();
            posObj.addProperty("x", sp.getX() + 0.5);
            posObj.addProperty("y", sp.getY() + 1.0);
            posObj.addProperty("z", sp.getZ() + 0.5);

            JsonObject out = new JsonObject();
            out.addProperty("uuid", getAccountUuid().toString());
            out.addProperty("name", ctx.guestName);
            out.addProperty("guestName", ctx.guestName);
            out.addProperty("sessionId", ctx.sessionId);
            out.addProperty("onlineInGame", false);
            out.addProperty("executionMode", "guest");
            out.addProperty("realClientOnline", false);
            out.addProperty("creative", false);
            out.addProperty("loggedIn", false);
            out.addProperty("spectator", true);
            out.addProperty("isOp", false);
            out.addProperty("opLevel", 0);
            out.addProperty("mode", "use");
            out.addProperty("selectedHotbar", Math.max(0, Math.min(8, ctx.selectedHotbar)));
            out.add("hotbar", hotbar);
            out.add("inventory", invObj);
            out.add("slots", slots);
            out.addProperty("dimension", level.dimension().location().toString());
            out.add("position", posObj);
            out.addProperty("xpLevel", 0);
            return out;
        }

        ServerLevel level = resolveStandingLevel();
        ServerPlayer player = resolvePlayer(level);
        Inventory inv = player.getInventory();
        try {
            normalizeHotbarUnique(inv);
        } catch (Throwable t) {
            dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.warn("[PlayerContext] normalizeHotbarUnique failed: {}", t.toString());
        }

        JsonArray hotbar = new JsonArray();
        for (int i = 0; i < 9; i++) {
            ItemStack st = inv.getItem(i);
            if (st.isEmpty()) {
                hotbar.add(JsonNull.INSTANCE);
            } else {
                hotbar.add(BuiltInRegistries.ITEM.getKey(st.getItem()).toString());
            }
        }

        Map<String, Integer> counts = new LinkedHashMap<>();
        JsonArray slots = new JsonArray();
        for (int i = 0; i < TOTAL_INVENTORY_SLOTS; i++) {
            ItemStack st = getInventoryItem(player, i);
            if (st.isEmpty()) {
                slots.add(JsonNull.INSTANCE);
            } else {
                String id = BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
                counts.merge(id, st.getCount(), Integer::sum);
                JsonObject slotObj = new JsonObject();
                slotObj.addProperty("id", id);
                slotObj.addProperty("count", st.getCount());
                // A single exotic stack must never be able to fail the whole player state RPC.
                try {
                    JsonObject tt = serializeStackTooltip(st, player);
                    if (tt != null) {
                        slotObj.add("tooltip", tt);
                    }
                } catch (Throwable t) {
                    dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.warn("[PlayerContext] tooltip failed for {}: {}", id, t.toString());
                }
                try {
                    JsonObject patMeta = dev.webmodpacks.bridge.adapter.Ae2PatternMetadata.describe(st, level);
                    if (patMeta != null) {
                        slotObj.add("pattern", patMeta);
                    }
                } catch (Throwable t) {
                    dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.warn("[PlayerContext] pattern metadata failed for {}: {}", id, t.toString());
                }
                if ("create:belt_connector".equals(id)) {
                    BlockPos firstShaft = readCreateBeltFirstShaft(st);
                    if (firstShaft != null) {
                        JsonObject fs = new JsonObject();
                        fs.addProperty("x", firstShaft.getX());
                        fs.addProperty("y", firstShaft.getY());
                        fs.addProperty("z", firstShaft.getZ());
                        slotObj.add("beltFirstShaft", fs);
                    }
                }
                slots.add(slotObj);
            }
        }

        // Append virtual AE entries (items stored in the bound, powered ME network) after the real
        // inventory slots. They are display overlays only; equipping extracts the real item from ME.
        boolean aeInventoryLinked = false;
        try {
            if (ae2Adapter != null) {
                JsonArray aeSlots = ae2Adapter.getVirtualInventorySlots();
                for (JsonElement el : aeSlots) slots.add(el);
                aeInventoryLinked = ae2Adapter.isNetworkPoweredForUse();
            }
        } catch (Throwable t) {
            dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.debug("[PlayerContext] virtual AE inventory skipped: {}", t.toString());
        }

        JsonObject invObj = new JsonObject();
        counts.forEach(invObj::addProperty);

        ServerPlayer liveOnline = ctx.activeUuid != null
            ? server.getPlayerList().getPlayer(ctx.activeUuid) : null;
        Vec3 displayPos = liveOnline != null
            ? liveOnline.position()
            : (ctx.standingPos != null ? ctx.standingPos : player.position());
        String displayDim = liveOnline != null
            ? liveOnline.level().dimension().location().toString()
            : ctx.standingDimension;
        JsonObject posObj = new JsonObject();
        posObj.addProperty("x", Math.round(displayPos.x * 10.0) / 10.0);
        posObj.addProperty("y", Math.round(displayPos.y * 10.0) / 10.0);
        posObj.addProperty("z", Math.round(displayPos.z * 10.0) / 10.0);

        boolean accountOnline = liveOnline != null;
        JsonObject out = new JsonObject();
        out.addProperty("uuid", getAccountUuid().toString());
        out.addProperty("name", getAccountName());
        out.addProperty("sessionId", ctx.sessionId);
        out.addProperty("onlineInGame", accountOnline);
        out.addProperty("executionMode", ctx.executionMode);
        out.addProperty("realClientOnline", getRealOnlinePlayer(ctx.activeUuid) != null);
        out.addProperty("controlling", ctx.controlling);
        out.addProperty("controlMode", ctx.controlMode);
        out.addProperty("executorUuid", player.getUUID().toString());
        out.addProperty("executorName", player.getGameProfile().getName());
        out.addProperty("creative", ctx.creative);
        out.addProperty("loggedIn", true);
        out.addProperty("spectator", false);
        out.addProperty("isOp", ctx.isOp());
        out.addProperty("opLevel", ctx.opLevel);
        if (ctx.activeSkinUrl != null && !ctx.activeSkinUrl.isBlank()) {
            out.addProperty("skinUrl", ctx.activeSkinUrl);
        }
        out.addProperty("mode", ctx.mode);
        out.addProperty("selectedHotbar", ctx.selectedHotbar);
        out.add("hotbar", hotbar);
        out.add("inventory", invObj);
        out.add("slots", slots);
        out.addProperty("aeInventoryLinked", aeInventoryLinked);
        BlockPos heldFirstShaft = readCreateBeltFirstShaft(getInventoryItem(player, ctx.selectedHotbar));
        if (heldFirstShaft != null) {
            JsonObject fs = new JsonObject();
            fs.addProperty("x", heldFirstShaft.getX());
            fs.addProperty("y", heldFirstShaft.getY());
            fs.addProperty("z", heldFirstShaft.getZ());
            out.add("beltFirstShaft", fs);
        }
        out.addProperty("dimension", displayDim);
        out.add("position", posObj);
        ServerPlayer realOnline = getRealOnlinePlayer(ctx.activeUuid);
        out.addProperty("xpLevel", realOnline != null && "proxy".equals(ctx.executionMode)
            ? realOnline.experienceLevel : player.experienceLevel);
        return out;
    }

    private static volatile boolean createBeltComponentResolved = false;
    private static volatile net.minecraft.core.component.DataComponentType<BlockPos> createBeltFirstShaftComponent = null;

    @SuppressWarnings("unchecked")
    public static net.minecraft.core.component.DataComponentType<BlockPos> getCreateBeltFirstShaftComponent() {
        if (!createBeltComponentResolved) {
            synchronized (PlayerContextService.class) {
                if (!createBeltComponentResolved) {
                    net.minecraft.core.component.DataComponentType<BlockPos> found = null;
                    try {
                        Class<?> cls = Class.forName("com.simibubi.create.AllDataComponents");
                        Object val = cls.getField("BELT_FIRST_SHAFT").get(null);
                        if (val instanceof net.minecraft.core.component.DataComponentType<?> dct) {
                            found = (net.minecraft.core.component.DataComponentType<BlockPos>) dct;
                        }
                    } catch (Throwable ignored) {}
                    if (found == null) {
                        try {
                            var reg = BuiltInRegistries.DATA_COMPONENT_TYPE.get(ResourceLocation.parse("create:belt_first_shaft"));
                            if (reg != null) {
                                found = (net.minecraft.core.component.DataComponentType<BlockPos>) reg;
                            }
                        } catch (Throwable ignored) {}
                    }
                    createBeltFirstShaftComponent = found;
                    createBeltComponentResolved = true;
                }
            }
        }
        return createBeltFirstShaftComponent;
    }

    public static BlockPos readCreateBeltFirstShaft(ItemStack stack) {
        if (stack == null || stack.isEmpty()) return null;
        var comp = getCreateBeltFirstShaftComponent();
        if (comp == null) return null;
        try {
            Object val = stack.get(comp);
            return val instanceof BlockPos bp ? bp : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    public static boolean clearCreateBeltFirstShaft(ItemStack stack) {
        if (stack == null || stack.isEmpty()) return false;
        var comp = getCreateBeltFirstShaftComponent();
        if (comp == null) return false;
        try {
            return stack.remove(comp) != null;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private JsonObject serializeStackTooltip(ItemStack st, ServerPlayer player) {
        JsonObject tt = new JsonObject();
        boolean hasData = false;

        if (st.has(DataComponents.CUSTOM_NAME)) {
            tt.addProperty("customName", st.getHoverName().getString());
            hasData = true;
        }
        Rarity rarity = st.getRarity();
        if (rarity != null && rarity != Rarity.COMMON) {
            tt.addProperty("rarity", rarity.name());
            hasData = true;
        }
        if (st.isDamageableItem()) {
            tt.addProperty("damage", st.getDamageValue());
            tt.addProperty("maxDamage", st.getMaxDamage());
            hasData = true;
        }
        int maxStack = st.getMaxStackSize();
        if (maxStack != 64) {
            tt.addProperty("maxStackSize", maxStack);
            hasData = true;
        }

        // Enchantments + stored enchantments (books)
        JsonArray enchArr = new JsonArray();
        ItemEnchantments enchs = st.get(DataComponents.ENCHANTMENTS);
        if (enchs != null && !enchs.isEmpty()) {
            for (var entry : enchs.entrySet()) {
                String enchId = entry.getKey().unwrapKey().map(k -> k.location().toString()).orElse("");
                if (!enchId.isEmpty()) {
                    JsonObject eo = new JsonObject();
                    eo.addProperty("id", enchId);
                    eo.addProperty("level", entry.getIntValue());
                    enchArr.add(eo);
                }
            }
        }
        ItemEnchantments stored = st.get(DataComponents.STORED_ENCHANTMENTS);
        if (stored != null && !stored.isEmpty()) {
            for (var entry : stored.entrySet()) {
                String enchId = entry.getKey().unwrapKey().map(k -> k.location().toString()).orElse("");
                if (!enchId.isEmpty()) {
                    JsonObject eo = new JsonObject();
                    eo.addProperty("id", enchId);
                    eo.addProperty("level", entry.getIntValue());
                    enchArr.add(eo);
                }
            }
        }
        if (!enchArr.isEmpty()) {
            tt.add("enchantments", enchArr);
            hasData = true;
        }

        // Lore
        ItemLore lore = st.get(DataComponents.LORE);
        if (lore != null && !lore.lines().isEmpty()) {
            JsonArray loreArr = new JsonArray();
            for (Component c : lore.lines()) {
                String s = c.getString().trim();
                if (!s.isEmpty()) loreArr.add(s);
            }
            if (!loreArr.isEmpty()) {
                tt.add("lore", loreArr);
                hasData = true;
            }
        }

        // Food properties
        FoodProperties food = st.get(DataComponents.FOOD);
        if (food != null) {
            JsonObject fObj = new JsonObject();
            fObj.addProperty("nutrition", food.nutrition());
            fObj.addProperty("saturation", Math.round(food.saturation() * 10.0) / 10.0);
            tt.add("food", fObj);
            hasData = true;
        }

        // Server-side tooltip lines (normal & advanced)
        try {
            Item.TooltipContext ctx = Item.TooltipContext.of(server.registryAccess());
            List<Component> normal = st.getTooltipLines(ctx, player, TooltipFlag.NORMAL);
            Set<String> normalSet = new HashSet<>();
            JsonArray linesArr = new JsonArray();
            for (int i = 1; i < normal.size() && linesArr.size() < 12; i++) {
                String s = normal.get(i).getString().trim();
                if (!s.isEmpty() && normalSet.add(s)) {
                    linesArr.add(s);
                }
            }
            if (!linesArr.isEmpty()) {
                tt.add("lines", linesArr);
                hasData = true;
            }
            List<Component> adv = st.getTooltipLines(ctx, player, TooltipFlag.ADVANCED);
            JsonArray advArr = new JsonArray();
            for (int i = 1; i < adv.size() && advArr.size() < 12; i++) {
                String s = adv.get(i).getString().trim();
                if (!s.isEmpty() && !normalSet.contains(s)) {
                    advArr.add(s);
                }
            }
            if (!advArr.isEmpty()) {
                tt.add("advancedLines", advArr);
                hasData = true;
            }
        } catch (Throwable ignored) {}

        return hasData ? tt : null;
    }

    public JsonObject setMode(JsonObject params) {
        String next = params.has("mode") ? params.get("mode").getAsString() : "place";
        if ("place".equals(next) || "break".equals(next) || "use".equals(next)) {
            s().mode = next;
        }
        return getPlayerStateJson();
    }

    public JsonObject setCreative(JsonObject params) {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) {
            throw new SecurityException("观察者模式无法切换创造模式，请先登录皮肤站账号");
        }
        if (ctx.opLevel < config.creativePermissionLevel) {
            throw new SecurityException("需要服务器权限等级 " + config.creativePermissionLevel + " 才能切换创造模式（当前等级 " + ctx.opLevel + "）");
        }
        boolean wanted = params.has("creative") && params.get("creative").getAsBoolean();
        ServerPlayer real = getRealOnlinePlayer(ctx.activeUuid);
        ServerPlayer target = null;
        if ("shadow".equals(ctx.executionMode)) {
            ShadowHandle handle = shadowsBySession.get(ctx.sessionId);
            if (handle != null && !handle.released) target = handle.player;
        }
        if (target == null && real != null) target = real;
        if (target != null) {
            GameType desired = wanted ? GameType.CREATIVE : GameType.SURVIVAL;
            try {
                if (target.gameMode.getGameModeForPlayer() != desired) {
                    boolean changed = target.setGameMode(desired);
                    if (!changed) {
                        throw new IllegalStateException("服务器拒绝了游戏模式切换");
                    }
                }
            } catch (IllegalStateException ex) {
                throw ex;
            } catch (Throwable t) {
                throw new IllegalStateException("切换游戏模式失败: " + t.getMessage());
            }
            if (target != real) {
                // Shadow real player must stay god-mode after switching between survival and creative.
                applyGodMode(target);
            }
            if (real != null && real != target) {
                // Fallback proxy: the online client owns the actual game mode.
                try {
                    GameType desiredReal = wanted ? GameType.CREATIVE : GameType.SURVIVAL;
                    if (real.gameMode.getGameModeForPlayer() != desiredReal) real.setGameMode(desiredReal);
                } catch (Throwable ignored) {}
            }
        }
        ctx.creative = wanted;
        return getPlayerStateJson();
    }

    private boolean hasItemOnHotbar(Inventory inv, String itemId) {
        if (itemId == null || itemId.isEmpty()) return false;
        for (int h = 0; h < 9; h++) {
            ItemStack st = inv.getItem(h);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Ensures each item ID occupies at most a single hotbar slot (0..8), unless the backpack (9..35)
     * is completely full. Duplicate stacks are merged into the first hotbar slot, then partial backpack
     * stacks, then moved into empty backpack slots so no items are ever lost.
     */
    public void normalizeHotbarUnique(Inventory inv) {
        Container ender = enderChestFor(inv);
        int total = unifiedSlotCount(ender);
        Map<String, Integer> seenHotbar = new HashMap<>();
        for (int h = 0; h < 9; h++) {
            ItemStack st = inv.getItem(h);
            if (st.isEmpty()) continue;
            String id = BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
            Integer firstIdx = seenHotbar.get(id);
            if (firstIdx == null) {
                seenHotbar.put(id, h);
                continue;
            }
            // 1. Try merging into the first hotbar slot
            ItemStack first = inv.getItem(firstIdx);
            if (!first.isEmpty() && ItemStack.isSameItemSameComponents(first, st) && first.getCount() < first.getMaxStackSize()) {
                int add = Math.min(first.getMaxStackSize() - first.getCount(), st.getCount());
                first.grow(add);
                inv.setItem(firstIdx, first);
                st.shrink(add);
                if (st.isEmpty()) {
                    inv.setItem(h, ItemStack.EMPTY);
                    continue;
                }
                inv.setItem(h, st);
            }
            // 2. Try merging into partial matching stacks in backpack (9..35) then ender chest (36..62)
            for (int bp = 9; bp < total && !st.isEmpty(); bp++) {
                ItemStack cur = unifiedGet(inv, ender, bp);
                if (!cur.isEmpty() && ItemStack.isSameItemSameComponents(cur, st) && cur.getCount() < cur.getMaxStackSize()) {
                    int add = Math.min(cur.getMaxStackSize() - cur.getCount(), st.getCount());
                    cur.grow(add);
                    unifiedSet(inv, ender, bp, cur);
                    st.shrink(add);
                }
            }
            if (st.isEmpty()) {
                inv.setItem(h, ItemStack.EMPTY);
                continue;
            }
            inv.setItem(h, st);
            // 3. Move remainder to first empty backpack slot (9..35) or ender slot (36..62)
            for (int bp = 9; bp < total; bp++) {
                if (unifiedGet(inv, ender, bp).isEmpty()) {
                    unifiedSet(inv, ender, bp, st.copy());
                    inv.setItem(h, ItemStack.EMPTY);
                    break;
                }
            }
            // 4. If all 63 slots are completely full, keep remainder in slot h so nothing is lost.
        }
    }

    public void insertNoDrop(Inventory inv, ItemStack stack, boolean hotbarFirst) {
        // The web backpack is unified: main inventory 0..35 plus the player's ender chest 36..62.
        insertNoDrop(inv, enderChestFor(inv), stack, hotbarFirst);
    }

    private void insertNoDrop(Inventory inv, Container ender, ItemStack stack, boolean hotbarFirst) {
        if (stack.isEmpty()) return;
        int total = unifiedSlotCount(ender);
        // Merge order: hotbar-first prefers hotbar, backpack, ender chest; otherwise backpack, ender, hotbar.
        int[][] ranges = hotbarFirst
            ? new int[][]{{0, 9}, {9, MAIN_INVENTORY_SLOTS}, {MAIN_INVENTORY_SLOTS, total}}
            : new int[][]{{9, MAIN_INVENTORY_SLOTS}, {MAIN_INVENTORY_SLOTS, total}, {0, 9}};
        // 1. Merge into matching partial stacks in priority order.
        for (int[] range : ranges) {
            for (int i = range[0]; i < range[1] && !stack.isEmpty(); i++) {
                ItemStack cur = unifiedGet(inv, ender, i);
                if (!cur.isEmpty() && ItemStack.isSameItemSameComponents(cur, stack) && cur.getCount() < cur.getMaxStackSize()) {
                    int add = Math.min(cur.getMaxStackSize() - cur.getCount(), stack.getCount());
                    cur.grow(add);
                    // Write back explicitly so insertion never depends on getItem() returning a live reference.
                    unifiedSet(inv, ender, i, cur);
                    stack.shrink(add);
                }
            }
        }
        // 2. Empty slots: put at most ONE slot per distinct itemId onto the hotbar (0..8)
        String itemId = BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
        int maxStack = Math.max(1, stack.getMaxStackSize());
        if (hotbarFirst && !stack.isEmpty() && !hasItemOnHotbar(inv, itemId)) {
            for (int h = 0; h < 9; h++) {
                if (inv.getItem(h).isEmpty()) {
                    int put = Math.min(maxStack, stack.getCount());
                    inv.setItem(h, stack.copyWithCount(put));
                    stack.shrink(put);
                    break;
                }
            }
        }
        // Overflow stacks go into backpack (9..35) first, then the ender chest part (36..62).
        for (int bp = 9; bp < total && !stack.isEmpty(); bp++) {
            if (unifiedGet(inv, ender, bp).isEmpty()) {
                int put = Math.min(maxStack, stack.getCount());
                unifiedSet(inv, ender, bp, stack.copyWithCount(put));
                stack.shrink(put);
            }
        }
        // Only if ALL 63 slots (main backpack + ender) are completely full, fall back to any remaining empty hotbar slot
        for (int h = 0; h < 9 && !stack.isEmpty(); h++) {
            if (inv.getItem(h).isEmpty()) {
                int put = Math.min(maxStack, stack.getCount());
                inv.setItem(h, stack.copyWithCount(put));
                stack.shrink(put);
            }
        }
        // Never call player.drop()! Overflow is discarded rather than littering the world.
    }

    public JsonObject giveItemRpc(JsonObject params) {
        WebSessionContext ctx = s();
        if (!ctx.loggedIn) {
            throw new SecurityException("观察者模式无法获取物品，请先登录");
        }
        if (ctx.opLevel < config.creativePermissionLevel) {
            throw new SecurityException("需要服务器权限等级 " + config.creativePermissionLevel + " 才能获取物品（当前等级 " + ctx.opLevel + "）");
        }
        // High-permission players can use JEI's give mode without switching to creative.
        if (!ctx.creative && ctx.opLevel < 2) {
            throw new IllegalStateException("Creative mode or permission level 2 is required to spawn items");
        }
        String itemId = params.get("itemId").getAsString();
        boolean dropOnGround = params.has("dropOnGround") && params.get("dropOnGround").getAsBoolean();
        boolean bindHotbar = params.has("bindHotbar") && params.get("bindHotbar").getAsBoolean();
        ResourceLocation rl = ResourceLocation.tryParse(itemId);
        if (rl == null) throw new IllegalArgumentException("Invalid itemId: " + itemId);
        Item item = BuiltInRegistries.ITEM.get(rl);
        if (item == Items.AIR) throw new IllegalArgumentException("Unknown item: " + itemId);

        int maxStack = Math.max(1, item.getDefaultMaxStackSize());
        int reqCount = params.has("count") ? Math.max(1, Math.min(256, params.get("count").getAsInt())) : maxStack;
        int count = dropOnGround ? reqCount : Math.min(reqCount, maxStack);

        ServerLevel level = resolveStandingLevel();
        ServerPlayer player = resolvePlayer(level);

        if (dropOnGround) {
            Vec3 dropPos = ctx.standingPos != null ? ctx.standingPos : player.position();
            int rem = count;
            while (rem > 0) {
                int batch = Math.min(rem, maxStack);
                ItemStack stack = new ItemStack(item, batch);
                var entity = new net.minecraft.world.entity.item.ItemEntity(level, dropPos.x, dropPos.y + 0.5, dropPos.z, stack);
                entity.setDefaultPickUpDelay();
                level.addFreshEntity(entity);
                rem -= batch;
            }
            return getPlayerStateJson();
        }

        // Insert into hotbar first, then backpack (matching vanilla MC /give & JEI cheat mode), without ever dropping
        insertNoDrop(player.getInventory(), new ItemStack(item, count), true);
        if (bindHotbar) {
            JsonObject bind = new JsonObject();
            bind.addProperty("slot", ctx.selectedHotbar);
            bind.addProperty("itemId", itemId);
            return setHotbarSlot(bind);
        }
        return getPlayerStateJson();
    }

    public JsonObject pickBlockRpc(JsonObject params) {
        WebSessionContext ctx = s();
        String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
            ? params.get("itemId").getAsString()
            : "";
        ServerLevel level = ctx.loggedIn ? resolveStandingLevel() : server.overworld();
        ServerPlayer player = resolvePlayer(level);

        // When world coordinates are provided, ask the real block/multipart (including ae2:cable_bus,
        // Mekanism bounding blocks, and blocks whose block id != item id) for its exact clone item.
        if (params.has("x") && params.has("y") && params.has("z")
            && !params.get("x").isJsonNull() && !params.get("y").isJsonNull() && !params.get("z").isJsonNull()) {
            BlockPos pos = new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt());
            BlockEntity be = level.getBlockEntity(pos);
            if (be != null && "mekanism.common.tile.TileEntityBoundingBlock".equals(be.getClass().getName())) {
                try {
                    Object mainPos = be.getClass().getMethod("getMainPos").invoke(be);
                    if (mainPos instanceof BlockPos bp) pos = bp;
                } catch (Throwable ignored) {}
            }
            BlockState state = level.getBlockState(pos);
            if (!state.isAir()) {
                Direction dir = Direction.UP;
                if (params.has("face") && !params.get("face").isJsonNull()) {
                    Direction parsed = Direction.byName(params.get("face").getAsString());
                    if (parsed != null) dir = parsed;
                }
                double hx = 0.5, hy = 0.5, hz = 0.5;
                if (params.has("hit") && params.get("hit").isJsonObject()) {
                    JsonObject h = params.getAsJsonObject("hit");
                    if (h.has("x")) hx = Math.max(0.0, Math.min(1.0, h.get("x").getAsDouble()));
                    if (h.has("y")) hy = Math.max(0.0, Math.min(1.0, h.get("y").getAsDouble()));
                    if (h.has("z")) hz = Math.max(0.0, Math.min(1.0, h.get("z").getAsDouble()));
                }
                try {
                    BlockHitResult bhr = new BlockHitResult(
                        new Vec3(pos.getX() + hx, pos.getY() + hy, pos.getZ() + hz),
                        dir,
                        pos,
                        false
                    );
                    ItemStack clone = state.getCloneItemStack(bhr, level, pos, player);
                    if (clone != null && !clone.isEmpty()) {
                        String resolved = BuiltInRegistries.ITEM.getKey(clone.getItem()).toString();
                        if (!resolved.isBlank() && !"minecraft:air".equals(resolved)) {
                            itemId = resolved;
                        }
                    }
                } catch (Throwable ignored) {}
            }
        }

        if (itemId == null || itemId.isBlank() || "minecraft:air".equals(itemId) || "ae2:cable_bus".equals(itemId)) {
            JsonObject out = getPlayerStateJson();
            if (itemId != null && !itemId.isBlank()) out.addProperty("pickedItemId", itemId);
            return out;
        }

        Inventory inv = player.getInventory();

        // 1. Already in hotbar (0..8)? Just select it.
        for (int i = 0; i < 9; i++) {
            ItemStack st = inv.getItem(i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                ctx.selectedHotbar = i;
                inv.selected = i;
                JsonObject out = getPlayerStateJson();
                out.addProperty("pickedItemId", itemId);
                return out;
            }
        }

        // 2. Present in backpack (9..62, including the unified ender-chest slots)? Swap to empty hotbar slot or current selectedHotbar.
        for (int i = 9; i < TOTAL_INVENTORY_SLOTS; i++) {
            ItemStack st = getInventoryItem(player, i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                int target = ctx.selectedHotbar;
                for (int h = 0; h < 9; h++) {
                    if (inv.getItem(h).isEmpty()) {
                        target = h;
                        break;
                    }
                }
                ItemStack displaced = inv.getItem(target);
                inv.setItem(target, st);
                setInventoryItem(player, i, displaced);
                ctx.selectedHotbar = target;
                inv.selected = target;
                JsonObject out = getPlayerStateJson();
                out.addProperty("pickedItemId", itemId);
                return out;
            }
        }

        // 2.5. Survival (or any logged-in mode) with a bound, powered AE2 network:
        // pull up to one real stack from ME into the hotbar instead of spawning items.
        if (ctx.loggedIn && ae2Adapter != null && ae2Adapter.isNetworkPoweredForUse()) {
            ResourceLocation rl = ResourceLocation.tryParse(itemId);
            Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
            if (item != Items.AIR) {
                int reqCount = Math.max(1, item.getDefaultMaxStackSize());
                ItemStack fromAe = ae2Adapter.withdrawItemStack(itemId, reqCount);
                if (!fromAe.isEmpty()) {
                    int target = ctx.selectedHotbar;
                    if (!inv.getItem(target).isEmpty()) {
                        int emptyHot = -1;
                        for (int h = 0; h < 9; h++) {
                            if (inv.getItem(h).isEmpty()) {
                                emptyHot = h;
                                break;
                            }
                        }
                        if (emptyHot >= 0) {
                            target = emptyHot;
                        } else {
                            ItemStack displaced = inv.getItem(target);
                            inv.setItem(target, ItemStack.EMPTY);
                            insertNoDrop(inv, displaced, false);
                        }
                    }
                    inv.setItem(target, fromAe);
                    ctx.selectedHotbar = target;
                    inv.selected = target;
                    normalizeHotbarUnique(inv);
                    saveCurrentAccountInventory();
                    JsonObject out = getPlayerStateJson();
                    out.addProperty("pickedItemId", itemId);
                    out.addProperty("pickedFromAe", true);
                    return out;
                }
            }
        }

        // 3. Creative mode ONLY: spawn into hotbar; never spawn free stacks in survival mode even for OPs.
        if (ctx.creative && ctx.opLevel >= config.creativePermissionLevel) {
            ResourceLocation rl = ResourceLocation.tryParse(itemId);
            Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
            if (item != Items.AIR) {
                ItemStack fresh = new ItemStack(item, Math.max(1, item.getDefaultMaxStackSize()));
                int target = ctx.selectedHotbar;
                if (!inv.getItem(target).isEmpty()) {
                    // Prefer an empty hotbar slot first
                    int emptyHot = -1;
                    for (int h = 0; h < 9; h++) {
                        if (inv.getItem(h).isEmpty()) {
                            emptyHot = h;
                            break;
                        }
                    }
                    if (emptyHot >= 0) {
                        target = emptyHot;
                    } else {
                        // Move displaced hotbar stack back into backpack (9..35)
                        ItemStack displaced = inv.getItem(target);
                        inv.setItem(target, ItemStack.EMPTY);
                        insertNoDrop(inv, displaced, false);
                    }
                }
                inv.setItem(target, fresh);
                ctx.selectedHotbar = target;
                inv.selected = target;
            }
        }
        JsonObject out = getPlayerStateJson();
        out.addProperty("pickedItemId", itemId);
        return out;
    }

    public JsonObject dropItemRpc(JsonObject params) {
        return dropItemRpc(params, null);
    }

    public JsonObject dropItemRpc(JsonObject params, Vec3 avatarPos) {
        WebSessionContext ctx = s();
        String itemId = params.get("itemId").getAsString();
        int reqCount = params.has("count") ? Math.max(1, Math.min(2304, params.get("count").getAsInt())) : 1;
        ServerLevel level = ctx.loggedIn ? resolveStandingLevel() : server.overworld();
        ServerPlayer player = resolvePlayer(level);
        Inventory inv = player.getInventory();
        // The avatar ArmorStand sits 1.15 blocks below the standing position; only use it when the
        // standing position is unavailable, and never fall back to world spawn.
        Vec3 fallback;
        if (ctx.standingPos != null) {
            fallback = ctx.standingPos;
        } else if (avatarPos != null) {
            fallback = avatarPos.add(0, 1.15, 0);
        } else {
            fallback = player.position();
        }
        double dx = params.has("x") ? params.get("x").getAsDouble() : fallback.x;
        double dy = params.has("y") ? params.get("y").getAsDouble() : fallback.y + 0.5;
        double dz = params.has("z") ? params.get("z").getAsDouble() : fallback.z;

        // Ensure dropped items spawn in open air above colliding blocks with zero sideways drift
        net.minecraft.core.BlockPos dropBp = net.minecraft.core.BlockPos.containing(dx, dy, dz);
        for (int lift = 0; lift < 4; lift++) {
            if (level.getBlockState(dropBp).getCollisionShape(level, dropBp).isEmpty()) break;
            dropBp = dropBp.above();
            dy = dropBp.getY() + 0.25;
        }

        int remaining = reqCount;
        for (int i = 0; i < TOTAL_INVENTORY_SLOTS && remaining > 0; i++) {
            ItemStack st = getInventoryItem(player, i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                int take = Math.min(remaining, st.getCount());
                ItemStack dropped = st.copyWithCount(take);
                st.shrink(take);
                if (st.isEmpty()) setInventoryItem(player, i, ItemStack.EMPTY);
                remaining -= take;

                var entity = new net.minecraft.world.entity.item.ItemEntity(level, dx, dy, dz, dropped);
                entity.setDeltaMovement(0.0, 0.08, 0.0);
                entity.setDefaultPickUpDelay();
                level.addFreshEntity(entity);
            }
        }
        return getPlayerStateJson();
    }

    public JsonObject selectHotbar(JsonObject params) {
        WebSessionContext ctx = s();
        int slot = params.has("slot") ? params.get("slot").getAsInt() : 0;
        ctx.selectedHotbar = Math.max(0, Math.min(8, slot));
        ServerPlayer player = resolvePlayer(server.overworld());
        player.getInventory().selected = ctx.selectedHotbar;
        return getPlayerStateJson();
    }

    public JsonObject setHotbarSlot(JsonObject params) {
        int slot = params.has("slot") ? params.get("slot").getAsInt() : 0;
        if (slot < 0 || slot > 8) return getPlayerStateJson();
        String itemId = params.has("itemId") && !params.get("itemId").isJsonNull()
            ? params.get("itemId").getAsString() : null;
        WebSessionContext ctx = s();
        // Resolve the same executor FakePlayer that getPlayerStateJson() serializes.
        ServerPlayer player = resolvePlayer(ctx.loggedIn ? resolveStandingLevel() : server.overworld());
        Inventory inv = player.getInventory();
        if (itemId == null || itemId.isBlank()) {
            // Clearing a hotbar slot: move its stack into the backpack (9..35), never deleting items.
            moveHotbarStackToBackpack(inv, slot);
            normalizeHotbarUnique(inv);
            saveCurrentAccountInventory();
            return getPlayerStateJson();
        }

        // 1. If already in hotbar (0..8), move/swap without creating a duplicate hotbar slot
        for (int h = 0; h < 9; h++) {
            ItemStack st = inv.getItem(h);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                if (h == slot) return getPlayerStateJson();
                ItemStack prev = inv.getItem(slot);
                inv.setItem(slot, st);
                inv.setItem(h, prev);
                normalizeHotbarUnique(inv);
                return getPlayerStateJson();
            }
        }

        // 2. Otherwise swap matching stack from backpack (9..35) or ender chest (36..62) into the target hotbar slot
        for (int i = 9; i < TOTAL_INVENTORY_SLOTS; i++) {
            ItemStack st = getInventoryItem(player, i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                ItemStack prev = inv.getItem(slot);
                inv.setItem(slot, st);
                setInventoryItem(player, i, prev);
                break;
            }
        }
        // 3. Not in the physical inventory: if this item is shown as a virtual AE backpack entry,
        //    withdraw it from the bound powered ME network on demand and place it in the hotbar.
        if (ae2Adapter != null) {
            boolean foundPhysical = false;
            for (int i = 0; i < TOTAL_INVENTORY_SLOTS; i++) {
                ItemStack cur = getInventoryItem(player, i);
                if (!cur.isEmpty() && BuiltInRegistries.ITEM.getKey(cur.getItem()).toString().equals(itemId)) {
                    foundPhysical = true;
                    break;
                }
            }
            if (!foundPhysical) {
                ItemStack fromAe = ae2Adapter.withdrawItemStack(itemId, 64);
                if (!fromAe.isEmpty()) {
                    ItemStack prev = inv.getItem(slot);
                    if (!prev.isEmpty()) {
                        insertNoDrop(inv, prev.copy(), false);
                    }
                    inv.setItem(slot, fromAe);
                    ctx.selectedHotbar = slot;
                    inv.selected = slot;
                    normalizeHotbarUnique(inv);
                    saveCurrentAccountInventory();
                    return getPlayerStateJson();
                }
            }
        }
        normalizeHotbarUnique(inv);
        return getPlayerStateJson();
    }

    /**
     * Moves the stack in hotbar slot (0..8) into backpack slots (9..35): first merges into partial
     * matching stacks, then fills empty backpack slots (splitting across slots if needed). Whatever
     * does not fit stays in the hotbar slot, so items are never deleted.
     */
    public void moveHotbarStackToBackpack(Inventory inv, int slot) {
        if (slot < 0 || slot > 8) return;
        ItemStack st = inv.getItem(slot);
        if (st.isEmpty()) return;
        Container ender = enderChestFor(inv);
        int total = unifiedSlotCount(ender);
        int originalCount = st.getCount();
        String movedItemId = BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
        // 1. Merge into partial matching stacks in backpack (9..35) then ender chest (36..62)
        for (int bp = 9; bp < total && !st.isEmpty(); bp++) {
            ItemStack cur = unifiedGet(inv, ender, bp);
            if (!cur.isEmpty() && ItemStack.isSameItemSameComponents(cur, st) && cur.getCount() < cur.getMaxStackSize()) {
                int add = Math.min(cur.getMaxStackSize() - cur.getCount(), st.getCount());
                cur.grow(add);
                unifiedSet(inv, ender, bp, cur);
                st.shrink(add);
            }
        }
        // 2. Put remainder into empty backpack slots (9..35), then ender chest slots (36..62)
        int maxStack = Math.max(1, st.getMaxStackSize());
        for (int bp = 9; bp < total && !st.isEmpty(); bp++) {
            if (unifiedGet(inv, ender, bp).isEmpty()) {
                int put = Math.min(maxStack, st.getCount());
                unifiedSet(inv, ender, bp, st.copyWithCount(put));
                st.shrink(put);
            }
        }
        // 3. Write back whatever could not be moved; clear the slot only when fully moved.
        if (st.isEmpty()) {
            inv.setItem(slot, ItemStack.EMPTY);
        } else {
            inv.setItem(slot, st);
        }
        int remaining = inv.getItem(slot).getCount();
        int moved = originalCount - remaining;
        dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.info(
            "[Hotbar] slot {} -> backpack: item={} moved={} remaining={}",
            slot, movedItemId, moved, remaining
        );
    }

    public int countItem(ServerPlayer player, String itemId) {
        int total = 0;
        for (int i = 0; i < TOTAL_INVENTORY_SLOTS; i++) {
            ItemStack st = getInventoryItem(player, i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                total += st.getCount();
            }
        }
        return total;
    }

    public boolean consumeItem(ServerPlayer player, String itemId, int amount) {
        if (countItem(player, itemId) < amount) return false;
        int remaining = amount;
        Inventory inv = player.getInventory();
        // Consume from backpack (9..35) and ender chest (36..62) first so the single hotbar slot stays populated while any remain
        for (int i = 9; i < TOTAL_INVENTORY_SLOTS && remaining > 0; i++) {
            ItemStack st = getInventoryItem(player, i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                int take = Math.min(remaining, st.getCount());
                st.shrink(take);
                if (st.isEmpty()) setInventoryItem(player, i, ItemStack.EMPTY);
                remaining -= take;
            }
        }
        for (int i = 0; i < 9 && remaining > 0; i++) {
            ItemStack st = inv.getItem(i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                int take = Math.min(remaining, st.getCount());
                st.shrink(take);
                if (st.isEmpty()) inv.setItem(i, ItemStack.EMPTY);
                remaining -= take;
            }
        }
        return true;
    }

    /** True when the bound ME network is online and powered, enabling AE-first pickups/virtual backpack. */
    public boolean isAe2PoweredForInventory() {
        return ae2Adapter != null && ae2Adapter.isNetworkPoweredForUse();
    }

    /** Counts an item across the unified 63-slot backpack PLUS the bound, powered AE2 ME network. */
    public int countItemWithAe(ServerPlayer player, String itemId) {
        long total = countItem(player, itemId);
        if (ae2Adapter != null && ae2Adapter.isNetworkPoweredForUse()) {
            total += ae2Adapter.countItemInBoundMe(itemId);
        }
        return (int) Math.min(Integer.MAX_VALUE, total);
    }

    /**
     * Consumes an item from the unified 63-slot backpack first, then pulls any remaining quantity
     * from the bound, powered AE2 ME network. Returns true if the full amount was consumed.
     */
    public boolean consumeItemWithAe(ServerPlayer player, String itemId, int amount) {
        if (amount <= 0) return true;
        int invHave = countItem(player, itemId);
        int fromInv = Math.min(invHave, amount);
        if (fromInv > 0) {
            consumeItem(player, itemId, fromInv);
        }
        int rem = amount - fromInv;
        if (rem <= 0) return true;
        if (ae2Adapter != null && ae2Adapter.isNetworkPoweredForUse()) {
            int fromAe = ae2Adapter.consumeFromBoundMe(itemId, rem);
            return fromAe >= rem;
        }
        return false;
    }

    /** Attempts to insert a picked-up stack into ME; returns inserted count (0 if offline/unpowered/full). */
    public int insertPickedUpIntoAe(ServerPlayer player, ItemStack stack) {
        if (ae2Adapter == null || player == null || stack == null || stack.isEmpty()) return 0;
        WebSessionContext ctx = findActiveWebSession(player);
        if (ctx == null) return 0;
        try {
            final int[] result = {0};
            sessionManager.runWithSession(ctx.sessionId, () -> {
                result[0] = ae2Adapter.insertPickedUpStack(player, stack);
                return null;
            });
            return result[0];
        } catch (Throwable t) {
            dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.warn("[AE2Bridge] pickup insert failed: {}", t.toString());
            return 0;
        }
    }

    public boolean giveItem(ServerPlayer player, String itemId, int amount) {
        ResourceLocation rl = ResourceLocation.tryParse(itemId);
        if (rl == null) return false;
        Item item = BuiltInRegistries.ITEM.get(rl);
        if (item == Items.AIR) return false;
        Inventory inv = player.getInventory();
        int rem = amount;
        int maxStack = Math.max(1, item.getDefaultMaxStackSize());
        while (rem > 0) {
            int batch = Math.min(rem, maxStack);
            ItemStack stack = new ItemStack(item, batch);
            insertNoDrop(inv, stack, true);
            if (!stack.isEmpty()) {
                // Overflow is dropped at the web player's standing/camera position (not the executor's stale position).
                WebSessionContext ctx = s();
                boolean dropped = false;
                if (ctx.loggedIn && ctx.standingPos != null) {
                    try {
                        ServerLevel dropLevel = resolveStandingLevel();
                        net.minecraft.world.entity.item.ItemEntity ie = new net.minecraft.world.entity.item.ItemEntity(
                            dropLevel, ctx.standingPos.x, ctx.standingPos.y + 1.0, ctx.standingPos.z, stack.copy());
                        ie.setDefaultPickUpDelay();
                        dropLevel.addFreshEntity(ie);
                        dropped = true;
                    } catch (Throwable ignored) {}
                }
                if (!dropped) player.drop(stack, false);
            }
            rem -= batch;
        }
        normalizeHotbarUnique(inv);
        return true;
    }

    /** Simulates inserting the whole stack into a copy of the player's inventory (hotbar-first like giveItem). */
    public boolean canFitAll(ServerPlayer player, String itemId, int amount) {
        ResourceLocation rl = ResourceLocation.tryParse(itemId);
        if (rl == null) return false;
        Item item = BuiltInRegistries.ITEM.get(rl);
        if (item == Items.AIR) return false;
        try {
            Inventory inv = player.getInventory();
            ListTag tag = inv.save(new ListTag());
            Inventory copy = new Inventory(player);
            copy.load(tag);
            // Simulate the ender-chest part on a detached copy so canFitAll never mutates real storage.
            Container realEnder = player.getEnderChestInventory();
            SimpleContainer simEnder = new SimpleContainer(realEnder != null ? realEnder.getContainerSize() : ENDER_INVENTORY_SLOTS);
            if (realEnder != null) {
                for (int i = 0; i < realEnder.getContainerSize(); i++) {
                    simEnder.setItem(i, realEnder.getItem(i).copy());
                }
            }
            int rem = amount;
            int maxStack = Math.max(1, item.getDefaultMaxStackSize());
            while (rem > 0) {
                int batch = Math.min(rem, maxStack);
                ItemStack stack = new ItemStack(item, batch);
                insertNoDrop(copy, simEnder, stack, true);
                if (!stack.isEmpty()) return false;
                rem -= batch;
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    public String getSelectedItemId(ServerPlayer player) {
        ItemStack st = player.getInventory().getItem(s().selectedHotbar);
        if (st.isEmpty()) return null;
        return BuiltInRegistries.ITEM.getKey(st.getItem()).toString();
    }
}
