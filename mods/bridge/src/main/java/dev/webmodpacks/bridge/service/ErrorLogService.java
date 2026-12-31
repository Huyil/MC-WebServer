package dev.webmodpacks.bridge.service;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.level.storage.LevelResource;

import java.io.BufferedReader;
import java.io.PrintWriter;
import java.io.StringWriter;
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
 * Bounded rotating JSONL + in-memory ring-buffer error logger stored under
 * `<world>/webmodpacks/errors.jsonl` (max 2 MB, rotated to errors.1.jsonl).
 */
public class ErrorLogService {
    private static final Gson GSON = new Gson();
    private static final int MAX_RING = 300;
    private static final long MAX_FILE_BYTES = 2L * 1024L * 1024L;
    private static final int MAX_STACK_CHARS = 1800;

    private final Path logFile;
    private final Path rotatedFile;
    private final Deque<JsonObject> ring = new ArrayDeque<>(MAX_RING);
    private final AtomicLong seq = new AtomicLong(1);
    private final AtomicLong totalCount = new AtomicLong(0);

    public ErrorLogService(MinecraftServer server) {
        Path dir = server.getWorldPath(LevelResource.ROOT).resolve("webmodpacks");
        this.logFile = dir.resolve("errors.jsonl");
        this.rotatedFile = dir.resolve("errors.1.jsonl");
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
            int start = Math.max(0, lines.size() - MAX_RING);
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
            WebModpacksBridgeMod.LOGGER.debug("[WebModpacksBridge] Failed to load error log: {}", t.getMessage());
        }
    }

    public long getTotalCount() {
        return totalCount.get();
    }

    public synchronized void record(
        String level,
        String source,
        String method,
        WebSessionContext ctx,
        String code,
        String message,
        Throwable throwable
    ) {
        JsonObject entry = new JsonObject();
        entry.addProperty("id", seq.getAndIncrement());
        entry.addProperty("ts", System.currentTimeMillis());
        entry.addProperty("level", "WARN".equalsIgnoreCase(level) ? "WARN" : "ERROR");
        entry.addProperty("source", source != null ? source : "rpc");
        if (method != null && !method.isBlank()) entry.addProperty("method", method);
        if (ctx != null) {
            entry.addProperty("sessionId", ctx.sessionId);
            entry.addProperty("actorName", ctx.loggedIn && ctx.activeName != null ? ctx.activeName : ctx.guestName);
        }
        if (code != null && !code.isBlank()) entry.addProperty("code", code);
        String msg = (message != null && !message.isBlank())
            ? message
            : (throwable != null && throwable.getMessage() != null ? throwable.getMessage() : (throwable != null ? throwable.getClass().getSimpleName() : "unknown error"));
        if (msg.length() > 600) msg = msg.substring(0, 600) + "…";
        entry.addProperty("message", msg);

        if (throwable != null) {
            StringWriter sw = new StringWriter();
            throwable.printStackTrace(new PrintWriter(sw));
            String stack = sw.toString();
            if (stack.length() > MAX_STACK_CHARS) {
                stack = stack.substring(0, MAX_STACK_CHARS) + "\n…(truncated)";
            }
            entry.addProperty("stack", stack);
        }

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
        } catch (Throwable ignored) {}
    }

    public synchronized JsonObject clear() {
        ring.clear();
        totalCount.set(0);
        try {
            Files.deleteIfExists(logFile);
            Files.deleteIfExists(rotatedFile);
        } catch (Throwable ignored) {}
        return queryJson(null);
    }

    public synchronized JsonObject queryJson(JsonObject params) {
        int limit = params != null && params.has("limit") ? Math.max(1, Math.min(300, params.get("limit").getAsInt())) : 100;
        String levelFilter = params != null && params.has("level") && !params.get("level").isJsonNull()
            ? params.get("level").getAsString().trim().toUpperCase() : "";
        String search = params != null && params.has("search") && !params.get("search").isJsonNull()
            ? params.get("search").getAsString().trim().toLowerCase() : "";

        List<JsonObject> all = new ArrayList<>(ring);
        JsonArray entries = new JsonArray();
        for (int i = all.size() - 1; i >= 0 && entries.size() < limit; i--) {
            JsonObject e = all.get(i);
            if (!levelFilter.isEmpty() && !"ALL".equals(levelFilter)) {
                String lvl = e.has("level") ? e.get("level").getAsString().toUpperCase() : "";
                if (!lvl.equals(levelFilter)) continue;
            }
            if (!search.isEmpty()) {
                String hay = e.toString().toLowerCase();
                if (!hay.contains(search)) continue;
            }
            entries.add(e);
        }

        long fileBytes = 0;
        try {
            if (Files.exists(logFile)) fileBytes = Files.size(logFile);
        } catch (Throwable ignored) {}

        JsonObject out = new JsonObject();
        out.addProperty("total", totalCount.get());
        out.addProperty("buffered", ring.size());
        out.addProperty("maxBytes", MAX_FILE_BYTES);
        out.addProperty("fileBytes", fileBytes);
        out.add("entries", entries);
        return out;
    }
}
