package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.mojang.authlib.GameProfile;
import dev.webmodpacks.bridge.config.BridgeConfig;
import net.minecraft.core.BlockPos;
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
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.food.FoodProperties;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.Rarity;
import net.minecraft.world.item.TooltipFlag;
import net.minecraft.world.item.component.ItemLore;
import net.minecraft.world.item.enchantment.ItemEnchantments;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.phys.Vec3;
import net.neoforged.neoforge.common.util.FakePlayerFactory;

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

public class PlayerContextService {
    private final MinecraftServer server;
    private final BridgeConfig config;
    private final SessionManager sessionManager;
    private final PlayerInventoryStore inventoryStore;
    private final Map<UUID, ServerPlayer> activeExecutors = new ConcurrentHashMap<>();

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

    public void updateStandingPos(Vec3 pos, String dim) {
        WebSessionContext ctx = s();
        if (pos != null) ctx.standingPos = pos;
        if (dim != null && !dim.isBlank()) ctx.standingDimension = dim;
    }

    public ServerLevel resolveStandingLevel() {
        String dim = s().standingDimension;
        String target = (dim != null && !dim.isBlank()) ? dim : config.dimension;
        ResourceLocation rl = ResourceLocation.tryParse(target);
        if (rl != null) {
            ServerLevel lvl = server.getLevel(ResourceKey.create(Registries.DIMENSION, rl));
            if (lvl != null) return lvl;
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

    public Vec3 bindAccount(UUID uuid, String name, String skinUrl) {
        WebSessionContext ctx = s();
        UUID effectiveUuid = uuid;
        ctx.activeName = name;
        ctx.activeSkinUrl = skinUrl;
        ctx.loggedIn = true;

        Vec3 loadedPos = null;
        String[] loadedDimRef = new String[]{config.dimension != null ? config.dimension : "minecraft:overworld"};
        boolean foundSaved = false;

        // 1. Read-only: exact UUID currently online in MC client
        ServerPlayer sameOnline = server.getPlayerList().getPlayer(uuid);
        if (sameOnline != null) {
            loadedPos = sameOnline.position();
            loadedDimRef[0] = sameOnline.level().dimension().location().toString();
            foundSaved = true;
        }
        // 2. Saved playerdata NBT for exact UUID
        if (!foundSaved) {
            Vec3 datPos = readPlayerDataPos(uuid, loadedDimRef);
            if (datPos != null) {
                loadedPos = datPos;
                foundSaved = true;
            }
        }
        // 3. Fallback by username: currently online real player (handles server offline-mode vs Yggdrasil UUID mismatch)
        if (!foundSaved && name != null && !name.isBlank()) {
            ServerPlayer byName = server.getPlayerList().getPlayerByName(name);
            if (byName != null) {
                effectiveUuid = byName.getUUID();
                loadedPos = byName.position();
                loadedDimRef[0] = byName.level().dimension().location().toString();
                foundSaved = true;
            }
        }
        // 4. Fallback by username in server usercache.json + playerdata/<cachedUuid>.dat
        if (!foundSaved && name != null && !name.isBlank() && server.getProfileCache() != null) {
            var cached = server.getProfileCache().get(name);
            if (cached.isPresent()) {
                UUID cachedUuid = cached.get().getId();
                Vec3 datPos = readPlayerDataPos(cachedUuid, loadedDimRef);
                if (datPos != null) {
                    effectiveUuid = cachedUuid;
                    loadedPos = datPos;
                    foundSaved = true;
                }
            }
        }

        ctx.activeUuid = effectiveUuid;
        ctx.hasSavedLocation = foundSaved;
        ctx.standingDimension = loadedDimRef[0];
        // Compute server OP permission level from native ops.json
        int opLevel = 0;
        try {
            opLevel = Math.max(
                server.getProfilePermissions(new GameProfile(effectiveUuid, name)),
                server.getProfilePermissions(new GameProfile(uuid, name))
            );
        } catch (Throwable ignored) {}
        ctx.opLevel = opLevel;
        if (config.requireOpForCreative && opLevel < 2) {
            ctx.creative = false;
        }

        ServerLevel level = resolveStandingLevel();
        // Always register player in profile cache so FTB Teams / commands recognize the player
        try {
            if (server.getProfileCache() != null && name != null && !name.isBlank()) {
                server.getProfileCache().add(new GameProfile(effectiveUuid, name));
            }
        } catch (Throwable ignored) {}
        // Fallback standing pos when UUID has no saved server data (client will NOT auto-teleport)
        if (loadedPos == null) {
            BlockPos sp = level.getSharedSpawnPos();
            loadedPos = new Vec3(sp.getX() + 0.5, sp.getY() + 1.0, sp.getZ() + 0.5);
        }
        ctx.standingPos = loadedPos;

        // Bootstrap minimal playerdata & FTB Teams registration for brand-new players (never overwrite existing saves)
        if (!foundSaved && effectiveUuid != null) {
            bootstrapNewPlayerSaveAndTeam(level, effectiveUuid, name, loadedPos);
        }

        // Always position only the strictly isolated Web executor FakePlayer (never touch any online MC client or GameMode)
        ServerPlayer fp = FakePlayerFactory.get(level, getExecutorProfile());
        fp.setPos(loadedPos.x, loadedPos.y, loadedPos.z);
        return ctx.standingPos;
    }

    private void bootstrapNewPlayerSaveAndTeam(ServerLevel level, UUID uuid, String name, Vec3 pos) {
        try {
            Path playerDataDir = server.getWorldPath(LevelResource.PLAYER_DATA_DIR);
            Path datFile = playerDataDir.resolve(uuid.toString() + ".dat");
            if (!Files.exists(datFile)) {
                Files.createDirectories(playerDataDir);
                CompoundTag tag = new CompoundTag();
                tag.putInt("DataVersion", net.minecraft.SharedConstants.getCurrentVersion().getDataVersion().getVersion());
                ListTag posTag = new ListTag();
                posTag.add(net.minecraft.nbt.DoubleTag.valueOf(pos.x));
                posTag.add(net.minecraft.nbt.DoubleTag.valueOf(pos.y));
                posTag.add(net.minecraft.nbt.DoubleTag.valueOf(pos.z));
                tag.put("Pos", posTag);
                ListTag rotTag = new ListTag();
                rotTag.add(net.minecraft.nbt.FloatTag.valueOf(0.0f));
                rotTag.add(net.minecraft.nbt.FloatTag.valueOf(0.0f));
                tag.put("Rotation", rotTag);
                tag.putString("Dimension", level.dimension().location().toString());
                tag.putFloat("Health", 20.0f);
                tag.putInt("foodLevel", 20);
                tag.putInt("playerGameType", GameType.SURVIVAL.getId());
                NbtIo.writeCompressed(tag, datFile);
            }
        } catch (Throwable t) {
            dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.debug("[PlayerContext] Minimal playerdata bootstrap skipped for {}: {}", name, t.getMessage());
        }
        try {
            Class<?> apiCls = Class.forName("dev.ftb.mods.ftbteams.api.FTBTeamsAPI");
            Object api = apiCls.getMethod("api").invoke(null);
            if (api == null) return;
            Object mgr = api.getClass().getMethod("getManager").invoke(api);
            if (mgr == null) return;
            var existingOpt = (java.util.Optional<?>) mgr.getClass().getMethod("getTeamForPlayerID", UUID.class).invoke(mgr, uuid);
            if (existingOpt != null && existingOpt.isPresent()) return;
            ServerPlayer stub = FakePlayerFactory.get(level, new GameProfile(uuid, name != null && !name.isBlank() ? name : uuid.toString().substring(0, 8)));
            stub.setPos(pos.x, pos.y, pos.z);
            mgr.getClass().getMethod("playerLoggedIn", ServerPlayer.class, UUID.class, String.class)
                .invoke(mgr, stub, uuid, name != null ? name : "");
        } catch (Throwable t) {
            dev.webmodpacks.bridge.WebModpacksBridgeMod.LOGGER.debug("[PlayerContext] FTB Teams bootstrap skipped for {}: {}", name, t.getMessage());
        }
    }

    public void clearBoundAccount() {
        s().clearAccount(config.dimension);
    }

    public void restoreIdleSpectator(ServerPlayer player) {
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.standingPos != null) {
            player.setPos(ctx.standingPos.x, ctx.standingPos.y, ctx.standingPos.z);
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
        this.inventoryStore = new PlayerInventoryStore(server);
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

    /** Strictly separate FakePlayer identity so Web never collides with an online MC client player. */
    public GameProfile getExecutorProfile() {
        UUID baseUuid = getAccountUuid();
        String baseName = getAccountName();
        UUID execUuid = UUID.nameUUIDFromBytes(("WebModpacksExecutor:" + baseUuid).getBytes(StandardCharsets.UTF_8));
        String execName = (baseName.length() > 12 ? baseName.substring(0, 12) : baseName) + "_Web";
        return new GameProfile(execUuid, execName);
    }

    public ServerPlayer resolvePlayer(ServerLevel level) {
        ServerPlayer fp = FakePlayerFactory.get(level, getExecutorProfile());
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.activeUuid != null) {
            inventoryStore.loadOnce(ctx.activeUuid, fp);
            activeExecutors.put(ctx.activeUuid, fp);
        } else if (config.guestSpawnEditEnabled) {
            ensureGuestPalette(fp);
        }
        return fp;
    }

    public void saveCurrentAccountInventory() {
        WebSessionContext ctx = s();
        if (ctx.loggedIn && ctx.activeUuid != null) {
            ServerPlayer fp = activeExecutors.get(ctx.activeUuid);
            if (fp != null) inventoryStore.save(ctx.activeUuid, fp);
        }
    }

    public void saveAllInventories() {
        for (Map.Entry<UUID, ServerPlayer> e : activeExecutors.entrySet()) {
            inventoryStore.save(e.getKey(), e.getValue());
        }
    }

    public boolean isOnlineRealPlayer(ServerPlayer player) {
        return server.getPlayerList().getPlayer(player.getUUID()) != null;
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
                slots.add(slotObj);
            }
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
        out.addProperty("dimension", displayDim);
        out.add("position", posObj);
        out.addProperty("xpLevel", player.experienceLevel);
        return out;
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
        if (config.requireOpForCreative && !ctx.isOp()) {
            throw new SecurityException("需要服务器 OP 权限才能切换创造模式");
        }
        ctx.creative = params.has("creative") && params.get("creative").getAsBoolean();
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
        if (config.requireOpForCreative && !ctx.isOp()) {
            throw new SecurityException("需要服务器 OP 权限才能在创造模式获取物品");
        }
        if (!ctx.creative) {
            throw new IllegalStateException("Creative mode is required to spawn items");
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
        String itemId = params.get("itemId").getAsString();
        ServerLevel level = ctx.loggedIn ? resolveStandingLevel() : server.overworld();
        ServerPlayer player = resolvePlayer(level);
        Inventory inv = player.getInventory();

        // 1. Already in hotbar (0..8)? Just select it.
        for (int i = 0; i < 9; i++) {
            ItemStack st = inv.getItem(i);
            if (!st.isEmpty() && BuiltInRegistries.ITEM.getKey(st.getItem()).toString().equals(itemId)) {
                ctx.selectedHotbar = i;
                inv.selected = i;
                return getPlayerStateJson();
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
                return getPlayerStateJson();
            }
        }

        // 3. Creative mode: spawn into hotbar; move displaced item cleanly back into backpack (9..35)
        if (ctx.creative && (!config.requireOpForCreative || ctx.isOp())) {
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
        return getPlayerStateJson();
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
