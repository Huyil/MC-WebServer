package dev.webmodpacks.bridge.config;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

public class BridgeConfig {
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();

    /** Multiplex HTTP (/health, /status) and WebSocket (/ws) directly on MC's game port (e.g. 25565). */
    public boolean shareMcPort = true;
    /** Optional standalone HTTP/WS listener port (disabled by default when shareMcPort is enabled). */
    public boolean enableStandalonePort = false;
    public String bindHost = "127.0.0.1";
    public int port = 25580;
    /**
     * Optional extra shared secret for Gateway -> Bridge WS/status requests.
     * Empty by default: authentication is verified via Yggdrasil accessToken + OP permissions,
     * while unauthenticated browsers are restricted to read-only guest spectator mode.
     */
    public String token = "";

    /** Default public Microsoft OAuth Client ID written when generating a fresh config (can be replaced with your own Azure App ID). */
    public static final String DEFAULT_MICROSOFT_CLIENT_ID = "c36a9fb6-4f2a-41ff-90bd-ae7cc92031eb";
    /**
     * Allow Microsoft / Xbox Live Device Code Flow login for servers that accept Mojang
     * accounts alongside (or instead of) a Yggdrasil skin site.
     */
    public boolean allowMicrosoftAuth = false;
    /** Azure App Registration Client ID (Public client / consumers) used for Microsoft Device Code Flow. */
    public String microsoftClientId = DEFAULT_MICROSOFT_CLIENT_ID;

    public boolean allowGuestSpectator = true;
    /** Legacy boolean kept for config compatibility; migrated to creativePermissionLevel. */
    public boolean requireOpForCreative = true;
    /** Legacy boolean kept for config compatibility; migrated to ftbChunksBypassPermissionLevel. */
    public boolean enforceFtbChunksClaim = true;
    /** Current logged-in account's Minecraft permission level must reach this to toggle creative / give items. */
    public int creativePermissionLevel = 2;
    /** Accounts at or above this permission level bypass FTB Chunks claim checks; 0 disables claim enforcement. */
    public int ftbChunksBypassPermissionLevel = 2;

    /**
     * Temporary (not logged in) visitors may build inside the spawn plot. Disabled by default;
     * enable explicitly per server if the spawn plot should be publicly editable.
     */
    public boolean guestSpawnEditEnabled = false;
    public int guestBuildRadiusChunks = 1;
    public List<String> guestBuildPalette = new ArrayList<>(List.of(
        "minecraft:oak_planks",
        "minecraft:spruce_planks",
        "minecraft:stripped_dark_oak_log",
        "minecraft:cobblestone",
        "minecraft:stone_bricks",
        "minecraft:mossy_stone_brick_stairs",
        "minecraft:spruce_stairs",
        "minecraft:glass",
        "minecraft:lantern"
    ));
    public int maxWsConnections = 64;
    public int maxRpcPerSecond = 60;

    /** Direct browser connect: TLS (wss:// / https://) on the shared MC game port; built-in cert bootstrap. */
    public boolean enableTls = true;
    public String tlsCertPath = "";
    public String tlsKeyPath = "";
    /** Optional HTTPS endpoint returning JSON {fullchain, privkey, sha256} for zero-restart auto cert renewal. */
    public String tlsSyncUrl = "";
    /** Bearer token sent in Authorization header when fetching tlsSyncUrl (never logged). */
    public String tlsSyncToken = "";
    /** Interval in minutes to check tlsSyncUrl and local cert/key mtimes for hot reload. */
    public int tlsReloadIntervalMinutes = 60;
    /** When enableTls is on and no cert/key exists yet, generate a built-in self-signed cert. */
    public boolean tlsAutoGenerateSelfSigned = true;
    /** DNS names / IP addresses placed into a generated self-signed certificate SAN. */
    public List<String> tlsSubjectAltNames = new ArrayList<>();
    /** Comma-separated CORS origin allowlist for direct browser requests (* allows all). */
    public String allowedOrigins = "*";

