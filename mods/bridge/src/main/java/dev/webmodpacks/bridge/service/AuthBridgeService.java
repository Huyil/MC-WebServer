package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import com.mojang.authlib.minecraft.MinecraftSessionService;
import com.mojang.authlib.properties.Property;
import com.mojang.authlib.yggdrasil.ProfileResult;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.phys.Vec3;

import java.lang.management.ManagementFactory;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

public class AuthBridgeService {
    private static final long TOKEN_CACHE_TTL_MS = 5 * 60 * 1000L; // 5 min
    private static final String MS_DEVICE_CODE_URL = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
    private static final String MS_TOKEN_URL = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
    private static final String MS_SCOPE = "XboxLive.signin offline_access";
    private static final String XBL_AUTH_URL = "https://user.auth.xboxlive.com/user/authenticate";
    private static final String XSTS_AUTH_URL = "https://xsts.auth.xboxlive.com/xsts/authorize";
    private static final String MC_XBOX_LOGIN_URL = "https://api.minecraftservices.com/authentication/login_with_xbox";
    private static final String MC_PROFILE_URL = "https://api.minecraftservices.com/minecraft/profile";

    private record CachedTokenAuth(UUID uuid, String name, String skinUrl, String provider, long verifiedAtMs) {}

    private static final class PendingMsDeviceFlow {
        final String flowId;
        final String deviceCode;
        final String userCode;
        final String verificationUri;
        final String verificationUriComplete;
        final long expiresAtMs;
        volatile int intervalSec;

        PendingMsDeviceFlow(String flowId, String deviceCode, String userCode, String verificationUri, String verificationUriComplete, long expiresAtMs, int intervalSec) {
            this.flowId = flowId;
            this.deviceCode = deviceCode;
            this.userCode = userCode;
            this.verificationUri = verificationUri;
            this.verificationUriComplete = verificationUriComplete;
            this.expiresAtMs = expiresAtMs;
            this.intervalSec = intervalSec;
        }
    }

    public record MsAuthResult(
        boolean ok,
        String status,
        String error,
        int interval,
        UUID uuid,
        String name,
        String skinUrl,
        String mcAccessToken,
        String msRefreshToken
    ) {}

    private final MinecraftServer server;
    private final PlayerContextService playerService;
    private final dev.webmodpacks.bridge.config.BridgeConfig config;
    private final HttpClient httpClient;
    private final String detectedYggdrasilUrl;
    private final ConcurrentHashMap<String, CachedTokenAuth> tokenCache = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, PendingMsDeviceFlow> pendingMsFlows = new ConcurrentHashMap<>();

