package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import com.mojang.authlib.properties.Property;
import com.mojang.authlib.yggdrasil.ProfileResult;
import net.minecraft.ChatFormatting;
import net.minecraft.core.Rotations;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.decoration.ArmorStand;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.component.DyedItemColor;
import net.minecraft.world.item.component.ResolvableProfile;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

/**
 * Zero-client-mod mutual visibility bridge:
 *  - MC clients see the Web player as a VISIBLE, GLOWING cyan-armored holographic ArmorStand
 *    with the logged-in player's head skin, live head/arm pitch, held mainhand item, and "[Web] name" tag
 *    (clearly visible in Survival, Creative, AND Spectator modes — no invisible Marker culling).
 *  - Web clients receive real-time positions, body/head rotations, skin URL & slim model,
 *    held/offhand items, armor, sneaking, sprinting, elytra flight, and swing state of all online MC players.
 */
public class WebAvatarService {
    private static final String AVATAR_TAG = "wmp_web_avatar";
    private static final int HOLO_COLOR = 0x38BDF8;
    // Lock all equipment slots so MC players cannot pull items off the avatar
    private static final int DISABLED_SLOTS_ALL = 0x3F3F3F;

    private record SkinInfo(String url, boolean slim) {}

    private final MinecraftServer server;
    private final PlayerContextService playerService;
    private final Map<UUID, SkinInfo> skinCache = new ConcurrentHashMap<>();
    private final Map<String, ArmorStand> avatars = new ConcurrentHashMap<>();
    private final Map<String, String> avatarDims = new ConcurrentHashMap<>();
    private final Map<String, String> avatarUuids = new ConcurrentHashMap<>();
    /** Skin URL -> PNG data URL. Fetched server-side so WebGL textures work on static deployments without CORS. */
    private final Map<String, String> skinDataCache = new ConcurrentHashMap<>();
    private final Set<String> skinFetchInFlight = ConcurrentHashMap.newKeySet();
    private final HttpClient skinHttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(5))
        .followRedirects(HttpClient.Redirect.NORMAL)
        .build();
    private BiConsumer<String, JsonElement> broadcaster;
    private String lastPlayersSig = "";

    public WebAvatarService(MinecraftServer server, PlayerContextService playerService) {
        this.server = server;
        this.playerService = playerService;
    }

    public void setBroadcaster(BiConsumer<String, JsonElement> broadcaster) {
        this.broadcaster = broadcaster;
    }

    private ServerLevel resolveLevel(String dimId) {
        if (dimId != null && !dimId.isBlank()) {
            net.minecraft.resources.ResourceLocation rl = net.minecraft.resources.ResourceLocation.tryParse(dimId);
            if (rl != null) {
                ServerLevel lvl = server.getLevel(net.minecraft.resources.ResourceKey.create(net.minecraft.core.registries.Registries.DIMENSION, rl));
                if (lvl != null) return lvl;
            }
        }
        return playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
    }

    private void purgeStaleAvatars(ServerLevel level, double cx, double cy, double cz) {
        try {
            AABB box = new AABB(cx - 256, cy - 256, cz - 256, cx + 256, cy + 256, cz + 256);
            for (ArmorStand st : level.getEntitiesOfClass(ArmorStand.class, box, e -> e.getTags().contains(AVATAR_TAG))) {
                if (!avatars.containsValue(st)) st.discard();
            }
        } catch (Throwable ignored) {}
    }

    private GameProfile resolveSkinnedProfile() {
        UUID accountUuid = playerService.getAccountUuid();
        ServerPlayer online = server.getPlayerList().getPlayer(accountUuid);
        if (online != null) return online.getGameProfile();
        try {
            ProfileResult pr = server.getSessionService().fetchProfile(accountUuid, false);
            if (pr != null && pr.profile() != null) return pr.profile();
        } catch (Throwable ignored) {}
        return playerService.getAccountProfile();
    }

    private ItemStack createDyedLeatherPiece(net.minecraft.world.item.Item item) {
        ItemStack stack = new ItemStack(item);
        try {
            stack.set(DataComponents.DYED_COLOR, new DyedItemColor(HOLO_COLOR, false));
        } catch (Throwable ignored) {}
        return stack;
    }

    private ArmorStand ensureAvatar(String sessionId, ServerLevel level, double x, double y, double z, float yaw) {
        String dimStr = level.dimension().location().toString();
        String pUuid = playerService.getAccountUuid().toString();
        ArmorStand current = avatars.get(sessionId);
        String curDim = avatarDims.getOrDefault(sessionId, "");
        String curUuid = avatarUuids.getOrDefault(sessionId, "");

        if (current != null && (!current.isAlive() || current.isRemoved() || !dimStr.equals(curDim))) {
            try { current.discard(); } catch (Throwable ignored) {}
            avatars.remove(sessionId);
            avatarDims.remove(sessionId);
            avatarUuids.remove(sessionId);
            current = null;
        }

        if (current == null) {
            purgeStaleAvatars(level, x, y, z);
            ArmorStand stand = EntityType.ARMOR_STAND.create(level);
            if (stand == null) return null;
            stand.setPos(x, y - 1.15, z);
            stand.setYRot(yaw);
            stand.setYHeadRot(yaw);
            stand.setYBodyRot(yaw);
            stand.setInvisible(false);
            stand.setNoGravity(true);
            stand.setNoBasePlate(true);
            stand.setShowArms(true);
            stand.setSilent(true);
            stand.setInvulnerable(true);
            stand.setGlowingTag(true);
            stand.addTag(AVATAR_TAG);
            try {
                CompoundTag tag = new CompoundTag();
                stand.saveWithoutId(tag);
                tag.putBoolean("Marker", false);
                tag.putBoolean("Invisible", false);
                tag.putBoolean("NoBasePlate", true);
                tag.putBoolean("ShowArms", true);
                tag.putBoolean("NoGravity", true);
                tag.putBoolean("Silent", true);
                tag.putBoolean("Invulnerable", true);
                tag.putBoolean("Glowing", true);
                tag.putInt("DisabledSlots", DISABLED_SLOTS_ALL);
                stand.load(tag);
            } catch (Throwable ignored) {}

            stand.setCustomName(
                Component.literal("[Web] " + playerService.getAccountName())
                    .withStyle(ChatFormatting.AQUA)
            );
            stand.setCustomNameVisible(true);
            applyOutfitAndHead(stand);
            applyHeldItem(stand, playerService.resolvePlayer(level));

            level.addFreshEntity(stand);
            avatars.put(sessionId, stand);
            avatarDims.put(sessionId, dimStr);
            avatarUuids.put(sessionId, pUuid);
            return stand;
        } else if (!pUuid.equals(curUuid)) {
            current.setCustomName(
                Component.literal("[Web] " + playerService.getAccountName())
                    .withStyle(ChatFormatting.AQUA)
            );
            applyOutfitAndHead(current);
            avatarUuids.put(sessionId, pUuid);
        }
        return current;
    }

    private void applyOutfitAndHead(ArmorStand stand) {
        try {
            ItemStack head = new ItemStack(Items.PLAYER_HEAD);
            head.set(DataComponents.PROFILE, new ResolvableProfile(resolveSkinnedProfile()));
            stand.setItemSlot(EquipmentSlot.HEAD, head);
            stand.setItemSlot(EquipmentSlot.CHEST, createDyedLeatherPiece(Items.LEATHER_CHESTPLATE));
            stand.setItemSlot(EquipmentSlot.LEGS, createDyedLeatherPiece(Items.LEATHER_LEGGINGS));
            stand.setItemSlot(EquipmentSlot.FEET, createDyedLeatherPiece(Items.LEATHER_BOOTS));
        } catch (Throwable ignored) {}
    }

    private void applyHeldItem(ArmorStand stand, ServerPlayer webPlayer) {
        try {
            ItemStack held = webPlayer.getMainHandItem();
            stand.setItemSlot(EquipmentSlot.MAINHAND, held.isEmpty() ? ItemStack.EMPTY : held.copy());
        } catch (Throwable ignored) {}
    }

    public JsonObject updateFromCamera(JsonObject params) {
        JsonObject out = new JsonObject();
        String sessionId = playerService.getSessionManager().currentSessionId();
        // Guest spectators never spawn visible avatars in MC world
        if (!playerService.isLoggedIn()) {
            cleanupSession(sessionId);
            out.addProperty("ok", true);
            out.addProperty("spectator", true);
            return out;
        }
        double x = params.has("x") ? params.get("x").getAsDouble() : 0.0;
        double y = params.has("y") ? params.get("y").getAsDouble() : 65.0;
        double z = params.has("z") ? params.get("z").getAsDouble() : 0.0;
        String dim = params.has("dimension") && !params.get("dimension").isJsonNull()
            ? params.get("dimension").getAsString() : null;

        ServerLevel level = resolveLevel(dim);
        // Logged-in Web players are real headless ServerPlayers (or the real client itself in proxy
        // mode), so they are already visible to MC clients. Never spawn an extra ArmorStand duplicate.
        cleanupSession(sessionId);
        playerService.updateStandingPos(new Vec3(x, y - 1.15, z), level.dimension().location().toString());
        out.addProperty("ok", true);
        out.addProperty("executionMode", playerService.getExecutionMode());
        return out;
    }

    public void refreshHeldItem() {
        // No holographic ArmorStand for logged-in players; the real player entity carries the held item.
    }

    public Vec3 getAvatarPosition(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return null;
        ArmorStand stand = avatars.get(sessionId);
        return stand != null && stand.isAlive() && !stand.isRemoved() ? stand.position() : null;
    }

    public void cleanupSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return;
        ArmorStand stand = avatars.remove(sessionId);
        avatarDims.remove(sessionId);
        avatarUuids.remove(sessionId);
        if (stand != null) {
            try { stand.discard(); } catch (Throwable ignored) {}
        }
    }

    public void cleanup() {
        for (ArmorStand stand : avatars.values()) {
            try { stand.discard(); } catch (Throwable ignored) {}
        }
        avatars.clear();
        avatarDims.clear();
        avatarUuids.clear();
    }

    private SkinInfo extractSkinInfo(ServerPlayer p) {
        UUID id = p.getUUID();
        SkinInfo cached = skinCache.get(id);
        if (cached != null) return cached;
        for (Property prop : p.getGameProfile().getProperties().get("textures")) {
            try {
                String decoded = new String(Base64.getDecoder().decode(prop.value()), StandardCharsets.UTF_8);
                JsonObject texJson = JsonParser.parseString(decoded).getAsJsonObject();
                if (texJson.has("textures") && texJson.get("textures").isJsonObject()) {
                    JsonObject textures = texJson.getAsJsonObject("textures");
                    if (textures.has("SKIN") && textures.get("SKIN").isJsonObject()) {
                        JsonObject skin = textures.getAsJsonObject("SKIN");
                        String url = skin.has("url") ? skin.get("url").getAsString() : null;
                        boolean slim = false;
                        if (skin.has("metadata") && skin.get("metadata").isJsonObject()) {
                            JsonObject meta = skin.getAsJsonObject("metadata");
                            if (meta.has("model")) {
                                slim = "slim".equalsIgnoreCase(meta.get("model").getAsString());
                            }
                        }
                        if (url != null && !url.isBlank()) {
                            SkinInfo info = new SkinInfo(url, slim);
                            skinCache.put(id, info);
                            return info;
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    /**
     * Returns a cached data: URL for the skin PNG, or null while the asynchronous fetch is still
     * running. The next pollOnlinePlayers() then includes skinData and triggers a broadcast.
     */
    private String resolveSkinData(String skinUrl) {
        if (skinUrl == null || skinUrl.isBlank()) return null;
        String cached = skinDataCache.get(skinUrl);
        if (cached != null) return cached;
        if (!skinUrl.startsWith("http://") && !skinUrl.startsWith("https://")) return null;
        if (!skinFetchInFlight.add(skinUrl)) return null;
        try {
            HttpRequest req = HttpRequest.newBuilder(URI.create(skinUrl))
                .timeout(Duration.ofSeconds(8))
                .header("User-Agent", "MC-WebBridge/2.0 (skin texture fetch)")
                .GET()
                .build();
            skinHttpClient.sendAsync(req, HttpResponse.BodyHandlers.ofByteArray()).whenComplete((resp, err) -> {
                try {
                    if (err != null || resp == null || resp.statusCode() / 100 != 2) return;
                    byte[] body = resp.body();
                    if (body == null || body.length == 0 || body.length > 1024 * 1024) return;
                    String ct = resp.headers().firstValue("content-type").orElse("image/png");
                    if (!ct.toLowerCase().startsWith("image/")) ct = "image/png";
                    int semi = ct.indexOf(';');
                    if (semi > 0) ct = ct.substring(0, semi).trim();
                    skinDataCache.put(skinUrl, "data:" + ct + ";base64," + Base64.getEncoder().encodeToString(body));
                } catch (Throwable ignored) {
                } finally {
                    skinFetchInFlight.remove(skinUrl);
                }
            });
        } catch (Throwable t) {
            skinFetchInFlight.remove(skinUrl);
        }
        return null;
    }

    private static String itemIdOrNull(ItemStack stack) {
        if (stack == null || stack.isEmpty()) return null;
        return BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
    }

    public void pollOnlinePlayers() {
        if (broadcaster == null) return;
        List<ServerPlayer> list = server.getPlayerList().getPlayers();
        JsonArray arr = new JsonArray();
        for (ServerPlayer p : list) {
            JsonObject obj = new JsonObject();
            obj.addProperty("uuid", p.getUUID().toString());
            obj.addProperty("name", p.getGameProfile().getName());
            obj.addProperty("x", Math.round(p.getX() * 100.0) / 100.0);
            obj.addProperty("y", Math.round(p.getY() * 100.0) / 100.0);
            obj.addProperty("z", Math.round(p.getZ() * 100.0) / 100.0);
            obj.addProperty("yaw", Math.round(p.getYRot() * 10.0) / 10.0);
            obj.addProperty("bodyYaw", Math.round(p.yBodyRot * 10.0) / 10.0);
            obj.addProperty("headYaw", Math.round(p.getYHeadRot() * 10.0) / 10.0);
            obj.addProperty("pitch", Math.round(p.getXRot() * 10.0) / 10.0);
            obj.addProperty("dimension", p.level().dimension().location().toString());

            SkinInfo skin = extractSkinInfo(p);
            if (skin != null) {
                obj.addProperty("skinUrl", skin.url());
                obj.addProperty("slim", skin.slim());
                String skinData = resolveSkinData(skin.url());
                if (skinData != null) obj.addProperty("skinData", skinData);
            }

            String held = itemIdOrNull(p.getMainHandItem());
            if (held != null) obj.addProperty("heldItem", held);
            String offhand = itemIdOrNull(p.getOffhandItem());
            if (offhand != null) obj.addProperty("offhandItem", offhand);

            JsonObject armor = new JsonObject();
            String aHead = itemIdOrNull(p.getItemBySlot(EquipmentSlot.HEAD));
            String aChest = itemIdOrNull(p.getItemBySlot(EquipmentSlot.CHEST));
            String aLegs = itemIdOrNull(p.getItemBySlot(EquipmentSlot.LEGS));
            String aFeet = itemIdOrNull(p.getItemBySlot(EquipmentSlot.FEET));
            if (aHead != null) armor.addProperty("head", aHead);
            if (aChest != null) armor.addProperty("chest", aChest);
            if (aLegs != null) armor.addProperty("legs", aLegs);
            if (aFeet != null) armor.addProperty("feet", aFeet);
            if (!armor.isEmpty()) obj.add("armor", armor);

            obj.addProperty("sneaking", p.isShiftKeyDown());
            obj.addProperty("sprinting", p.isSprinting());
            obj.addProperty("elytraFlying", p.isFallFlying());
            obj.addProperty("swinging", p.swinging);
            arr.add(obj);
        }
        String sig = arr.toString();
        if (!sig.equals(lastPlayersSig)) {
            lastPlayersSig = sig;
            broadcaster.accept("world.players", arr);
        }
    }
}
