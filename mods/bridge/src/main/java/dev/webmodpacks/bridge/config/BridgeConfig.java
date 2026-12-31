package dev.webmodpacks.bridge.config;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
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

    public boolean allowGuestSpectator = true;
    public boolean requireOpForCreative = true;
    public boolean enforceFtbChunksClaim = true;

    /**
     * Temporary (not logged in) visitors may build inside the spawn plot. The plot is the square
     * of chunks around the shared spawn chunk; everything outside remains login-only.
     */
    public boolean guestSpawnEditEnabled = true;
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

    /** Direct browser connect: optional TLS (wss:// / https://) on the shared MC game port. */
    public boolean enableTls = false;
    public String tlsCertPath = "";
    public String tlsKeyPath = "";
    /** Optional HTTPS endpoint returning JSON {fullchain, privkey, sha256} for zero-restart auto cert renewal. */
    public String tlsSyncUrl = "";
    /** Bearer token sent in Authorization header when fetching tlsSyncUrl (never logged). */
    public String tlsSyncToken = "";
    /** Interval in minutes to check tlsSyncUrl and local cert/key mtimes for hot reload. */
    public int tlsReloadIntervalMinutes = 60;
    /** Comma-separated CORS origin allowlist for direct browser requests (* allows all). */
    public String allowedOrigins = "*";

    /** Generic runtime identifier of the asset/language pack served to the web client. */
    public static final String DEFAULT_PACK_ID = "webmodpacks";
    public static final String DEFAULT_PACK_NAME = "Web Modpacks";
    public String packId = DEFAULT_PACK_ID;
    public String packName = DEFAULT_PACK_NAME;
    public String defaultPlayerName = "Huyil";
    public String defaultPlayerUuid = "";
    public String dimension = "minecraft:overworld";

    public boolean autoDetectSpawn = true;
    public int islandCenterX = 0;
    public int islandCenterY = 100;
    public int islandCenterZ = 0;
    public int islandRadius = 20;
    public int islandMinY = 64;
    public int islandMaxY = 127;
    public boolean forceLoadIsland = false;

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
        this.guestSpawnEditEnabled = other.guestSpawnEditEnabled;
        this.guestBuildRadiusChunks = other.guestBuildRadiusChunks;
        if (other.guestBuildPalette != null) {
            this.guestBuildPalette = new ArrayList<>(other.guestBuildPalette);
        }
        this.maxWsConnections = other.maxWsConnections > 0 ? other.maxWsConnections : 64;
        this.maxRpcPerSecond = other.maxRpcPerSecond > 0 ? other.maxRpcPerSecond : 60;
        this.forceLoadIsland = other.forceLoadIsland;
        this.packId = other.packId != null ? other.packId : this.packId;
        this.packName = other.packName != null ? other.packName : this.packName;
        this.token = other.token != null ? other.token : "";
        this.allowedOrigins = other.allowedOrigins != null ? other.allowedOrigins : "*";
    }

    public static BridgeConfig loadOrCreate(Path file) {
        try {
            if (Files.exists(file)) {
                String raw = Files.readString(file, StandardCharsets.UTF_8);
                BridgeConfig parsed = GSON.fromJson(raw, BridgeConfig.class);
                if (parsed != null) {
                    if (parsed.bindHost == null || parsed.bindHost.isBlank()) parsed.bindHost = "127.0.0.1";
                    if (parsed.token == null) parsed.token = "";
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
