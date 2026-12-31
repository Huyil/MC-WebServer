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

    private record CachedTokenAuth(UUID uuid, String name, String skinUrl, long verifiedAtMs) {}

    private final MinecraftServer server;
    private final PlayerContextService playerService;
    private final dev.webmodpacks.bridge.config.BridgeConfig config;
    private final HttpClient httpClient;
    private final String detectedYggdrasilUrl;
    private final ConcurrentHashMap<String, CachedTokenAuth> tokenCache = new ConcurrentHashMap<>();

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

    public JsonObject getAuthInfoJson() {
        JsonObject out = new JsonObject();
        if (detectedYggdrasilUrl != null) {
            out.addProperty("yggdrasilUrl", detectedYggdrasilUrl);
        } else {
            out.add("yggdrasilUrl", com.google.gson.JsonNull.INSTANCE);
        }
        out.addProperty("serverBound", detectedYggdrasilUrl != null);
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
                tokenCache.put(sha256Hex(accessToken), new CachedTokenAuth(uuid, name, skinUrl, System.currentTimeMillis()));
            }
            Vec3 spawnPos = playerService.bindAccount(uuid, name, skinUrl);
            UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : uuid;
            String dim = playerService.getStandingDimension();

            JsonObject session = new JsonObject();
            session.addProperty("uuid", effectiveUuid.toString());
            session.addProperty("name", name);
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
                && cachedAuth.uuid().equals(parsedReqUuid)) {
                Vec3 spawnPos = playerService.bindAccount(cachedAuth.uuid(), cachedAuth.name(), cachedAuth.skinUrl());
                UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : cachedAuth.uuid();
                JsonObject session = new JsonObject();
                session.addProperty("uuid", effectiveUuid.toString());
                session.addProperty("name", cachedAuth.name());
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
            tokenCache.put(sha256Hex(finalAccessToken), new CachedTokenAuth(uuid, finalName, skinUrl, System.currentTimeMillis()));

            Vec3 spawnPos = playerService.bindAccount(uuid, finalName, skinUrl);
            UUID effectiveUuid = playerService.getActiveUuid() != null ? playerService.getActiveUuid() : uuid;
            String dim = playerService.getStandingDimension();

            JsonObject session = new JsonObject();
            session.addProperty("uuid", effectiveUuid.toString());
            session.addProperty("name", finalName);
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
}