    /** Generic runtime identifier of the asset/language pack served to the web client. */
    public static final String DEFAULT_PACK_ID = "webmodpacks";
    public static final String DEFAULT_PACK_NAME = "Web Modpacks";
    public String packId = DEFAULT_PACK_ID;
    public String packName = DEFAULT_PACK_NAME;
    /** Prefer the server.properties MOTD shown in the MC server ping as the runtime packName. */
    public boolean useMotdAsPackName = true;
    /** Optional SkyblockBuilder-specific UI helpers (e.g. the default /sky home shortcut). */
    public boolean skyblockBuilderIntegration = true;
    public String defaultPlayerName = "Huyil";
    public String defaultPlayerUuid = "";
    public String dimension = "minecraft:overworld";
    /**
     * Dynamically force-load chunks around the active Web view. Radius in chunks, capped by the
     * server's configured view distance; 0 disables. Replaces the old fixed island-center loading.
     */
    public int forceLoadViewRadiusChunks = 3;
    /** Deprecated: old fixed island-center force loading; no longer used by the bridge. */
    public boolean forceLoadIsland = false;

    public boolean autoDetectSpawn = true;
    public int islandCenterX = 0;
    public int islandCenterY = 100;
    public int islandCenterZ = 0;
    public int islandRadius = 20;
    public int islandMinY = 64;
    public int islandMaxY = 127;

    /** Optional AE2 ME controller / terminal block position for global fallback binding */
    public boolean hasAe2Pos = false;
    public int ae2X = 0;
    public int ae2Y = 65;
    public int ae2Z = 0;

    public void copyFrom(BridgeConfig other) {
        if (other == null) return;
        this.allowGuestSpectator = other.allowGuestSpectator;
        this.requireOpForCreative = other.requireOpForCreative;
        this.enforceFtbChunksClaim = other.enforceFtbChunksClaim;
        this.creativePermissionLevel = other.creativePermissionLevel;
        this.ftbChunksBypassPermissionLevel = other.ftbChunksBypassPermissionLevel;
        this.guestSpawnEditEnabled = other.guestSpawnEditEnabled;
        this.guestBuildRadiusChunks = other.guestBuildRadiusChunks;
        if (other.guestBuildPalette != null) {
            this.guestBuildPalette = new ArrayList<>(other.guestBuildPalette);
        }
        this.maxWsConnections = other.maxWsConnections > 0 ? other.maxWsConnections : 64;
        this.maxRpcPerSecond = other.maxRpcPerSecond > 0 ? other.maxRpcPerSecond : 60;
        this.forceLoadIsland = other.forceLoadIsland;
        this.forceLoadViewRadiusChunks = other.forceLoadViewRadiusChunks;
        this.packId = other.packId != null ? other.packId : this.packId;
        this.packName = other.packName != null ? other.packName : this.packName;
        this.useMotdAsPackName = other.useMotdAsPackName;
        this.skyblockBuilderIntegration = other.skyblockBuilderIntegration;
        this.tlsAutoGenerateSelfSigned = other.tlsAutoGenerateSelfSigned;
        if (other.tlsSubjectAltNames != null) this.tlsSubjectAltNames = new ArrayList<>(other.tlsSubjectAltNames);
        this.token = other.token != null ? other.token : "";
        this.allowMicrosoftAuth = other.allowMicrosoftAuth;
        this.microsoftClientId = other.microsoftClientId != null ? other.microsoftClientId : "";
        this.allowedOrigins = other.allowedOrigins != null ? other.allowedOrigins : "*";
    }

    public String resolveMicrosoftClientId() {
        if (microsoftClientId != null && !microsoftClientId.isBlank()) return microsoftClientId.trim();
        String env1 = System.getenv("WMP_MICROSOFT_CLIENT_ID");
        if (env1 != null && !env1.isBlank()) return env1.trim();
        String env2 = System.getenv("MICROSOFT_CLIENT_ID");
        if (env2 != null && !env2.isBlank()) return env2.trim();
        return "";
    }

    /** Runtime pack name: the server ping MOTD when enabled, otherwise the configured packName. */
    public String resolvePackName(net.minecraft.server.MinecraftServer server) {
        if (useMotdAsPackName && server != null) {
            try {
                String motd = server.getMotd();
                if (motd != null && !motd.isBlank()) return motd.trim();
            } catch (Throwable ignored) {}
        }
        return (packName != null && !packName.isBlank()) ? packName : DEFAULT_PACK_NAME;
    }