    public AuthBridgeService(MinecraftServer server, PlayerContextService playerService, dev.webmodpacks.bridge.config.BridgeConfig config) {
        this.server = server;
        this.playerService = playerService;
        this.config = config;
        this.httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();
        this.detectedYggdrasilUrl = detectServerYggdrasilUrl(server);
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception ignored) {
            return input;
        }
    }

    private static String normalizeUrl(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s.isEmpty() ? null : s;
    }

    private static String detectServerYggdrasilUrl(MinecraftServer server) {
        // 1. Prefer explicit JVM arg / system prop / env (gives the real upstream URL, avoiding authlib-injector's local 127.0.0.1 proxy)
        try {
            List<String> args = ManagementFactory.getRuntimeMXBean().getInputArguments();
            for (String arg : args) {
                if (arg.startsWith("-javaagent:") && arg.toLowerCase().contains("authlib-injector") && arg.contains("=")) {
                    int eq = arg.indexOf('=');
                    String url = normalizeUrl(arg.substring(eq + 1));
                    if (url != null) return url;
                }
                if (arg.startsWith("-Dyggdrasil.api.root=")) {
                    String url = normalizeUrl(arg.substring("-Dyggdrasil.api.root=".length()));
                    if (url != null) return url;
                }
            }
        } catch (Exception ignored) {}
        String prop = System.getProperty("yggdrasil.api.root");
        if (prop != null && !prop.isBlank()) return normalizeUrl(prop);
        String env = System.getenv("YGGDRASIL_API_ROOT");
        if (env != null && !env.isBlank()) return normalizeUrl(env);
        // 2. Fallback: inspect MC server's built-in session service Environment (ignoring loopback injector proxies)
        try {
            MinecraftSessionService ss = server.getSessionService();
            if (ss != null) {
                for (Field f : ss.getClass().getDeclaredFields()) {
                    String fn = f.getName().toLowerCase();
                    if (fn.contains("env") || fn.contains("auth") || fn.contains("base")) {
                        f.setAccessible(true);
                        Object v = f.get(ss);
                        if (v == null) continue;
                        if (v instanceof String s && s.startsWith("http") && !s.contains("127.0.0.1") && !s.contains("localhost")) {
                            String norm = normalizeUrl(s);
                            if (norm != null) {
                                int idx = norm.indexOf("/sessionserver");
                                return idx > 0 ? norm.substring(0, idx) : norm;
                            }
                        }
                        try {
                            Method authHost = v.getClass().getMethod("authHost");
                            Object host = authHost.invoke(v);
                            if (host instanceof String hs && hs.startsWith("http") && !hs.contains("127.0.0.1") && !hs.contains("localhost")) {
                                String norm = normalizeUrl(hs);
                                if (norm != null) {
                                    int idx = norm.indexOf("/authserver");
                                    return idx > 0 ? norm.substring(0, idx) : norm;
                                }
                            }
                        } catch (Throwable ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static UUID parseUnsignedUuid(String raw) {
        String clean = raw.replace("-", "").trim();
        if (clean.length() != 32) {
            return UUID.fromString(raw);
        }
        String formatted = clean.substring(0, 8) + "-" +
            clean.substring(8, 12) + "-" +
            clean.substring(12, 16) + "-" +
            clean.substring(16, 20) + "-" +
            clean.substring(20, 32);
        return UUID.fromString(formatted);
    }

    private String extractSkinFromProfile(GameProfile profile) {
        if (profile == null) return null;
        for (Property prop : profile.getProperties().get("textures")) {
            try {
                String decoded = new String(Base64.getDecoder().decode(prop.value()), StandardCharsets.UTF_8);
                JsonObject texJson = JsonParser.parseString(decoded).getAsJsonObject();
                if (texJson.has("textures") && texJson.get("textures").isJsonObject()) {
                    JsonObject textures = texJson.getAsJsonObject("textures");
                    if (textures.has("SKIN") && textures.get("SKIN").isJsonObject()) {
                        JsonObject skin = textures.getAsJsonObject("SKIN");
                        if (skin.has("url")) return skin.get("url").getAsString();
                    }
                }
            } catch (Exception ignored) {}
        }
        return null;
    }

    private String fetchSkinUrl(String baseUrl, UUID uuid, String rawProfileId) {
        // Prefer MC server's built-in session service
        try {
            MinecraftSessionService ss = server.getSessionService();
            if (ss != null && uuid != null) {
                ProfileResult pr = ss.fetchProfile(uuid, false);
                if (pr != null && pr.profile() != null) {
                    String skin = extractSkinFromProfile(pr.profile());
                    if (skin != null) return skin;
                }
            }
        } catch (Throwable ignored) {}
        // Fallback: direct HTTP call to sessionserver
        try {
            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(baseUrl + "/sessionserver/session/minecraft/profile/" + rawProfileId))
                .timeout(Duration.ofSeconds(10))
                .GET()
                .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) return null;
            JsonObject profile = JsonParser.parseString(resp.body()).getAsJsonObject();
            if (!profile.has("properties") || !profile.get("properties").isJsonArray()) return null;
            JsonArray props = profile.getAsJsonArray("properties");
            for (JsonElement el : props) {
                if (!el.isJsonObject()) continue;
                JsonObject p = el.getAsJsonObject();
                if ("textures".equals(p.has("name") ? p.get("name").getAsString() : "")) {
                    String b64 = p.get("value").getAsString();
                    String decoded = new String(Base64.getDecoder().decode(b64), StandardCharsets.UTF_8);
                    JsonObject texJson = JsonParser.parseString(decoded).getAsJsonObject();
                    if (texJson.has("textures") && texJson.get("textures").isJsonObject()) {
                        JsonObject textures = texJson.getAsJsonObject("textures");
                        if (textures.has("SKIN") && textures.get("SKIN").isJsonObject()) {
                            JsonObject skin = textures.getAsJsonObject("SKIN");
                            if (skin.has("url")) return skin.get("url").getAsString();
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    public boolean isMicrosoftAuthEnabled() {
        return config.allowMicrosoftAuth && !config.resolveMicrosoftClientId().isEmpty();
    }

    public JsonObject getAuthInfoJson() {
        JsonObject out = new JsonObject();
        if (detectedYggdrasilUrl != null) {
            out.addProperty("yggdrasilUrl", detectedYggdrasilUrl);
        } else {
            out.add("yggdrasilUrl", com.google.gson.JsonNull.INSTANCE);
        }
        out.addProperty("serverBound", detectedYggdrasilUrl != null);
        out.addProperty("microsoftAuthEnabled", isMicrosoftAuthEnabled());
        out.addProperty("onlineMode", server.usesAuthentication());
        out.addProperty("allowGuestSpectator", config.allowGuestSpectator);
        out.addProperty("guestBuildEnabled", config.guestSpawnEditEnabled);
        out.addProperty("guestBuildRadiusChunks", playerService.getGuestBuildRadiusChunks());
        out.addProperty("guestBuildDimension", config.dimension);
        if (config.guestSpawnEditEnabled) {
            int[] bounds = playerService.getGuestBuildBounds();
            out.addProperty("guestBuildMinX", bounds[0]);
            out.addProperty("guestBuildMaxX", bounds[1]);
            out.addProperty("guestBuildMinZ", bounds[2]);
            out.addProperty("guestBuildMaxZ", bounds[3]);
        }
        out.addProperty("loggedIn", playerService.isLoggedIn());
        out.addProperty("spectator", !playerService.isLoggedIn());
        out.addProperty("isOp", playerService.isOp());
        out.addProperty("opLevel", playerService.getOpLevel());
        out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
        if (playerService.isLoggedIn() && playerService.getActiveUuid() != null) {
            out.addProperty("provider", playerService.getAuthProvider());
            out.addProperty("uuid", playerService.getActiveUuid().toString());
            out.addProperty("name", playerService.getActiveName());
            if (playerService.getActiveSkinUrl() != null) {
                out.addProperty("skinUrl", playerService.getActiveSkinUrl());
            } else {
                out.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
            }
        }
        return out;
    }

    public JsonObject login(JsonObject params) {
        JsonObject out = new JsonObject();
        String baseUrl = detectedYggdrasilUrl;
        if (baseUrl == null && params.has("yggdrasilUrl") && !params.get("yggdrasilUrl").isJsonNull()) {
            baseUrl = normalizeUrl(params.get("yggdrasilUrl").getAsString());
        }
        if (baseUrl == null) {
            out.addProperty("ok", false);
            out.addProperty("error", "服务器未绑定 Yggdrasil 皮肤站认证器（未检测到 authlib-injector 启动参数）");
            return out;
        }
        String username = params.has("username") ? params.get("username").getAsString().trim() : "";
        String password = params.has("password") ? params.get("password").getAsString() : "";
        if (username.isEmpty() || password.isEmpty()) {
            out.addProperty("ok", false);
            out.addProperty("error", "请输入账号和密码");
            return out;
        }

        try {
            JsonObject agent = new JsonObject();
            agent.addProperty("name", "Minecraft");
            agent.addProperty("version", 1);
            JsonObject body = new JsonObject();
            body.add("agent", agent);
            body.addProperty("username", username);
            body.addProperty("password", password);
            body.addProperty("requestUser", true);

            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(baseUrl + "/authserver/authenticate"))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8))
                .build();

            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            JsonObject json = JsonParser.parseString(resp.body()).getAsJsonObject();
            if (resp.statusCode() < 200 || resp.statusCode() >= 300 || !json.has("selectedProfile")) {
                String msg = json.has("errorMessage") ? json.get("errorMessage").getAsString() : ("HTTP " + resp.statusCode());
                out.addProperty("ok", false);
                out.addProperty("error", "皮肤站认证失败：" + msg);
                return out;
            }

            JsonObject profile = json.getAsJsonObject("selectedProfile");
            String rawId = profile.get("id").getAsString();
            String name = profile.get("name").getAsString();
            UUID uuid = parseUnsignedUuid(rawId);
            String skinUrl = fetchSkinUrl(baseUrl, uuid, rawId);
            String accessToken = json.has("accessToken") ? json.get("accessToken").getAsString() : "";
            String clientToken = json.has("clientToken") ? json.get("clientToken").getAsString() : "";

            if (!accessToken.isEmpty()) {
                tokenCache.put(sha256Hex(accessToken), new CachedTokenAuth(uuid, name, skinUrl, "yggdrasil", System.currentTimeMillis()));
            }
            Vec3 spawnPos = playerService.bindAccount(uuid, name, skinUrl);
            playerService.setAuthProvider("yggdrasil");
            UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : uuid;
            String dim = playerService.getStandingDimension();

            JsonObject session = new JsonObject();
            session.addProperty("uuid", effectiveUuid.toString());
            session.addProperty("name", name);
            session.addProperty("provider", "yggdrasil");
            if (skinUrl != null) session.addProperty("skinUrl", skinUrl);
            else session.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
            session.addProperty("loggedIn", true);
            session.addProperty("spectator", false);
            session.addProperty("isOp", playerService.isOp());
            session.addProperty("opLevel", playerService.getOpLevel());

            JsonObject spawn = new JsonObject();
            spawn.addProperty("x", spawnPos.x);
            spawn.addProperty("y", spawnPos.y);
            spawn.addProperty("z", spawnPos.z);
            spawn.addProperty("dimension", dim);

            out.addProperty("ok", true);
            out.addProperty("provider", "yggdrasil");
            out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
            if (!accessToken.isEmpty()) out.addProperty("accessToken", accessToken);
            if (!clientToken.isEmpty()) out.addProperty("clientToken", clientToken);
            out.addProperty("yggdrasilUrl", baseUrl);
            out.add("session", session);
            out.add("spawn", spawn);
            out.add("player", playerService.getPlayerStateJson());
            return out;
        } catch (Exception ex) {
            out.addProperty("ok", false);
            out.addProperty("error", "连接皮肤站失败：" + ex.getMessage());
            return out;
        }
    }

    public JsonObject restore(JsonObject params) {
        String provider = params.has("provider") && !params.get("provider").isJsonNull()
            ? params.get("provider").getAsString().trim() : "yggdrasil";
        if ("microsoft".equalsIgnoreCase(provider)) {
            return restoreMicrosoft(params);
        }
        JsonObject out = new JsonObject();
        String baseUrl = detectedYggdrasilUrl;
        if (baseUrl == null && params.has("yggdrasilUrl") && !params.get("yggdrasilUrl").isJsonNull()) {
            baseUrl = normalizeUrl(params.get("yggdrasilUrl").getAsString());
        }
        if (baseUrl == null) {
            out.addProperty("ok", false);
            out.addProperty("error", "服务器未绑定 Yggdrasil 皮肤站认证器");
            return out;
        }
        String accessToken = params.has("accessToken") && !params.get("accessToken").isJsonNull()
            ? params.get("accessToken").getAsString().trim() : "";
        String clientToken = params.has("clientToken") && !params.get("clientToken").isJsonNull()
            ? params.get("clientToken").getAsString().trim() : "";
        String rawUuid = params.has("uuid") && !params.get("uuid").isJsonNull()
            ? params.get("uuid").getAsString().trim() : "";
        String name = params.has("name") && !params.get("name").isJsonNull()
            ? params.get("name").getAsString().trim() : "";

        if (accessToken.isEmpty() || rawUuid.isEmpty() || name.isEmpty()) {
            out.addProperty("ok", false);
            out.addProperty("expired", true);
            out.addProperty("error", "皮肤站登录凭证缺失，请重新登录");
            return out;
        }

        try {
            // 0. Fast path: 5-minute TTL cache keyed by SHA-256(accessToken) — never trusts UUID alone
            String tokenHash = sha256Hex(accessToken);
            CachedTokenAuth cachedAuth = tokenCache.get(tokenHash);
            UUID parsedReqUuid = parseUnsignedUuid(rawUuid);
            if (cachedAuth != null && (System.currentTimeMillis() - cachedAuth.verifiedAtMs()) < TOKEN_CACHE_TTL_MS
                && "yggdrasil".equals(cachedAuth.provider())
                && cachedAuth.uuid().equals(parsedReqUuid)) {
                Vec3 spawnPos = playerService.bindAccount(cachedAuth.uuid(), cachedAuth.name(), cachedAuth.skinUrl());
                playerService.setAuthProvider("yggdrasil");
                UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : cachedAuth.uuid();
                JsonObject session = new JsonObject();
                session.addProperty("uuid", effectiveUuid.toString());
                session.addProperty("name", cachedAuth.name());
                session.addProperty("provider", "yggdrasil");
                if (cachedAuth.skinUrl() != null) session.addProperty("skinUrl", cachedAuth.skinUrl());
                else session.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
                session.addProperty("loggedIn", true);
                session.addProperty("spectator", false);
                session.addProperty("isOp", playerService.isOp());
                session.addProperty("opLevel", playerService.getOpLevel());

                JsonObject spawn = new JsonObject();
                spawn.addProperty("x", spawnPos.x);
                spawn.addProperty("y", spawnPos.y);
                spawn.addProperty("z", spawnPos.z);
                spawn.addProperty("dimension", playerService.getStandingDimension());

                out.addProperty("ok", true);
                out.addProperty("restored", true);
                out.addProperty("cached", true);
                out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
                out.add("session", session);
                out.add("spawn", spawn);
                out.add("player", playerService.getPlayerStateJson());
                return out;
            }

            JsonObject tokenBody = new JsonObject();
            tokenBody.addProperty("accessToken", accessToken);
            if (!clientToken.isEmpty()) tokenBody.addProperty("clientToken", clientToken);

            // 1. Validate existing token
            HttpRequest validateReq = HttpRequest.newBuilder()
                .uri(URI.create(baseUrl + "/authserver/validate"))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(tokenBody.toString(), StandardCharsets.UTF_8))
                .build();
            HttpResponse<String> validateResp = httpClient.send(validateReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            boolean valid = validateResp.statusCode() == 204;

            boolean refreshed = false;
            String finalAccessToken = accessToken;
            String finalClientToken = clientToken;
            String finalUuidRaw = rawUuid;
            String finalName = name;

            // 2. If invalid, try refreshing the token
            if (!valid) {
                JsonObject refreshBody = new JsonObject();
                refreshBody.addProperty("accessToken", accessToken);
                if (!clientToken.isEmpty()) refreshBody.addProperty("clientToken", clientToken);
                refreshBody.addProperty("requestUser", false);
                HttpRequest refreshReq = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/authserver/refresh"))
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(refreshBody.toString(), StandardCharsets.UTF_8))
                    .build();
                HttpResponse<String> refreshResp = httpClient.send(refreshReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                if (refreshResp.statusCode() >= 200 && refreshResp.statusCode() < 300) {
                    JsonObject json = JsonParser.parseString(refreshResp.body()).getAsJsonObject();
                    if (json.has("accessToken") && json.has("selectedProfile")) {
                        finalAccessToken = json.get("accessToken").getAsString();
                        if (json.has("clientToken")) finalClientToken = json.get("clientToken").getAsString();
                        JsonObject profile = json.getAsJsonObject("selectedProfile");
                        finalUuidRaw = profile.get("id").getAsString();
                        finalName = profile.get("name").getAsString();
                        refreshed = true;
                        valid = true;
                    }
                }
            }

            if (!valid) {
                out.addProperty("ok", false);
                out.addProperty("expired", true);
                out.addProperty("error", "皮肤站登录凭证已过期，请重新登录");
                return out;
            }

            UUID uuid = parseUnsignedUuid(finalUuidRaw);
            String unsignedId = uuid.toString().replace("-", "");
            String skinUrl = fetchSkinUrl(baseUrl, uuid, unsignedId);
            tokenCache.put(sha256Hex(finalAccessToken), new CachedTokenAuth(uuid, finalName, skinUrl, "yggdrasil", System.currentTimeMillis()));

            Vec3 spawnPos = playerService.bindAccount(uuid, finalName, skinUrl);
            playerService.setAuthProvider("yggdrasil");
            UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : uuid;
            String dim = playerService.getStandingDimension();

            JsonObject session = new JsonObject();
            session.addProperty("uuid", effectiveUuid.toString());
            session.addProperty("name", finalName);
            session.addProperty("provider", "yggdrasil");
            if (skinUrl != null) session.addProperty("skinUrl", skinUrl);
            else session.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
            session.addProperty("loggedIn", true);
            session.addProperty("spectator", false);
            session.addProperty("isOp", playerService.isOp());
            session.addProperty("opLevel", playerService.getOpLevel());

            JsonObject spawn = new JsonObject();
            spawn.addProperty("x", spawnPos.x);
            spawn.addProperty("y", spawnPos.y);
            spawn.addProperty("z", spawnPos.z);
            spawn.addProperty("dimension", dim);

            out.addProperty("ok", true);
            out.addProperty("provider", "yggdrasil");
            out.addProperty("restored", true);
            out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
            if (refreshed) {
                out.addProperty("refreshed", true);
                out.addProperty("accessToken", finalAccessToken);
                if (!finalClientToken.isEmpty()) out.addProperty("clientToken", finalClientToken);
                out.addProperty("yggdrasilUrl", baseUrl);
            }
            out.add("session", session);
            out.add("spawn", spawn);
            out.add("player", playerService.getPlayerStateJson());
            return out;
        } catch (Exception ex) {
            out.addProperty("ok", false);
            out.addProperty("error", "恢复皮肤站会话失败：" + ex.getMessage());
            return out;
        }
    }

    public JsonObject logout() {
        playerService.clearBoundAccount();
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.add("info", getAuthInfoJson());
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    // ---- Microsoft / Xbox Live Device Code Flow ----

    private static String urlEnc(String s) {
        return URLEncoder.encode(s != null ? s : "", StandardCharsets.UTF_8);
    }

    private void pruneExpiredMsFlows() {
        long now = System.currentTimeMillis();
        pendingMsFlows.entrySet().removeIf(e -> e.getValue().expiresAtMs <= now);
    }

    /** Safe to call off the Minecraft server main thread. */
    public JsonObject msStart() {
        JsonObject out = new JsonObject();
        if (!config.allowMicrosoftAuth) {
            out.addProperty("ok", false);
            out.addProperty("error", "服务器未开启微软正版登录（请在 config/webmodpacks-bridge.json 中设置 allowMicrosoftAuth: true 并填入 microsoftClientId）");
            return out;
        }
        String clientId = config.resolveMicrosoftClientId();
        if (clientId.isEmpty()) {
            out.addProperty("ok", false);
            out.addProperty("error", "服务器尚未配置 microsoftClientId（Azure 公共客户端应用 ID）");
            return out;
        }
        pruneExpiredMsFlows();
        if (pendingMsFlows.size() >= 64) {
            out.addProperty("ok", false);
            out.addProperty("error", "当前等待微软登录的请求过多，请稍后再试");
            return out;
        }
        try {
            String form = "client_id=" + urlEnc(clientId) + "&scope=" + urlEnc(MS_SCOPE);
            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(MS_DEVICE_CODE_URL))
                .timeout(Duration.ofSeconds(15))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(form, StandardCharsets.UTF_8))
                .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            JsonObject json = JsonParser.parseString(resp.body()).getAsJsonObject();
            if (resp.statusCode() < 200 || resp.statusCode() >= 300 || !json.has("device_code") || !json.has("user_code")) {
                String desc = json.has("error_description") ? json.get("error_description").getAsString()
                    : (json.has("error") ? json.get("error").getAsString() : ("HTTP " + resp.statusCode()));
                out.addProperty("ok", false);
                out.addProperty("error", "请求微软设备验证码失败：" + desc);
                return out;
            }
            String deviceCode = json.get("device_code").getAsString();
            String userCode = json.get("user_code").getAsString();
            String verificationUri = json.has("verification_uri") && !json.get("verification_uri").isJsonNull()
                ? json.get("verification_uri").getAsString()
                : "https://www.microsoft.com/link";
            String verificationUriComplete = json.has("verification_uri_complete") && !json.get("verification_uri_complete").isJsonNull()
                ? json.get("verification_uri_complete").getAsString()
                : (verificationUri + "?otc=" + urlEnc(userCode));
            int expiresIn = json.has("expires_in") ? Math.max(60, json.get("expires_in").getAsInt()) : 900;
            int interval = json.has("interval") ? Math.max(2, json.get("interval").getAsInt()) : 5;

            String flowId = UUID.randomUUID().toString().replace("-", "");
            long expiresAtMs = System.currentTimeMillis() + expiresIn * 1000L;
            pendingMsFlows.put(flowId, new PendingMsDeviceFlow(flowId, deviceCode, userCode, verificationUri, verificationUriComplete, expiresAtMs, interval));

            out.addProperty("ok", true);
            out.addProperty("flowId", flowId);
            out.addProperty("userCode", userCode);
            out.addProperty("verificationUri", verificationUri);
            out.addProperty("verificationUriComplete", verificationUriComplete);
            out.addProperty("expiresIn", expiresIn);
            out.addProperty("interval", interval);
            return out;
        } catch (Exception ex) {
            out.addProperty("ok", false);
            out.addProperty("error", "连接微软登录服务失败：" + ex.getMessage());
            return out;
        }
    }

    /** Phase 1 (off-thread): polls Microsoft token endpoint and runs XBL -> XSTS -> MC profile exchange. */
    public MsAuthResult pollMicrosoftOffThread(JsonObject params) {
        if (!isMicrosoftAuthEnabled()) {
            return new MsAuthResult(false, "error", "服务器未开启微软正版登录", 0, null, null, null, null, null);
        }
        String flowId = params != null && params.has("flowId") && !params.get("flowId").isJsonNull()
            ? params.get("flowId").getAsString().trim() : "";
        if (flowId.isEmpty()) {
            return new MsAuthResult(false, "error", "缺少微软登录会话 ID", 0, null, null, null, null, null);
        }
        PendingMsDeviceFlow flow = pendingMsFlows.get(flowId);
        if (flow == null || System.currentTimeMillis() >= flow.expiresAtMs) {
            pendingMsFlows.remove(flowId);
            return new MsAuthResult(false, "expired", "微软设备验证码已过期，请重新获取", 0, null, null, null, null, null);
        }
        String clientId = config.resolveMicrosoftClientId();
        try {
            String form = "grant_type=" + urlEnc("urn:ietf:params:oauth:grant-type:device_code")
                + "&client_id=" + urlEnc(clientId)
                + "&device_code=" + urlEnc(flow.deviceCode);
            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(MS_TOKEN_URL))
                .timeout(Duration.ofSeconds(15))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(form, StandardCharsets.UTF_8))
                .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            JsonObject json = JsonParser.parseString(resp.body()).getAsJsonObject();

            if (resp.statusCode() < 200 || resp.statusCode() >= 300 || !json.has("access_token")) {
                String err = json.has("error") ? json.get("error").getAsString() : "";
                if ("authorization_pending".equals(err)) {
                    return new MsAuthResult(true, "pending", null, flow.intervalSec, null, null, null, null, null);
                }
                if ("slow_down".equals(err)) {
                    flow.intervalSec = Math.min(30, flow.intervalSec + 5);
                    return new MsAuthResult(true, "pending", null, flow.intervalSec, null, null, null, null, null);
                }
                pendingMsFlows.remove(flowId);
                if ("expired_token".equals(err)) {
                    return new MsAuthResult(false, "expired", "微软设备验证码已过期，请重新获取", 0, null, null, null, null, null);
                }
                if ("authorization_declined".equals(err)) {
                    return new MsAuthResult(false, "declined", "你已取消微软登录授权", 0, null, null, null, null, null);
                }
                String desc = json.has("error_description") ? json.get("error_description").getAsString() : err;
                return new MsAuthResult(false, "error", "微软登录失败：" + desc, 0, null, null, null, null, null);
            }

            pendingMsFlows.remove(flowId);
            String msAccessToken = json.get("access_token").getAsString();
            String msRefreshToken = json.has("refresh_token") && !json.get("refresh_token").isJsonNull()
                ? json.get("refresh_token").getAsString() : "";
            return exchangeMsAccessTokenForMinecraft(msAccessToken, msRefreshToken);
        } catch (Exception ex) {
            return new MsAuthResult(false, "error", "微软登录轮询失败：" + ex.getMessage(), 0, null, null, null, null, null);
        }
    }

    public JsonObject toMsPollJson(MsAuthResult r) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", r.ok());
        if (r.status() != null) out.addProperty("status", r.status());
        if (r.interval() > 0) out.addProperty("interval", r.interval());
        if (r.error() != null) out.addProperty("error", r.error());
        return out;
    }

    /** Phase 2 (on MC main thread): binds the verified Mojang UUID to the current Web session. */
    public JsonObject completeMicrosoftLogin(MsAuthResult auth) {
        if (auth == null || !auth.ok() || auth.uuid() == null || auth.name() == null) {
            return toMsPollJson(auth != null ? auth : new MsAuthResult(false, "error", "微软认证结果无效", 0, null, null, null, null, null));
        }
        if (auth.mcAccessToken() != null && !auth.mcAccessToken().isEmpty()) {
            tokenCache.put(
                sha256Hex(auth.mcAccessToken()),
                new CachedTokenAuth(auth.uuid(), auth.name(), auth.skinUrl(), "microsoft", System.currentTimeMillis())
            );
        }
        Vec3 spawnPos = playerService.bindAccount(auth.uuid(), auth.name(), auth.skinUrl());
        playerService.setAuthProvider("microsoft");
        UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : auth.uuid();
        String dim = playerService.getStandingDimension();

        JsonObject session = new JsonObject();
        session.addProperty("uuid", effectiveUuid.toString());
        session.addProperty("name", auth.name());
        session.addProperty("provider", "microsoft");
        if (auth.skinUrl() != null) session.addProperty("skinUrl", auth.skinUrl());
        else session.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
        session.addProperty("loggedIn", true);
        session.addProperty("spectator", false);
        session.addProperty("isOp", playerService.isOp());
        session.addProperty("opLevel", playerService.getOpLevel());

        JsonObject spawn = new JsonObject();
        spawn.addProperty("x", spawnPos.x);
        spawn.addProperty("y", spawnPos.y);
        spawn.addProperty("z", spawnPos.z);
        spawn.addProperty("dimension", dim);

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("status", "complete");
        out.addProperty("provider", "microsoft");
        out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
        if (auth.mcAccessToken() != null && !auth.mcAccessToken().isEmpty()) {
            out.addProperty("accessToken", auth.mcAccessToken());
        }
        if (auth.msRefreshToken() != null && !auth.msRefreshToken().isEmpty()) {
            out.addProperty("refreshToken", auth.msRefreshToken());
        }
        out.add("session", session);
        out.add("spawn", spawn);
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    private record McProfile(UUID uuid, String name, String skinUrl) {}

    private McProfile fetchMinecraftProfile(String mcAccessToken) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(MC_PROFILE_URL))
            .timeout(Duration.ofSeconds(15))
            .header("Authorization", "Bearer " + mcAccessToken)
            .header("Accept", "application/json")
            .GET()
            .build();
        HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        if (resp.statusCode() == 401 || resp.statusCode() == 403) {
            return null;
        }
        if (resp.statusCode() == 404) {
            throw new IllegalStateException("该微软账号未拥有 Minecraft Java 版或尚未创建游戏角色");
        }
        if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
            throw new IllegalStateException("查询 Minecraft 正版档案失败 (HTTP " + resp.statusCode() + ")");
        }
        JsonObject profile = JsonParser.parseString(resp.body()).getAsJsonObject();
        if (!profile.has("id") || !profile.has("name")) {
            throw new IllegalStateException("Minecraft 正版档案响应缺少 id/name");
        }
        UUID uuid = parseUnsignedUuid(profile.get("id").getAsString());
        String name = profile.get("name").getAsString();
        String skinUrl = null;
        if (profile.has("skins") && profile.get("skins").isJsonArray()) {
            for (JsonElement el : profile.getAsJsonArray("skins")) {
                if (!el.isJsonObject()) continue;
                JsonObject s = el.getAsJsonObject();
                if (!s.has("url") || s.get("url").isJsonNull()) continue;
                String u = s.get("url").getAsString();
                if (skinUrl == null) skinUrl = u;
                if (s.has("state") && "ACTIVE".equalsIgnoreCase(s.get("state").getAsString())) {
                    skinUrl = u;
                    break;
                }
            }
        }
        return new McProfile(uuid, name, skinUrl);
    }

    private MsAuthResult exchangeMsAccessTokenForMinecraft(String msAccessToken, String msRefreshToken) {
        try {
            // 1. Xbox Live authenticate
            JsonObject xblProps = new JsonObject();
            xblProps.addProperty("AuthMethod", "RPS");
            xblProps.addProperty("SiteName", "user.auth.xboxlive.com");
            xblProps.addProperty("RpsTicket", "d=" + msAccessToken);
            JsonObject xblBody = new JsonObject();
            xblBody.add("Properties", xblProps);
            xblBody.addProperty("RelyingParty", "http://auth.xboxlive.com");
            xblBody.addProperty("TokenType", "JWT");

            HttpRequest xblReq = HttpRequest.newBuilder()
                .uri(URI.create(XBL_AUTH_URL))
                .timeout(Duration.ofSeconds(15))
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(xblBody.toString(), StandardCharsets.UTF_8))
                .build();
            HttpResponse<String> xblResp = httpClient.send(xblReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (xblResp.statusCode() < 200 || xblResp.statusCode() >= 300) {
                return new MsAuthResult(false, "error", "Xbox Live 认证失败 (HTTP " + xblResp.statusCode() + ")", 0, null, null, null, null, null);
            }
            JsonObject xblJson = JsonParser.parseString(xblResp.body()).getAsJsonObject();
            String xblToken = xblJson.get("Token").getAsString();
            String uhs = xblJson.getAsJsonObject("DisplayClaims").getAsJsonArray("xui").get(0).getAsJsonObject().get("uhs").getAsString();

            // 2. XSTS authorize
            JsonArray userTokens = new JsonArray();
            userTokens.add(xblToken);
            JsonObject xstsProps = new JsonObject();
            xstsProps.addProperty("SandboxId", "RETAIL");
            xstsProps.add("UserTokens", userTokens);
            JsonObject xstsBody = new JsonObject();
            xstsBody.add("Properties", xstsProps);
            xstsBody.addProperty("RelyingParty", "rp://api.minecraftservices.com/");
            xstsBody.addProperty("TokenType", "JWT");

            HttpRequest xstsReq = HttpRequest.newBuilder()
                .uri(URI.create(XSTS_AUTH_URL))
                .timeout(Duration.ofSeconds(15))
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(xstsBody.toString(), StandardCharsets.UTF_8))
                .build();
            HttpResponse<String> xstsResp = httpClient.send(xstsReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            JsonObject xstsJson = JsonParser.parseString(xstsResp.body()).getAsJsonObject();
            if (xstsResp.statusCode() < 200 || xstsResp.statusCode() >= 300 || !xstsJson.has("Token")) {
                long xerr = xstsJson.has("XErr") ? xstsJson.get("XErr").getAsLong() : 0L;
                String msg = switch ((int) (xerr & 0xFFFFFFFFL)) {
                    case (int) 2148916233L -> "该微软账号尚未创建 Xbox 档案，请先登录 xbox.com 创建档案后再试";
                    case (int) 2148916235L -> "该账号所在地区暂不支持 Xbox Live 服务";
                    case (int) 2148916236L, (int) 2148916237L -> "该微软账号需要完成成人实名验证";
                    case (int) 2148916238L -> "该账号为未成年人账号，需先由家庭组管理员在微软家庭安全中授权";
                    default -> "XSTS 授权失败 (HTTP " + xstsResp.statusCode() + (xerr != 0 ? ", XErr " + xerr : "") + ")";
                };
                return new MsAuthResult(false, "error", msg, 0, null, null, null, null, null);
            }
            String xstsToken = xstsJson.get("Token").getAsString();

            // 3. Minecraft Services login_with_xbox
            JsonObject mcBody = new JsonObject();
            mcBody.addProperty("identityToken", "XBL3.0 x=" + uhs + ";" + xstsToken);
            HttpRequest mcReq = HttpRequest.newBuilder()
                .uri(URI.create(MC_XBOX_LOGIN_URL))
                .timeout(Duration.ofSeconds(15))
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(mcBody.toString(), StandardCharsets.UTF_8))
                .build();
            HttpResponse<String> mcResp = httpClient.send(mcReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (mcResp.statusCode() < 200 || mcResp.statusCode() >= 300) {
                return new MsAuthResult(false, "error", "Minecraft 服务登录失败 (HTTP " + mcResp.statusCode() + ")", 0, null, null, null, null, null);
            }
            JsonObject mcJson = JsonParser.parseString(mcResp.body()).getAsJsonObject();
            String mcAccessToken = mcJson.get("access_token").getAsString();

            // 4. Fetch Mojang profile & skin
            McProfile profile = fetchMinecraftProfile(mcAccessToken);
            if (profile == null) {
                return new MsAuthResult(false, "error", "Minecraft 正版令牌校验失败", 0, null, null, null, null, null);
            }
            return new MsAuthResult(true, "complete", null, 0, profile.uuid(), profile.name(), profile.skinUrl(), mcAccessToken, msRefreshToken);
        } catch (IllegalStateException ex) {
            return new MsAuthResult(false, "error", ex.getMessage(), 0, null, null, null, null, null);
        } catch (Exception ex) {
            return new MsAuthResult(false, "error", "微软正版换票失败：" + ex.getMessage(), 0, null, null, null, null, null);
        }
    }

    private JsonObject restoreMicrosoft(JsonObject params) {
        JsonObject out = new JsonObject();
        if (!isMicrosoftAuthEnabled()) {
            out.addProperty("ok", false);
            out.addProperty("error", "服务器未开启微软正版登录");
            return out;
        }
        String accessToken = params.has("accessToken") && !params.get("accessToken").isJsonNull()
            ? params.get("accessToken").getAsString().trim() : "";
        String refreshToken = params.has("refreshToken") && !params.get("refreshToken").isJsonNull()
            ? params.get("refreshToken").getAsString().trim() : "";
        String rawUuid = params.has("uuid") && !params.get("uuid").isJsonNull()
            ? params.get("uuid").getAsString().trim() : "";

        if ((accessToken.isEmpty() && refreshToken.isEmpty()) || rawUuid.isEmpty()) {
            out.addProperty("ok", false);
            out.addProperty("expired", true);
            out.addProperty("error", "微软登录凭证缺失，请重新登录");
            return out;
        }

        try {
            UUID parsedReqUuid = parseUnsignedUuid(rawUuid);
            if (!accessToken.isEmpty()) {
                CachedTokenAuth cached = tokenCache.get(sha256Hex(accessToken));
                if (cached != null && (System.currentTimeMillis() - cached.verifiedAtMs()) < TOKEN_CACHE_TTL_MS
                    && "microsoft".equals(cached.provider())
                    && cached.uuid().equals(parsedReqUuid)) {
                    Vec3 spawnPos = playerService.bindAccount(cached.uuid(), cached.name(), cached.skinUrl());
                    playerService.setAuthProvider("microsoft");
                    UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : cached.uuid();

                    JsonObject session = new JsonObject();
                    session.addProperty("uuid", effectiveUuid.toString());
                    session.addProperty("name", cached.name());
                    session.addProperty("provider", "microsoft");
                    if (cached.skinUrl() != null) session.addProperty("skinUrl", cached.skinUrl());
                    else session.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
                    session.addProperty("loggedIn", true);
                    session.addProperty("spectator", false);
                    session.addProperty("isOp", playerService.isOp());
                    session.addProperty("opLevel", playerService.getOpLevel());

                    JsonObject spawn = new JsonObject();
                    spawn.addProperty("x", spawnPos.x);
                    spawn.addProperty("y", spawnPos.y);
                    spawn.addProperty("z", spawnPos.z);
                    spawn.addProperty("dimension", playerService.getStandingDimension());

                    out.addProperty("ok", true);
                    out.addProperty("restored", true);
                    out.addProperty("cached", true);
                    out.addProperty("provider", "microsoft");
                    out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
                    out.add("session", session);
                    out.add("spawn", spawn);
                    out.add("player", playerService.getPlayerStateJson());
                    return out;
                }
            }

            McProfile profile = !accessToken.isEmpty() ? fetchMinecraftProfile(accessToken) : null;
            String finalAccessToken = accessToken;
            String finalRefreshToken = refreshToken;
            boolean refreshed = false;

            if (profile == null && !refreshToken.isEmpty()) {
                String clientId = config.resolveMicrosoftClientId();
                String form = "grant_type=refresh_token"
                    + "&client_id=" + urlEnc(clientId)
                    + "&refresh_token=" + urlEnc(refreshToken)
                    + "&scope=" + urlEnc(MS_SCOPE);
                HttpRequest refreshReq = HttpRequest.newBuilder()
                    .uri(URI.create(MS_TOKEN_URL))
                    .timeout(Duration.ofSeconds(15))
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(form, StandardCharsets.UTF_8))
                    .build();
                HttpResponse<String> refreshResp = httpClient.send(refreshReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                if (refreshResp.statusCode() >= 200 && refreshResp.statusCode() < 300) {
                    JsonObject rj = JsonParser.parseString(refreshResp.body()).getAsJsonObject();
                    if (rj.has("access_token")) {
                        String newMsAccess = rj.get("access_token").getAsString();
                        String newMsRefresh = rj.has("refresh_token") && !rj.get("refresh_token").isJsonNull()
                            ? rj.get("refresh_token").getAsString() : refreshToken;
                        MsAuthResult exchanged = exchangeMsAccessTokenForMinecraft(newMsAccess, newMsRefresh);
                        if (exchanged.ok() && exchanged.uuid() != null) {
                            profile = new McProfile(exchanged.uuid(), exchanged.name(), exchanged.skinUrl());
                            finalAccessToken = exchanged.mcAccessToken();
                            finalRefreshToken = exchanged.msRefreshToken();
                            refreshed = true;
                        }
                    }
                }
            }

            if (profile == null) {
                out.addProperty("ok", false);
                out.addProperty("expired", true);
                out.addProperty("error", "微软正版登录凭证已过期，请重新登录");
                return out;
            }

            tokenCache.put(
                sha256Hex(finalAccessToken),
                new CachedTokenAuth(profile.uuid(), profile.name(), profile.skinUrl(), "microsoft", System.currentTimeMillis())
            );
            Vec3 spawnPos = playerService.bindAccount(profile.uuid(), profile.name(), profile.skinUrl());
            playerService.setAuthProvider("microsoft");
            UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : profile.uuid();

            JsonObject session = new JsonObject();
            session.addProperty("uuid", effectiveUuid.toString());
            session.addProperty("name", profile.name());
            session.addProperty("provider", "microsoft");
            if (profile.skinUrl() != null) session.addProperty("skinUrl", profile.skinUrl());
            else session.add("skinUrl", com.google.gson.JsonNull.INSTANCE);
            session.addProperty("loggedIn", true);
            session.addProperty("spectator", false);
            session.addProperty("isOp", playerService.isOp());
            session.addProperty("opLevel", playerService.getOpLevel());

            JsonObject spawn = new JsonObject();
            spawn.addProperty("x", spawnPos.x);
            spawn.addProperty("y", spawnPos.y);
            spawn.addProperty("z", spawnPos.z);
            spawn.addProperty("dimension", playerService.getStandingDimension());

            out.addProperty("ok", true);
            out.addProperty("restored", true);
            out.addProperty("provider", "microsoft");
            out.addProperty("hasSavedLocation", playerService.hasSavedLocation());
            if (refreshed) {
                out.addProperty("refreshed", true);
                out.addProperty("accessToken", finalAccessToken);
                if (finalRefreshToken != null && !finalRefreshToken.isEmpty()) {
                    out.addProperty("refreshToken", finalRefreshToken);
                }
            }
            out.add("session", session);
            out.add("spawn", spawn);
            out.add("player", playerService.getPlayerStateJson());
            return out;
        } catch (Exception ex) {
            out.addProperty("ok", false);
            out.addProperty("error", "恢复微软正版会话失败：" + ex.getMessage());
            return out;
        }
    }
}
