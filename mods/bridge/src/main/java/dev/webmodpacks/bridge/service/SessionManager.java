package dev.webmodpacks.bridge.service;

import dev.webmodpacks.bridge.config.BridgeConfig;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Thread-safe registry of concurrent Web sessions using a ThreadLocal binding
 * during main-thread RPC dispatch so services stay cleanly isolated per player.
 */
public class SessionManager {
    public static final String DEFAULT_SESSION_ID = "default";

    private final BridgeConfig config;
    private final ConcurrentHashMap<String, WebSessionContext> sessions = new ConcurrentHashMap<>();
    private final ThreadLocal<WebSessionContext> current = new ThreadLocal<>();

    public SessionManager(BridgeConfig config) {
        this.config = config;
    }

    public static String normalizeSessionId(String raw) {
        if (raw == null || raw.isBlank()) return DEFAULT_SESSION_ID;
        String s = raw.trim();
        StringBuilder clean = new StringBuilder(Math.min(64, s.length()));
        for (int i = 0; i < s.length() && clean.length() < 64; i++) {
            char c = s.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
                clean.append(c);
            }
        }
        return clean.length() > 0 ? clean.toString() : DEFAULT_SESSION_ID;
    }

    public WebSessionContext getOrCreate(String sessionId) {
        String id = normalizeSessionId(sessionId);
        WebSessionContext ctx = sessions.computeIfAbsent(id, k -> new WebSessionContext(k, config.dimension));
        ctx.touch();
        return ctx;
    }

    public WebSessionContext getExisting(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return null;
        return sessions.get(normalizeSessionId(sessionId));
    }

    public WebSessionContext current() {
        WebSessionContext ctx = current.get();
        if (ctx != null) return ctx;
        return getOrCreate(DEFAULT_SESSION_ID);
    }

    public String currentSessionId() {
        return current().sessionId;
    }

    public <T> T runWithSession(String sessionId, Callable<T> task) throws Exception {
        WebSessionContext prev = current.get();
        WebSessionContext next = getOrCreate(sessionId);
        current.set(next);
        try {
            return task.call();
        } finally {
            if (prev != null) {
                current.set(prev);
            } else {
                current.remove();
            }
        }
    }

    public void removeSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return;
        sessions.remove(normalizeSessionId(sessionId));
    }

    public List<String> pruneIdleSessions(long maxIdleMs) {
        long cutoff = System.currentTimeMillis() - maxIdleMs;
        List<String> removed = new ArrayList<>();
        for (Map.Entry<String, WebSessionContext> entry : sessions.entrySet()) {
            if (entry.getValue().lastActiveMs < cutoff) {
                if (sessions.remove(entry.getKey(), entry.getValue())) {
                    removed.add(entry.getKey());
                }
            }
        }
        return removed;
    }

    /** Idle session ids without removing them, so callers can save inventories and clean avatars first. */
    public List<String> findIdleSessions(long maxIdleMs) {
        long cutoff = System.currentTimeMillis() - maxIdleMs;
        List<String> idle = new ArrayList<>();
        for (Map.Entry<String, WebSessionContext> entry : sessions.entrySet()) {
            if (entry.getValue().lastActiveMs < cutoff) {
                idle.add(entry.getKey());
            }
        }
        return idle;
    }

    /** Snapshot of other logged-in sessions currently bound to the same account UUID. */
    public List<WebSessionContext> otherLoggedInSessionsFor(UUID accountUuid, String exceptSessionId) {
        List<WebSessionContext> out = new ArrayList<>();
        if (accountUuid == null) return out;
        String except = normalizeSessionId(exceptSessionId);
        for (WebSessionContext ctx : sessions.values()) {
            if (ctx == null || !ctx.loggedIn || ctx.activeUuid == null) continue;
            if (!accountUuid.equals(ctx.activeUuid)) continue;
            if (ctx.sessionId.equals(except)) continue;
            out.add(ctx);
        }
        return out;
    }

    public List<WebSessionContext> sessionsSnapshot() {
        return new ArrayList<>(sessions.values());
    }

    public Collection<WebSessionContext> allSessions() {
        return sessions.values();
    }

    public int activeSessionCount() {
        return sessions.size();
    }
}