    public static BridgeConfig loadOrCreate(Path file) {
        try {
            if (Files.exists(file)) {
                String raw = Files.readString(file, StandardCharsets.UTF_8);
                JsonObject rawObj = JsonParser.parseString(raw).getAsJsonObject();
                BridgeConfig parsed = GSON.fromJson(rawObj, BridgeConfig.class);
                if (parsed != null) {
                    if (!rawObj.has("creativePermissionLevel")) {
                        parsed.creativePermissionLevel = parsed.requireOpForCreative ? 2 : 0;
                    }
                    if (!rawObj.has("ftbChunksBypassPermissionLevel")) {
                        parsed.ftbChunksBypassPermissionLevel = parsed.enforceFtbChunksClaim ? 2 : 0;
                    }
                    parsed.creativePermissionLevel = Math.max(0, Math.min(4, parsed.creativePermissionLevel));
                    parsed.ftbChunksBypassPermissionLevel = Math.max(0, Math.min(4, parsed.ftbChunksBypassPermissionLevel));
                    parsed.forceLoadViewRadiusChunks = Math.max(0, Math.min(32, parsed.forceLoadViewRadiusChunks));
                    if (parsed.bindHost == null || parsed.bindHost.isBlank()) parsed.bindHost = "127.0.0.1";
                    if (parsed.token == null) parsed.token = "";
                    if (!rawObj.has("microsoftClientId")) {
                        parsed.microsoftClientId = DEFAULT_MICROSOFT_CLIENT_ID;
                    } else if (parsed.microsoftClientId == null) {
                        parsed.microsoftClientId = "";
                    }
                    if ("wmp-dev-token-change-me".equals(parsed.token)) {
                        parsed.token = "";
                        WebModpacksBridgeMod.LOGGER.info("[WebModpacksBridge] Cleared deprecated dev token; using Yggdrasil + guest spectator auth");
                    }
                    if (parsed.maxWsConnections <= 0) parsed.maxWsConnections = 64;
                    if (parsed.maxRpcPerSecond <= 0) parsed.maxRpcPerSecond = 60;
                    parsed.guestBuildRadiusChunks = Math.max(0, Math.min(8, parsed.guestBuildRadiusChunks));
                    if (parsed.guestBuildPalette == null || parsed.guestBuildPalette.isEmpty()) {
                        parsed.guestBuildPalette = new BridgeConfig().guestBuildPalette;
                    }
                    if (parsed.allowedOrigins == null) parsed.allowedOrigins = "*";
                    if (parsed.tlsCertPath == null) parsed.tlsCertPath = "";
                    if (parsed.tlsKeyPath == null) parsed.tlsKeyPath = "";
                    if (parsed.tlsSyncUrl == null) parsed.tlsSyncUrl = "";
                    if (parsed.tlsSyncToken == null) parsed.tlsSyncToken = "";
                    if (parsed.tlsReloadIntervalMinutes <= 0) parsed.tlsReloadIntervalMinutes = 60;
                    if (parsed.tlsSubjectAltNames == null) parsed.tlsSubjectAltNames = new ArrayList<>();
                    // packId / packName describe the SERVER's own resource pack and modpack identity
                    // (they also feed the FTB Quests book title). They belong to the server config and
                    // must never be rewritten by project branding/migrations; only missing values fall
                    // back to the generic defaults.
                    if (parsed.packId == null || parsed.packId.isBlank()) parsed.packId = DEFAULT_PACK_ID;
                    if (parsed.packName == null || parsed.packName.isBlank()) parsed.packName = DEFAULT_PACK_NAME;
                    return parsed;
                }
            }
            BridgeConfig def = new BridgeConfig();
            Files.createDirectories(file.getParent());
            Files.writeString(file, GSON.toJson(def), StandardCharsets.UTF_8);
            return def;
        } catch (IOException e) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to load/write config at {}: {}", file, e.getMessage());
            return new BridgeConfig();
        }
    }
}
