package dev.webmodpacks.bridge.net;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import dev.webmodpacks.bridge.WebModpacksBridgeMod;

import java.io.IOException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/**
 * Shared thread-safe WebSocket client registry across both the shared MC port multiplexer
 * and the optional standalone HTTP/WS listener.
 */
public class WsClientRegistry {
    private static final Gson GSON = new Gson();
    private final Set<BridgeClientChannel> clients = ConcurrentHashMap.newKeySet();
    /** RPC session ids last used on each live connection, so a disconnect can release the right session(s). */
    private final ConcurrentHashMap<BridgeClientChannel, Set<String>> clientSessions = new ConcurrentHashMap<>();
    private volatile Consumer<Set<String>> onClientDisconnected;

    /** Called on a connection teardown with the session ids that connection had used (never during closeAll). */
    public void setOnClientDisconnected(Consumer<Set<String>> listener) {
        this.onClientDisconnected = listener;
    }

    public void add(BridgeClientChannel client) {
        clients.add(client);
        String bound = client.getBoundSessionId();
        if (bound != null && !bound.isBlank()) recordSession(client, bound);
    }

    /** Records that the given live connection is currently using (or last used) this RPC session id. */
    public void recordSession(BridgeClientChannel client, String sessionId) {
        if (client == null || sessionId == null || sessionId.isBlank()) return;
        if (!clients.contains(client)) return;
        clientSessions.computeIfAbsent(client, k -> ConcurrentHashMap.newKeySet()).add(sessionId);
    }

    /** True while at least one live connection is still associated with the given RPC session id. */
    public boolean hasSessionClients(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) return false;
        for (Set<String> ids : clientSessions.values()) {
            if (ids.contains(sessionId)) return true;
        }
        return false;
    }

    public void remove(BridgeClientChannel client) {
        boolean removed = clients.remove(client);
        Set<String> sessions = clientSessions.remove(client);
        if (!removed) return;
        Consumer<Set<String>> listener = this.onClientDisconnected;
        if (listener != null && sessions != null && !sessions.isEmpty()) {
            try {
                listener.accept(Set.copyOf(sessions));
            } catch (Throwable t) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] WS disconnect listener failed: {}", t.toString());
            }
        }
    }

    public int size() {
        return clients.size();
    }

    public boolean hasClients() {
        return !clients.isEmpty();
    }

    public void closeAll() {
        // Server shutdown: drop tracking first so teardown does not schedule per-session cleanup tasks.
        clientSessions.clear();
        java.util.List<BridgeClientChannel> snapshot = new java.util.ArrayList<>(clients);
        clients.clear();
        for (BridgeClientChannel client : snapshot) {
            client.closeQuietly();
        }
    }

    public void broadcastEvent(String eventName, JsonElement payload) {
        sendEventInternal(eventName, payload, null);
    }

    public void sendToSession(String sessionId, String eventName, JsonElement payload) {
        sendEventInternal(eventName, payload, sessionId);
    }

    private void sendEventInternal(String eventName, JsonElement payload, String targetSessionId) {
        if (clients.isEmpty()) return;
        JsonObject frame = new JsonObject();
        frame.addProperty("kind", "event");
        frame.addProperty("event", eventName);
        frame.addProperty("ts", System.currentTimeMillis());
        if (targetSessionId != null && !targetSessionId.isBlank()) {
            frame.addProperty("targetSessionId", targetSessionId);
        }
        frame.add("payload", payload);
        String json = GSON.toJson(frame);
        for (BridgeClientChannel client : clients) {
            if (!client.isOpen()) {
                remove(client);
                continue;
            }
            if (targetSessionId != null && !targetSessionId.isBlank()) {
                String bound = client.getBoundSessionId();
                if (bound != null && !bound.equals(targetSessionId)) {
                    continue;
                }
            }
            try {
                client.sendText(json);
            } catch (IOException e) {
                remove(client);
                client.closeQuietly();
            }
        }
    }
}
