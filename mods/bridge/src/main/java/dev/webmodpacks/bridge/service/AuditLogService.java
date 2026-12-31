package dev.webmodpacks.bridge.service;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.level.storage.LevelResource;

import java.io.BufferedReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Append-only JSONL + bounded ring-buffer audit logger stored under `<world>/webmodpacks/audit.jsonl`.
 * Never logs passwords, accessTokens, or clientTokens.
 */
public class AuditLogService {
    private static final Gson GSON = new Gson();
    private static final int MAX_RING = 500;
    private static final long MAX_FILE_BYTES = 10L * 1024L * 1024L;

    private final Path logFile;
    private final Path rotatedFile;
    private final Deque<JsonObject> ring = new ArrayDeque<>(MAX_RING);
    private final AtomicLong seq = new AtomicLong(1);
    private final AtomicLong totalCount = new AtomicLong(0);

    public AuditLogService(MinecraftServer server) {
        Path dir = server.getWorldPath(LevelResource.ROOT).resolve("webmodpacks");
        this.logFile = dir.resolve("audit.jsonl");
        this.rotatedFile = dir.resolve("audit.1.jsonl");
        loadRecentFromDisk();
    }

    private synchronized void loadRecentFromDisk() {
        try {
            if (!Files.exists(logFile)) return;
            List<String> lines = new ArrayList<>();
            try (BufferedReader br = Files.newBufferedReader(logFile, StandardCharsets.UTF_8)) {
                String line;
                while ((line = br.readLine()) != null) {
                    if (!line.isBlank()) lines.add(line);
                }
            }
            int start = Math.max(0, lines.size() - 200);
            long maxId = 0;
            for (int i = start; i < lines.size(); i++) {
                try {
                    JsonObject obj = JsonParser.parseString(lines.get(i)).getAsJsonObject();
                    if (obj.has("id")) maxId = Math.max(maxId, obj.get("id").getAsLong());
                    ring.addLast(obj);
                } catch (Throwable ignored) {}
            }
            totalCount.set(lines.size());
            seq.set(maxId + 1);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to read audit log: {}", t.getMessage());
        }
    }

    public long getTotalCount() {
        return totalCount.get();
    }

    public synchronized void record(
        WebSessionContext ctx,
        String action,
        String target,
        String detail,
        boolean ok,
        String error
    ) {
        JsonObject entry = new JsonObject();
        entry.addProperty("id", seq.getAndIncrement());
        entry.addProperty("ts", System.currentTimeMillis());
        entry.addProperty("sessionId", ctx != null ? ctx.sessionId : "default");
        if (ctx != null && ctx.loggedIn && ctx.activeUuid != null) {
            entry.addProperty("actorUuid", ctx.activeUuid.toString());
            entry.addProperty("actorName", ctx.activeName != null ? ctx.activeName : ctx.guestName);
            entry.addProperty("opLevel", ctx.opLevel);
        } else {
            entry.addProperty("actorName", ctx != null ? ctx.guestName : "Guest");
            entry.addProperty("opLevel", 0);
        }
        entry.addProperty("action", action != null ? action : "");
        entry.addProperty("target", target != null ? target : "");
        if (detail != null && !detail.isBlank()) entry.addProperty("detail", detail);
        entry.addProperty("ok", ok);
        if (error != null && !error.isBlank()) entry.addProperty("error", error);

        ring.addLast(entry);
        while (ring.size() > MAX_RING) {
            ring.removeFirst();
        }
        totalCount.incrementAndGet();

        try {
            Files.createDirectories(logFile.getParent());
            if (Files.exists(logFile) && Files.size(logFile) > MAX_FILE_BYTES) {
                Files.move(logFile, rotatedFile, StandardCopyOption.REPLACE_EXISTING);
            }
            Files.writeString(
                logFile,
                GSON.toJson(entry) + "\n",
                StandardCharsets.UTF_8,
                StandardOpenOption.CREATE,
                StandardOpenOption.APPEND
            );
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] Audit write failed: {}", t.getMessage());
        }
    }

    public synchronized JsonObject queryJson(JsonObject params) {
        int limit = params != null && params.has("limit") ? Math.max(1, Math.min(300, params.get("limit").getAsInt())) : 100;
        String actorFilter = params != null && params.has("actor") && !params.get("actor").isJsonNull()
            ? params.get("actor").getAsString().trim().toLowerCase() : "";
        String actionFilter = params != null && params.has("action") && !params.get("action").isJsonNull()
            ? params.get("action").getAsString().trim().toLowerCase() : "";
        boolean onlyErrors = params != null && params.has("onlyErrors") && params.get("onlyErrors").getAsBoolean();

        List<JsonObject> all = new ArrayList<>(ring);
        JsonArray entries = new JsonArray();
        for (int i = all.size() - 1; i >= 0 && entries.size() < limit; i--) {
            JsonObject e = all.get(i);
            if (onlyErrors && (!e.has("ok") || e.get("ok").getAsBoolean())) continue;
            if (!actorFilter.isEmpty()) {
                String name = e.has("actorName") ? e.get("actorName").getAsString().toLowerCase() : "";
                String uuid = e.has("actorUuid") ? e.get("actorUuid").getAsString().toLowerCase() : "";
                if (!name.contains(actorFilter) && !uuid.contains(actorFilter)) continue;
            }
            if (!actionFilter.isEmpty()) {
                String act = e.has("action") ? e.get("action").getAsString().toLowerCase() : "";
                if (!act.contains(actionFilter)) continue;
            }
            entries.add(e);
        }

        JsonObject out = new JsonObject();
        out.addProperty("total", totalCount.get());
        out.addProperty("buffered", ring.size());
        out.add("entries", entries);
        return out;
    }

    /** Produces a safe summary string without ever logging passwords or tokens. */
    public static String summarizeTarget(String method, JsonObject params) {
        if (params == null) return "";
        if ("auth.login".equals(method)) {
            return params.has("username") ? params.get("username").getAsString() : "yggdrasil";
        }
        if ("auth.logout".equals(method)) {
            return "logout";
        }
        if (params.has("x") && params.has("y") && params.has("z")) {
            return "(" + params.get("x").getAsInt() + "," + params.get("y").getAsInt() + "," + params.get("z").getAsInt() + ")";
        }
        if (params.has("cx") && params.has("cz")) {
            return "chunk(" + params.get("cx").getAsInt() + "," + params.get("cz").getAsInt() + ")";
        }
        if (params.has("itemId")) {
            String item = params.get("itemId").getAsString();
            int cnt = params.has("count") ? params.get("count").getAsInt() : (params.has("amount") ? params.get("amount").getAsInt() : 1);
            return cnt + "x " + item;
        }
        if (params.has("message")) {
            String msg = params.get("message").getAsString();
            return msg.length() > 80 ? msg.substring(0, 80) + "…" : msg;
        }
        if (params.has("creative")) {
            return "creative=" + params.get("creative").getAsBoolean();
        }
        if (params.has("targetSessionId")) {
            return "session:" + params.get("targetSessionId").getAsString();
        }
        if (params.has("entityId")) {
            return "entity#" + params.get("entityId").getAsInt();
        }
        return "";
    }
}
