package dev.webmodpacks.bridge.net;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.BridgeDispatcher;
import dev.webmodpacks.bridge.service.SessionManager;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Zero-dependency HTTP + RFC 6455 WebSocket server using Java 21 Virtual Threads.
 * Avoids shading external Netty HTTP artifacts into the NeoForge mod jar.
 */
public class BridgeNettyServer {
    private static final Gson GSON = new Gson();
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    private final BridgeConfig config;
    private final BridgeDispatcher dispatcher;
    private final WsClientRegistry registry;
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

    private volatile boolean running = false;
    private ServerSocket serverSocket;

    public BridgeNettyServer(BridgeConfig config, BridgeDispatcher dispatcher, WsClientRegistry registry) {
        this.config = config;
        this.dispatcher = dispatcher;
        this.registry = registry;
    }

    public void start() {
        try {
            InetAddress addr = InetAddress.getByName(config.bindHost);
            this.serverSocket = new ServerSocket(config.port, 64, addr);
            this.running = true;
            executor.submit(this::acceptLoop);
        } catch (IOException e) {
            WebModpacksBridgeMod.LOGGER.error("[WebModpacksBridge] Failed to bind server on {}:{}", config.bindHost, config.port, e);
            stop();
        }
    }

    public void stop() {
        running = false;
        registry.closeAll();
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) {}
            serverSocket = null;
        }
        executor.shutdownNow();
    }

    public boolean hasClients() {
        return registry.hasClients();
    }

    public void broadcastEvent(String eventName, JsonElement payload) {
        registry.broadcastEvent(eventName, payload);
    }

    private void acceptLoop() {
        while (running && serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket socket = serverSocket.accept();
                socket.setTcpNoDelay(true);
                socket.setSoTimeout(90_000);
                executor.submit(() -> handleConnection(socket));
            } catch (IOException e) {
                if (running) {
                    WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Accept loop error: {}", e.getMessage());
                }
            }
        }
    }

    private void handleConnection(Socket socket) {
        try {
            DataInputStream in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
            OutputStream out = socket.getOutputStream();

            String requestLine = readHttpLine(in);
            if (requestLine == null || requestLine.isBlank()) {
                socket.close();
                return;
            }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                socket.close();
                return;
            }
            String uri = parts[1];
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readHttpLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    headers.put(line.substring(0, colon).trim().toLowerCase(), line.substring(colon + 1).trim());
                }
            }

            int qIdx = uri.indexOf('?');
            String path = qIdx >= 0 ? uri.substring(0, qIdx) : uri;
            Map<String, String> query = parseQuery(qIdx >= 0 ? uri.substring(qIdx + 1) : "");

            if ("/health".equals(path)) {
                JsonObject res = new JsonObject();
                res.addProperty("ok", true);
                res.addProperty("modVersion", WebModpacksBridgeMod.MOD_VERSION);
                res.addProperty("packId", config.packId);
                res.addProperty("sharedPort", false);
                res.addProperty("authMode", "yggdrasil");
                sendHttpJson(out, 200, "OK", res);
                socket.close();
                return;
            }

            if (!isAuthorized(headers, query)) {
                JsonObject err = new JsonObject();
                err.addProperty("ok", false);
                err.addProperty("error", "Unauthorized bridge token");
                sendHttpJson(out, 401, "Unauthorized", err);
                socket.close();
                return;
            }

            if ("/status".equals(path)) {
                try {
                    JsonElement handshake = dispatcher.handle("server.handshake", new JsonObject(), null);
                    sendHttpJson(out, 200, "OK", handshake);
                } catch (Exception e) {
                    JsonObject err = new JsonObject();
                    err.addProperty("ok", false);
                    err.addProperty("error", e.getMessage());
                    sendHttpJson(out, 500, "Internal Server Error", err);
                }
                socket.close();
                return;
            }

            if ("/ws".equals(path) && "websocket".equalsIgnoreCase(headers.getOrDefault("upgrade", ""))) {
                if (registry.size() >= config.maxWsConnections) {
                    JsonObject err = new JsonObject();
                    err.addProperty("ok", false);
                    err.addProperty("error", "Too many WebSocket connections");
                    sendHttpJson(out, 503, "Service Unavailable", err);
                    socket.close();
                    return;
                }
                String wsKey = headers.get("sec-websocket-key");
                if (wsKey == null || wsKey.isBlank()) {
                    socket.close();
                    return;
                }
                String accept = computeWsAccept(wsKey);
                String handshakeResp =
                    "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                out.write(handshakeResp.getBytes(StandardCharsets.US_ASCII));
                out.flush();

                WsClient client = new WsClient(socket, out);
                registry.add(client);
                try {
                    runWsLoop(client, in);
                } finally {
                    registry.remove(client);
                    client.closeQuietly();
                }
                return;
            }

            JsonObject nf = new JsonObject();
            nf.addProperty("ok", false);
            nf.addProperty("error", "Not found: " + path);
            sendHttpJson(out, 404, "Not Found", nf);
            socket.close();
        } catch (Exception ignored) {
            try { socket.close(); } catch (IOException ignored2) {}
        }
    }

    private void runWsLoop(WsClient client, DataInputStream in) throws IOException {
        ByteArrayOutputStream fragmented = new ByteArrayOutputStream();
        int fragmentedOpcode = -1;

        while (running && !client.socket.isClosed()) {
            int b0;
            try {
                b0 = in.readUnsignedByte();
            } catch (EOFException eof) {
                break;
            }
            int b1 = in.readUnsignedByte();
            boolean fin = (b0 & 0x80) != 0;
            int opcode = b0 & 0x0F;
            boolean masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7F;
            if (len == 126) {
                len = in.readUnsignedShort();
            } else if (len == 127) {
                len = in.readLong();
            }
            if (len < 0 || len > 16 * 1024 * 1024) {
                break;
            }

            byte[] mask = new byte[4];
            if (masked) {
                in.readFully(mask);
            }
            byte[] payload = new byte[(int) len];
            in.readFully(payload);
            if (masked) {
                for (int i = 0; i < payload.length; i++) {
                    payload[i] = (byte) (payload[i] ^ mask[i & 3]);
                }
            }

            if (opcode == 0x8) {
                client.sendFrame(0x8, new byte[0]);
                break;
            } else if (opcode == 0x9) {
                client.sendFrame(0xA, payload);
                continue;
            } else if (opcode == 0xA) {
                continue;
            }

            if (opcode == 0x1 || opcode == 0x2) {
                if (fin) {
                    if (opcode == 0x1) {
                        String text = new String(payload, StandardCharsets.UTF_8);
                        executor.submit(() -> handleWsRpc(client, text));
                    }
                } else {
                    fragmented.reset();
                    fragmented.write(payload);
                    fragmentedOpcode = opcode;
                }
            } else if (opcode == 0x0 && fragmentedOpcode >= 0) {
                fragmented.write(payload);
                if (fin) {
                    if (fragmentedOpcode == 0x1) {
                        String text = fragmented.toString(StandardCharsets.UTF_8);
                        executor.submit(() -> handleWsRpc(client, text));
                    }
                    fragmented.reset();
                    fragmentedOpcode = -1;
                }
            }
        }
    }

    private void handleWsRpc(WsClient client, String text) {
        String id = "";
        try {
            JsonObject req = JsonParser.parseString(text).getAsJsonObject();
            id = req.has("id") ? req.get("id").getAsString() : "";
            String method = req.has("method") ? req.get("method").getAsString() : "";
            String sessionId = req.has("sessionId") && !req.get("sessionId").isJsonNull()
                ? req.get("sessionId").getAsString() : null;
            JsonObject params = req.has("params") && req.get("params").isJsonObject()
                ? req.getAsJsonObject("params")
                : new JsonObject();

            String resolvedSessionId = SessionManager.normalizeSessionId(sessionId);
            registry.recordSession(client, resolvedSessionId);
            JsonElement data = dispatcher.handle(method, params, resolvedSessionId);
            JsonObject res = new JsonObject();
            res.addProperty("kind", "res");
            res.addProperty("id", id);
            res.addProperty("ok", true);
            res.add("data", data);
            client.sendText(GSON.toJson(res));
        } catch (Exception e) {
            JsonObject err = new JsonObject();
            err.addProperty("code", (e instanceof SecurityException) ? "FORBIDDEN" : "BRIDGE_ERROR");
            err.addProperty("message", e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
            JsonObject res = new JsonObject();
            res.addProperty("kind", "res");
            res.addProperty("id", id);
            res.addProperty("ok", false);
            res.add("error", err);
            try {
                client.sendText(GSON.toJson(res));
            } catch (IOException ignored) {}
        }
    }

    private boolean isAuthorized(Map<String, String> headers, Map<String, String> query) {
        if (config.token == null || config.token.isBlank()) return true;
        String auth = headers.get("authorization");
        if (auth != null && auth.equals("Bearer " + config.token)) return true;
        return config.token.equals(query.get("token"));
    }

    private static String computeWsAccept(String key) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        byte[] digest = md.digest((key.trim() + WS_GUID).getBytes(StandardCharsets.US_ASCII));
        return Base64.getEncoder().encodeToString(digest);
    }

    private static Map<String, String> parseQuery(String qs) {
        Map<String, String> map = new HashMap<>();
        if (qs == null || qs.isEmpty()) return map;
        for (String pair : qs.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                map.put(k, v);
            }
        }
        return map;
    }

    private static String readHttpLine(DataInputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        int prev = -1;
        int cur;
        while ((cur = in.read()) != -1) {
            if (cur == '\n') {
                byte[] bytes = buf.toByteArray();
                int len = bytes.length;
                if (len > 0 && prev == '\r') len--;
                return new String(bytes, 0, len, StandardCharsets.US_ASCII);
            }
            buf.write(cur);
            prev = cur;
            if (buf.size() > 16384) throw new IOException("HTTP header line too long");
        }
        return buf.size() == 0 ? null : buf.toString(StandardCharsets.US_ASCII);
    }

    private static void sendHttpJson(OutputStream out, int code, String reason, JsonElement body) throws IOException {
        byte[] payload = GSON.toJson(body).getBytes(StandardCharsets.UTF_8);
        String header =
            "HTTP/1.1 " + code + " " + reason + "\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: " + payload.length + "\r\n" +
            "Connection: close\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.US_ASCII));
        out.write(payload);
        out.flush();
    }

    private static class WsClient implements BridgeClientChannel {
        final Socket socket;
        final OutputStream out;

        WsClient(Socket socket, OutputStream out) {
            this.socket = socket;
            this.out = out;
        }

        @Override
        public void sendText(String text) throws IOException {
            sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
        }

        synchronized void sendFrame(int opcode, byte[] payload) throws IOException {
            int len = payload.length;
            out.write(0x80 | (opcode & 0x0F));
            if (len < 126) {
                out.write(len);
            } else if (len <= 65535) {
                out.write(126);
                out.write((len >>> 8) & 0xFF);
                out.write(len & 0xFF);
            } else {
                out.write(127);
                long llen = len;
                for (int i = 7; i >= 0; i--) {
                    out.write((int) ((llen >>> (i * 8)) & 0xFF));
                }
            }
            out.write(payload);
            out.flush();
        }

        @Override
        public void closeQuietly() {
            try { socket.close(); } catch (IOException ignored) {}
        }

        @Override
        public boolean isOpen() {
            return !socket.isClosed() && socket.isConnected();
        }
    }
}
