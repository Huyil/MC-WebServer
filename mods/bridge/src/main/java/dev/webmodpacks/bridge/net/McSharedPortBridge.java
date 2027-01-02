package dev.webmodpacks.bridge.net;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.BridgeDispatcher;
import dev.webmodpacks.bridge.service.SessionManager;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandler;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.ChannelPipeline;
import io.netty.handler.codec.ByteToMessageDecoder;
import io.netty.handler.ssl.SslContext;
import io.netty.handler.ssl.SslContextBuilder;
import io.netty.handler.timeout.IdleStateEvent;
import io.netty.handler.timeout.IdleStateHandler;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerConnectionListener;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.lang.reflect.Field;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPOutputStream;

/**
 * Zero-Mixin, zero-external-dependency HTTP/HTTPS + RFC 6455 WS/WSS multiplexer
 * attached directly onto Minecraft's own Netty ServerChannel pipeline (default port 25565).
 * Non-HTTP/non-TLS traffic (standard MC protocol) bypasses immediately with near-zero overhead.
 */
public class McSharedPortBridge {
    private static final Gson GSON = new Gson();
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final String MULTIPLEXER_NAME = "wmp_port_multiplexer";
    private static final String INSTALLER_NAME = "wmp_sniffer_installer";
    private static final String SNIFFER_NAME = "wmp_http_ws_sniffer";
    private static final int MAX_HTTP_HEADER_BYTES = 16 * 1024;
    private static final int MAX_HTTP_BODY_BYTES = 1024 * 1024;
    private static final int MAX_WS_FRAME_BYTES = 16 * 1024 * 1024;
    private static final int COALESCE_FLUSH_MS = 50;
    private static final int COALESCE_MAX_QUEUE = 16;
    private static final int GZIP_MIN_BYTES = 4096;
    private static final Set<String> REPLACEABLE_EVENTS = Set.of(
        "server.status",
        "world.entities",
        "world.mobs",
        "world.players"
    );

    private final BridgeConfig config;
    private final BridgeDispatcher dispatcher;
    private final WsClientRegistry registry;
    private final Path configDir;
    private final MinecraftServer server;
    private volatile SslContext sslContext;
    private volatile long lastCertMtime = -1L;
    private volatile long lastKeyMtime = -1L;
    private volatile String lastCertSha256 = "";
    private final ScheduledExecutorService tlsReloader = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "wmp-tls-reloader");
        t.setDaemon(true);
        return t;
    });
    private final ExecutorService rpcExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final List<Channel> attachedServerChannels = new ArrayList<>();
    private List<?> mcConnectionsList;

    public McSharedPortBridge(BridgeConfig config, BridgeDispatcher dispatcher, WsClientRegistry registry) {
        this(config, dispatcher, registry, null, null);
    }

    public McSharedPortBridge(BridgeConfig config, BridgeDispatcher dispatcher, WsClientRegistry registry, Path configDir) {
        this(config, dispatcher, registry, configDir, null);
    }

    public McSharedPortBridge(BridgeConfig config, BridgeDispatcher dispatcher, WsClientRegistry registry, Path configDir, MinecraftServer server) {
        this.config = config;
        this.dispatcher = dispatcher;
        this.registry = registry;
        this.configDir = configDir;
        this.server = server;
        this.sslContext = loadSslContextFromDisk();
        if (config.enableTls) {
            long intervalMin = Math.max(1L, config.tlsReloadIntervalMinutes);
            tlsReloader.scheduleWithFixedDelay(this::checkAndReloadTls, 2L, intervalMin * 60L, TimeUnit.SECONDS);
        }
    }

    private boolean isTlsAutoSyncEnabled() {
        return config.enableTls
            && config.tlsSyncUrl != null
            && config.tlsSyncUrl.trim().startsWith("https://");
    }

    private List<String> resolveTlsSubjectAltNames() {
        List<String> names = new ArrayList<>();
        if (config.tlsSubjectAltNames != null) {
            for (String name : config.tlsSubjectAltNames) {
                if (name != null && !name.isBlank()) names.add(name.trim());
            }
        }
        if (names.isEmpty()) {
            names.add("localhost");
            names.add("127.0.0.1");
            try {
                java.net.InetAddress local = java.net.InetAddress.getLocalHost();
                if (local.getHostName() != null && !local.getHostName().isBlank()) names.add(local.getHostName());
                if (local.getHostAddress() != null && !local.getHostAddress().isBlank()) names.add(local.getHostAddress());
            } catch (Throwable ignored) {}
        }
        return names;
    }

    private boolean ensureSelfSignedCertificate(Path certPath, Path keyPath) {
        if (!config.tlsAutoGenerateSelfSigned || isTlsAutoSyncEnabled()) return false;
        if (Files.exists(certPath) && Files.exists(keyPath)) return false;
        try {
            SelfSignedCertificate.generate(certPath, keyPath, resolveTlsSubjectAltNames());
            WebModpacksBridgeMod.LOGGER.warn(
                "[WebModpacksBridge] Generated built-in self-signed TLS certificate for {} at {} (SAN={}); browsers must trust it for direct wss:// unless replaced by a public CA certificate",
                server != null ? "MC port " + server.getPort() : "direct connect",
                certPath,
                resolveTlsSubjectAltNames()
            );
            return true;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to generate self-signed TLS certificate: {}", t.getMessage());
            return false;
        }
    }

    private Path getEffectiveCertPath() {
        String raw = (config.tlsCertPath != null && !config.tlsCertPath.isBlank()) ? config.tlsCertPath.trim() : "tls/fullchain.pem";
        return resolveConfigFile(raw);
    }

    private Path getEffectiveKeyPath() {
        String raw = (config.tlsKeyPath != null && !config.tlsKeyPath.isBlank()) ? config.tlsKeyPath.trim() : "tls/privkey.pem";
        return resolveConfigFile(raw);
    }

    private static String sha256Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(data);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String shortSha(String hex) {
        if (hex == null || hex.isEmpty()) return "none";
        return hex.length() >= 16 ? hex.substring(0, 16) : hex;
    }

    private SslContext loadSslContextFromDisk() {
        if (!config.enableTls) return null;
        Path certPath = getEffectiveCertPath();
        Path keyPath = getEffectiveKeyPath();
        if ((!Files.exists(certPath) || !Files.exists(keyPath)) && !ensureSelfSignedCertificate(certPath, keyPath)) {
            if (!isTlsAutoSyncEnabled()) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] TLS cert/key not found (cert={}, key={}); TLS disabled", certPath, keyPath);
            } else {
                WebModpacksBridgeMod.LOGGER.info("[WebModpacksBridge] TLS cert/key not found yet (cert={}, key={}); waiting for online sync", certPath, keyPath);
            }
            return null;
        }
        try {
            if (!Files.exists(certPath) || !Files.exists(keyPath)) return null;
            byte[] certBytes = Files.readAllBytes(certPath);
            byte[] keyBytes = Files.readAllBytes(keyPath);
            SslContext ctx = SslContextBuilder.forServer(
                new ByteArrayInputStream(certBytes),
                new ByteArrayInputStream(keyBytes)
            ).build();
            this.lastCertMtime = Files.getLastModifiedTime(certPath).toMillis();
            this.lastKeyMtime = Files.getLastModifiedTime(keyPath).toMillis();
            this.lastCertSha256 = sha256Hex(certBytes);
            WebModpacksBridgeMod.LOGGER.info(
                "[WebModpacksBridge] Shared-port TLS (HTTPS/WSS) enabled using cert={} (sha256={})",
                certPath,
                shortSha(this.lastCertSha256)
            );
            return ctx;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to initialize TLS context: {}", t.getMessage());
            return null;
        }
    }

    private void checkAndReloadTls() {
        if (!config.enableTls) return;
        try {
            if (isTlsAutoSyncEnabled()) {
                boolean remoteHandled = syncTlsFromRemote();
                if (remoteHandled) return;
            }
            reloadTlsFromDiskIfChanged();
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] TLS reload check error: {}", t.getMessage());
        }
    }

    private boolean syncTlsFromRemote() {
        String url = config.tlsSyncUrl.trim();
        try {
            HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
            HttpRequest.Builder rb = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .timeout(Duration.ofSeconds(15))
                .header("Accept", "application/json")
                .GET();
            if (config.tlsSyncToken != null && !config.tlsSyncToken.isBlank()) {
                rb.header("Authorization", "Bearer " + config.tlsSyncToken.trim());
            }
            if (this.lastCertSha256 != null && !this.lastCertSha256.isEmpty() && this.sslContext != null) {
                rb.header("If-None-Match", "\"" + this.lastCertSha256 + "\"");
            }
            HttpResponse<String> resp = client.send(rb.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            int status = resp.statusCode();
            if (status == 304) {
                return true;
            }
            if (status < 200 || status >= 300) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] TLS auto-sync HTTP {} from {}", status, url);
                return false;
            }
            JsonObject json = JsonParser.parseString(resp.body()).getAsJsonObject();
            String fullchain = json.has("fullchain") && !json.get("fullchain").isJsonNull()
                ? json.get("fullchain").getAsString()
                : "";
            String privkey = json.has("privkey") && !json.get("privkey").isJsonNull()
                ? json.get("privkey").getAsString()
                : "";
            if (!fullchain.contains("-----BEGIN CERTIFICATE-----") || !privkey.contains("-----BEGIN PRIVATE KEY-----")) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] TLS auto-sync payload missing valid PEM certificate or PKCS#8 private key");
                return false;
            }
            byte[] certBytes = fullchain.getBytes(StandardCharsets.UTF_8);
            byte[] keyBytes = privkey.getBytes(StandardCharsets.UTF_8);
            String remoteSha = sha256Hex(certBytes);
            if (remoteSha.equalsIgnoreCase(this.lastCertSha256) && this.sslContext != null) {
                return true;
            }
            // Validate & build new SslContext in memory FIRST before writing disk or swapping
            SslContext newCtx = SslContextBuilder.forServer(
                new ByteArrayInputStream(certBytes),
                new ByteArrayInputStream(keyBytes)
            ).build();

            Path certPath = getEffectiveCertPath();
            Path keyPath = getEffectiveKeyPath();
            writeAtomically(certPath, certBytes);
            writeAtomically(keyPath, keyBytes);

            this.lastCertMtime = Files.getLastModifiedTime(certPath).toMillis();
            this.lastKeyMtime = Files.getLastModifiedTime(keyPath).toMillis();
            this.lastCertSha256 = remoteSha;
            this.sslContext = newCtx;
            WebModpacksBridgeMod.LOGGER.info(
                "[WebModpacksBridge] Auto-downloaded and hot-reloaded TLS certificate (sha256={})",
                shortSha(remoteSha)
            );
            return true;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] TLS auto-sync failed: {}", t.getMessage());
            return false;
        }
    }

    private void reloadTlsFromDiskIfChanged() {
        try {
            Path certPath = getEffectiveCertPath();
            Path keyPath = getEffectiveKeyPath();
            if (!Files.exists(certPath) || !Files.exists(keyPath)) return;
            long cMtime = Files.getLastModifiedTime(certPath).toMillis();
            long kMtime = Files.getLastModifiedTime(keyPath).toMillis();
            if (this.sslContext != null && cMtime == this.lastCertMtime && kMtime == this.lastKeyMtime) return;
            byte[] certBytes = Files.readAllBytes(certPath);
            byte[] keyBytes = Files.readAllBytes(keyPath);
            SslContext newCtx = SslContextBuilder.forServer(
                new ByteArrayInputStream(certBytes),
                new ByteArrayInputStream(keyBytes)
            ).build();
            String sha = sha256Hex(certBytes);
            this.lastCertMtime = cMtime;
            this.lastKeyMtime = kMtime;
            this.lastCertSha256 = sha;
            this.sslContext = newCtx;
            WebModpacksBridgeMod.LOGGER.info(
                "[WebModpacksBridge] Hot-reloaded TLS certificate from disk (sha256={})",
                shortSha(sha)
            );
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] TLS disk hot-reload failed: {}", t.getMessage());
        }
    }

    private static void writeAtomically(Path target, byte[] bytes) throws IOException {
        Path parent = target.getParent();
        if (parent != null) Files.createDirectories(parent);
        Path tmp = target.resolveSibling(target.getFileName().toString() + ".tmp");
        Files.write(tmp, bytes);
        Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
    }

    private Path resolveConfigFile(String raw) {
        Path p = Path.of(raw);
        if (p.isAbsolute() || configDir == null) return p;
        return configDir.resolve(p);
    }

    @SuppressWarnings("unchecked")
    public boolean attach(MinecraftServer server) {
        try {
            ServerConnectionListener listener = server.getConnection();
            if (listener == null) return false;

            List<ChannelFuture> channelsList = null;
            List<?> otherList = null;
            for (Field f : ServerConnectionListener.class.getDeclaredFields()) {
                if (!List.class.isAssignableFrom(f.getType())) continue;
                f.setAccessible(true);
                Object val = f.get(listener);
                if (!(val instanceof List<?> list)) continue;
                if (!list.isEmpty() && list.get(0) instanceof ChannelFuture) {
                    channelsList = (List<ChannelFuture>) list;
                } else {
                    otherList = list;
                }
            }
            if (channelsList == null || channelsList.isEmpty()) {
                WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Could not locate MC ServerConnectionListener channels list");
                return false;
            }
            this.mcConnectionsList = otherList;

            int attached = 0;
            for (ChannelFuture cf : channelsList) {
                Channel serverCh = cf.channel();
                if (serverCh == null || !serverCh.isOpen()) continue;
                ChannelPipeline pipe = serverCh.pipeline();
                if (pipe.get(MULTIPLEXER_NAME) != null) {
                    pipe.remove(MULTIPLEXER_NAME);
                }
                pipe.addFirst(MULTIPLEXER_NAME, new AcceptorHook());
                attachedServerChannels.add(serverCh);
                attached++;
            }
            if (attached > 0) {
                WebModpacksBridgeMod.LOGGER.info(
                    "[WebModpacksBridge] Shared-port HTTP/WS multiplexer attached to MC port {} ({} channel(s), tls={}, directConnect=true)",
                    server.getPort(),
                    attached,
                    sslContext != null
                );
                return true;
            }
            return false;
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to attach shared-port multiplexer: {}", t.getMessage(), t);
            return false;
        }
    }

    public void detach() {
        for (Channel ch : attachedServerChannels) {
            try {
                if (ch.isOpen() && ch.pipeline().get(MULTIPLEXER_NAME) != null) {
                    ch.pipeline().remove(MULTIPLEXER_NAME);
                }
            } catch (Throwable ignored) {}
        }
        attachedServerChannels.clear();
        tlsReloader.shutdownNow();
        rpcExecutor.shutdownNow();
    }

    private final class AcceptorHook extends ChannelInboundHandlerAdapter {
        @Override
        public void channelRead(ChannelHandlerContext ctx, Object msg) {
            if (msg instanceof Channel child) {
                try {
                    child.pipeline().addLast(INSTALLER_NAME, new ChannelInboundHandlerAdapter() {
                        @Override
                        public void channelActive(ChannelHandlerContext childCtx) {
                            ChannelPipeline cp = childCtx.pipeline();
                            if (cp.get(INSTALLER_NAME) != null) {
                                cp.remove(this);
                            }
                            if (cp.get(SNIFFER_NAME) == null) {
                                cp.addFirst(SNIFFER_NAME, new SharedPortSnifferHandler());
                            }
                            childCtx.fireChannelActive();
                        }
                    });
                } catch (Throwable ignored) {}
            }
            ctx.fireChannelRead(msg);
        }
    }

    private void hijackPipeline(ChannelHandlerContext ctx, boolean useTls) {
        ChannelPipeline pipe = ctx.pipeline();
        ChannelHandler pktHandler = pipe.get("packet_handler");
        if (mcConnectionsList != null && pktHandler != null) {
            synchronized (mcConnectionsList) {
                mcConnectionsList.remove(pktHandler);
            }
        }
        String selfName = ctx.name();
        for (String name : new ArrayList<>(pipe.names())) {
            if (!name.equals(selfName)) {
                try {
                    pipe.remove(name);
                } catch (Throwable ignored) {}
            }
        }
        SslContext activeTls = this.sslContext;
        if (useTls && activeTls != null) {
            pipe.addLast("wmp_tls", activeTls.newHandler(ctx.alloc()));
        }
        pipe.addLast("wmp_idle", new IdleStateHandler(90, 0, 0));
        pipe.addLast("wmp_http_ws", new NettyHttpWsHandler());
    }

    private final class SharedPortSnifferHandler extends ByteToMessageDecoder {
        @Override
        protected void decode(ChannelHandlerContext ctx, ByteBuf in, List<Object> out) {
            int avail = in.readableBytes();
            if (avail < 1) return;

            int rIdx = in.readerIndex();
            int b0 = in.getByte(rIdx) & 0xFF;

            // Detect TLS ClientHello (ContentType=0x16, LegacyVersion major=0x03)
            if (b0 == 0x16) {
                if (avail < 2) return;
                int b1 = in.getByte(rIdx + 1) & 0xFF;
                if (b1 == 0x03 && McSharedPortBridge.this.sslContext != null) {
                    hijackPipeline(ctx, true);
                    ctx.pipeline().remove(this);
                    return;
                }
                ctx.pipeline().remove(this);
                return;
            }

            // Fast reject non-HTTP first byte (MC packets start with VarInt length)
            if (b0 != 'G' && b0 != 'P' && b0 != 'H' && b0 != 'O') {
                ctx.pipeline().remove(this);
                return;
            }
            // Fast reject MC Handshake (length 0x47..0x50 followed by packetId 0x00)
            if (avail >= 2 && (in.getByte(rIdx + 1) & 0xFF) == 0x00) {
                ctx.pipeline().remove(this);
                return;
            }
            if (avail < 4) return;

            String prefix = new String(new byte[]{
                in.getByte(rIdx),
                in.getByte(rIdx + 1),
                in.getByte(rIdx + 2),
                in.getByte(rIdx + 3)
            }, StandardCharsets.US_ASCII);

            boolean isHttp = prefix.equals("GET ") || prefix.equals("POST") || prefix.equals("HEAD") || prefix.equals("OPTI");
            if (!isHttp) {
                ctx.pipeline().remove(this);
                return;
            }

            hijackPipeline(ctx, false);
            ctx.pipeline().remove(this);
        }
    }

    private final class NettyHttpWsHandler extends ChannelInboundHandlerAdapter implements BridgeClientChannel {
        private final ByteArrayOutputStream httpBuf = new ByteArrayOutputStream(512);
        private ByteBuf wsBuf;
        private boolean wsMode = false;
        private boolean readingBody = false;
        private String pendingMethod = "";
        private String pendingPath = "";
        private Map<String, String> pendingHeaders = Map.of();
        private Map<String, String> pendingQuery = Map.of();
        private int pendingContentLen = 0;
        private final ByteArrayOutputStream bodyBuf = new ByteArrayOutputStream();
        private String boundSessionId = null;
        private boolean compressGzip = false;
        private final List<JsonObject> outboundQueue = new ArrayList<>();
        private boolean flushScheduled = false;
        private Channel channel;
        private final ByteArrayOutputStream fragBuf = new ByteArrayOutputStream();
        private int fragOpcode = -1;

        // Sliding-window rate limit
        private long rateWindowSec = 0L;
        private int rateCount = 0;

        @Override
        public String getBoundSessionId() {
            return boundSessionId;
        }

        @Override
        public void handlerAdded(ChannelHandlerContext ctx) {
            this.channel = ctx.channel();
        }

        @Override
        public void channelRead(ChannelHandlerContext ctx, Object msg) {
            if (!(msg instanceof ByteBuf buf)) {
                ctx.fireChannelRead(msg);
                return;
            }
            try {
                if (!wsMode) {
                    handleHttpBytes(ctx, buf);
                } else {
                    appendAndDecodeWs(ctx, buf);
                }
            } catch (Exception e) {
                closeQuietly();
            } finally {
                buf.release();
            }
        }

        @Override
        public void userEventTriggered(ChannelHandlerContext ctx, Object evt) {
            if (evt instanceof IdleStateEvent) {
                closeQuietly();
                return;
            }
            ctx.fireUserEventTriggered(evt);
        }

        @Override
        public void channelInactive(ChannelHandlerContext ctx) {
            if (wsMode) {
                registry.remove(this);
            }
            releaseWsBuf();
            ctx.fireChannelInactive();
        }

        @Override
        public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
            closeQuietly();
        }

        private void releaseWsBuf() {
            if (wsBuf != null) {
                wsBuf.release();
                wsBuf = null;
            }
        }

        private void handleHttpBytes(ChannelHandlerContext ctx, ByteBuf buf) throws Exception {
            int readable = buf.readableBytes();
            byte[] chunk = new byte[readable];
            buf.readBytes(chunk);

            if (readingBody) {
                if (bodyBuf.size() + chunk.length > MAX_HTTP_BODY_BYTES) {
                    sendHttpJson(ctx, 413, "Payload Too Large", errorJson("Body too large"), resolveCorsOrigin(pendingHeaders));
                    return;
                }
                bodyBuf.write(chunk);
                if (bodyBuf.size() >= pendingContentLen) {
                    byte[] fullBody = bodyBuf.toByteArray();
                    readingBody = false;
                    bodyBuf.reset();
                    handleHttpBodyComplete(ctx, fullBody);
                }
                return;
            }

            if (httpBuf.size() + chunk.length > MAX_HTTP_HEADER_BYTES) {
                sendHttpJson(ctx, 431, "Request Header Fields Too Large", errorJson("Header too large"), "*");
                return;
            }
            httpBuf.write(chunk);

            byte[] all = httpBuf.toByteArray();
            int headerEnd = findHeaderEnd(all);
            if (headerEnd < 0) return;

            String headerStr = new String(all, 0, headerEnd, StandardCharsets.US_ASCII);
            String[] lines = headerStr.split("\r\n");
            if (lines.length == 0) {
                sendHttpJson(ctx, 400, "Bad Request", errorJson("Empty request"), "*");
                return;
            }
            String[] parts = lines[0].split(" ");
            if (parts.length < 2) {
                sendHttpJson(ctx, 400, "Bad Request", errorJson("Malformed request line"), "*");
                return;
            }
            String httpMethod = parts[0].toUpperCase();
            String uri = parts[1];
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(lines[i].substring(0, colon).trim().toLowerCase(), lines[i].substring(colon + 1).trim());
                }
            }

            String corsOrigin = resolveCorsOrigin(headers);
            if (headers.containsKey("origin") && corsOrigin == null) {
                sendHttpJson(ctx, 403, "Forbidden", errorJson("Origin not allowed by bridge allowedOrigins"), null);
                return;
            }

            if ("OPTIONS".equals(httpMethod)) {
                sendCorsPreflight(ctx, corsOrigin);
                return;
            }

            int qIdx = uri.indexOf('?');
            String path = qIdx >= 0 ? uri.substring(0, qIdx) : uri;
            Map<String, String> query = parseQuery(qIdx >= 0 ? uri.substring(qIdx + 1) : "");

            if ("/health".equals(path)) {
                JsonObject res = new JsonObject();
                res.addProperty("ok", true);
                res.addProperty("modVersion", WebModpacksBridgeMod.MOD_VERSION);
                res.addProperty("packId", config.packId);
                res.addProperty("sharedPort", true);
                res.addProperty("directConnect", true);
                res.addProperty("tlsEnabled", McSharedPortBridge.this.sslContext != null);
                res.addProperty("tlsAutoSync", isTlsAutoSyncEnabled());
                res.addProperty("tlsCertSha256", lastCertSha256.length() >= 16 ? lastCertSha256.substring(0, 16) : lastCertSha256);
                res.addProperty("cors", true);
                res.addProperty("authMode", "yggdrasil");
                sendHttpJson(ctx, 200, "OK", res, corsOrigin);
                return;
            }

            if (!isAuthorized(headers, query)) {
                sendHttpJson(ctx, 401, "Unauthorized", errorJson("Unauthorized bridge token"), corsOrigin);
                return;
            }

            if ("/status".equals(path)) {
                rpcExecutor.submit(() -> {
                    try {
                        JsonElement handshake = dispatcher.handle("server.handshake", new JsonObject(), null);
                        sendHttpJson(ctx, 200, "OK", handshake, corsOrigin);
                    } catch (Exception e) {
                        sendHttpJson(ctx, 500, "Internal Server Error", errorJson(e.getMessage()), corsOrigin);
                    }
                });
                return;
            }

            if ("/catalog".equals(path) && "GET".equals(httpMethod)) {
                boolean acceptsGzip = headers.getOrDefault("accept-encoding", "").toLowerCase().contains("gzip");
                rpcExecutor.submit(() -> {
                    try {
                        JsonElement catalog = dispatcher.handle("recipes.catalog", new JsonObject(), null);
                        byte[] raw = GSON.toJson(catalog).getBytes(StandardCharsets.UTF_8);
                        if (acceptsGzip) {
                            byte[] gz = gzipBytes(raw);
                            sendHttpBytes(ctx, 200, "OK", "application/json; charset=utf-8", gz, "gzip", "public, max-age=300", corsOrigin);
                        } else {
                            sendHttpBytes(ctx, 200, "OK", "application/json; charset=utf-8", raw, null, "public, max-age=300", corsOrigin);
                        }
                    } catch (Exception e) {
                        sendHttpJson(ctx, 500, "Internal Server Error", errorJson(e.getMessage()), corsOrigin);
                    }
                });
                return;
            }

            if ("/rpc".equals(path) && "POST".equals(httpMethod)) {
                int contentLen = 0;
                try {
                    contentLen = Integer.parseInt(headers.getOrDefault("content-length", "0").trim());
                } catch (NumberFormatException ignored) {}
                if (contentLen < 0 || contentLen > MAX_HTTP_BODY_BYTES) {
                    sendHttpJson(ctx, 413, "Payload Too Large", errorJson("Body too large"), corsOrigin);
                    return;
                }
                int remStart = headerEnd + 4;
                int haveBytes = Math.max(0, all.length - remStart);
                this.pendingMethod = httpMethod;
                this.pendingPath = path;
                this.pendingHeaders = headers;
                this.pendingQuery = query;
                this.pendingContentLen = contentLen;
                this.bodyBuf.reset();
                if (haveBytes > 0) {
                    this.bodyBuf.write(all, remStart, haveBytes);
                }
                httpBuf.reset();
                if (this.bodyBuf.size() >= contentLen) {
                    byte[] fullBody = this.bodyBuf.toByteArray();
                    this.bodyBuf.reset();
                    handleHttpBodyComplete(ctx, fullBody);
                } else {
                    this.readingBody = true;
                }
                return;
            }

            if ("/ws".equals(path) && "websocket".equalsIgnoreCase(headers.getOrDefault("upgrade", ""))) {
                if (registry.size() >= config.maxWsConnections) {
                    sendHttpJson(ctx, 503, "Service Unavailable", errorJson("Too many WebSocket connections"), corsOrigin);
                    return;
                }
                String wsKey = headers.get("sec-websocket-key");
                if (wsKey == null || wsKey.isBlank()) {
                    sendHttpJson(ctx, 400, "Bad Request", errorJson("Missing Sec-WebSocket-Key"), corsOrigin);
                    return;
                }
                this.boundSessionId = sanitizeGuestId(query.get("guestId"));
                this.compressGzip = "gzip".equalsIgnoreCase(query.get("compress"));
                String accept = computeWsAccept(wsKey);
                String resp =
                    "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                ctx.writeAndFlush(Unpooled.copiedBuffer(resp, StandardCharsets.US_ASCII));

                this.wsMode = true;
                this.wsBuf = ctx.alloc().buffer(4096);
                registry.add(this);

                int remainingStart = headerEnd + 4;
                if (remainingStart < all.length) {
                    wsBuf.writeBytes(all, remainingStart, all.length - remainingStart);
                    decodeWsFrames(ctx);
                }
                httpBuf.reset();
                return;
            }

            sendHttpJson(ctx, 404, "Not Found", errorJson("Not found: " + path), corsOrigin);
        }

        private void handleHttpBodyComplete(ChannelHandlerContext ctx, byte[] fullBody) {
            String corsOrigin = resolveCorsOrigin(pendingHeaders);
            if (!"/rpc".equals(pendingPath)) {
                sendHttpJson(ctx, 404, "Not Found", errorJson("Not found: " + pendingPath), corsOrigin);
                return;
            }
            if (!checkRateLimit()) {
                sendHttpJson(ctx, 429, "Too Many Requests", errorJson("请求过于频繁，请稍后再试"), corsOrigin);
                return;
            }
            String bodyText = new String(fullBody, 0, Math.min(fullBody.length, pendingContentLen > 0 ? pendingContentLen : fullBody.length), StandardCharsets.UTF_8);
            rpcExecutor.submit(() -> {
                try {
                    JsonObject req = JsonParser.parseString(bodyText).getAsJsonObject();
                    String method = req.has("method") ? req.get("method").getAsString() : "";
                    JsonObject params = req.has("params") && req.get("params").isJsonObject()
                        ? req.getAsJsonObject("params")
                        : new JsonObject();
                    String sessionId = req.has("sessionId") && !req.get("sessionId").isJsonNull()
                        ? req.get("sessionId").getAsString()
                        : pendingHeaders.getOrDefault("x-wmp-guest-id", pendingQuery.get("guestId"));
                    JsonElement data = dispatcher.handle(method, params, sanitizeGuestId(sessionId));
                    JsonObject res = new JsonObject();
                    res.addProperty("ok", true);
                    res.add("data", data);
                    sendHttpJson(ctx, 200, "OK", res, corsOrigin);
                } catch (Exception e) {
                    int code = (e instanceof SecurityException) ? 403 : 500;
                    String reason = (e instanceof SecurityException) ? "Forbidden" : "Internal Server Error";
                    sendHttpJson(ctx, code, reason, errorJson(e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()), corsOrigin);
                }
            });
        }

        private void appendAndDecodeWs(ChannelHandlerContext ctx, ByteBuf incoming) {
            if (wsBuf == null) {
                wsBuf = ctx.alloc().buffer(incoming.readableBytes());
            }
            wsBuf.writeBytes(incoming);
            decodeWsFrames(ctx);
            if (wsBuf != null && !wsBuf.isReadable()) {
                wsBuf.clear();
            } else if (wsBuf != null && wsBuf.readerIndex() > 65536) {
                wsBuf.discardReadBytes();
            }
        }

        private void decodeWsFrames(ChannelHandlerContext ctx) {
            while (wsBuf != null && wsBuf.readableBytes() >= 2) {
                int startIdx = wsBuf.readerIndex();
                int b0 = wsBuf.getUnsignedByte(startIdx);
                int b1 = wsBuf.getUnsignedByte(startIdx + 1);
                boolean fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long payloadLen = b1 & 0x7F;
                int headerLen = 2;

                if (payloadLen == 126) {
                    if (wsBuf.readableBytes() < 4) return;
                    payloadLen = wsBuf.getUnsignedShort(startIdx + 2);
                    headerLen = 4;
                } else if (payloadLen == 127) {
                    if (wsBuf.readableBytes() < 10) return;
                    payloadLen = wsBuf.getLong(startIdx + 2);
                    headerLen = 10;
                }
                if (payloadLen < 0 || payloadLen > MAX_WS_FRAME_BYTES) {
                    closeQuietly();
                    return;
                }
                int maskOffset = headerLen;
                if (masked) headerLen += 4;
                long totalFrame = headerLen + payloadLen;
                if (wsBuf.readableBytes() < totalFrame) return;

                byte[] mask = new byte[4];
                if (masked) {
                    wsBuf.getBytes(startIdx + maskOffset, mask);
                }
                byte[] payload = new byte[(int) payloadLen];
                wsBuf.getBytes(startIdx + headerLen, payload);
                wsBuf.readerIndex(startIdx + (int) totalFrame);

                if (masked) {
                    for (int i = 0; i < payload.length; i++) {
                        payload[i] = (byte) (payload[i] ^ mask[i & 3]);
                    }
                }

                if (opcode == 0x8) {
                    sendWsFrame(0x8, new byte[0]);
                    closeQuietly();
                    return;
                } else if (opcode == 0x9) {
                    sendWsFrame(0xA, payload);
                    continue;
                } else if (opcode == 0xA) {
                    continue;
                }

                if (opcode == 0x1 || opcode == 0x2) {
                    if (fin) {
                        if (opcode == 0x1) {
                            dispatchRpcText(new String(payload, StandardCharsets.UTF_8));
                        }
                    } else {
                        fragBuf.reset();
                        fragBuf.write(payload, 0, payload.length);
                        fragOpcode = opcode;
                    }
                } else if (opcode == 0x0 && fragOpcode >= 0) {
                    fragBuf.write(payload, 0, payload.length);
                    if (fragBuf.size() > MAX_WS_FRAME_BYTES) {
                        closeQuietly();
                        return;
                    }
                    if (fin) {
                        if (fragOpcode == 0x1) {
                            dispatchRpcText(fragBuf.toString(StandardCharsets.UTF_8));
                        }
                        fragBuf.reset();
                        fragOpcode = -1;
                    }
                }
            }
        }

        private boolean checkRateLimit() {
            long nowSec = System.currentTimeMillis() / 1000L;
            if (nowSec != rateWindowSec) {
                rateWindowSec = nowSec;
                rateCount = 0;
            }
            rateCount++;
            return rateCount <= config.maxRpcPerSecond;
        }

        private void dispatchRpcText(String text) {
            JsonElement parsed;
            try {
                parsed = JsonParser.parseString(text);
            } catch (Throwable ignored) {
                return;
            }
            if (parsed.isJsonObject()) {
                JsonObject root = parsed.getAsJsonObject();
                if (root.has("kind") && "batch".equals(root.get("kind").getAsString())
                    && root.has("frames") && root.get("frames").isJsonArray()) {
                    JsonArray frames = root.getAsJsonArray("frames");
                    int count = Math.min(frames.size(), 16);
                    for (int i = 0; i < count; i++) {
                        JsonElement el = frames.get(i);
                        if (el != null && el.isJsonObject()) {
                            dispatchSingleRpc(el.getAsJsonObject());
                        }
                    }
                    return;
                }
                dispatchSingleRpc(root);
            }
        }

        private void dispatchSingleRpc(JsonObject req) {
            String reqId = req.has("id") ? req.get("id").getAsString() : "";
            if (!checkRateLimit()) {
                sendError(reqId, "RATE_LIMITED", "请求过于频繁，请稍后再试");
                return;
            }
            rpcExecutor.submit(() -> {
                try {
                    String method = req.has("method") ? req.get("method").getAsString() : "";
                    String sessionId = req.has("sessionId") && !req.get("sessionId").isJsonNull()
                        ? req.get("sessionId").getAsString() : this.boundSessionId;
                    JsonObject params = req.has("params") && req.get("params").isJsonObject()
                        ? req.getAsJsonObject("params")
                        : new JsonObject();

                    String resolvedSessionId = sanitizeGuestId(sessionId);
                    registry.recordSession(this, SessionManager.normalizeSessionId(resolvedSessionId));
                    JsonElement data = dispatcher.handle(method, params, resolvedSessionId);
                    JsonObject res = new JsonObject();
                    res.addProperty("kind", "res");
                    res.addProperty("id", reqId);
                    res.addProperty("ok", true);
                    res.add("data", data);
                    if (this.boundSessionId != null) {
                        enqueueFrame(res);
                    } else {
                        sendWsPayload(GSON.toJson(res).getBytes(StandardCharsets.UTF_8));
                    }
                } catch (Exception e) {
                    String code = (e instanceof SecurityException) ? "FORBIDDEN" : "BRIDGE_ERROR";
                    sendError(reqId, code, e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                }
            });
        }

        private void enqueueFrame(JsonObject frame) {
            if (channel == null || !channel.isActive()) return;
            boolean flushNow = false;
            boolean scheduleNow = false;
            synchronized (outboundQueue) {
                if (frame.has("kind") && "event".equals(frame.get("kind").getAsString()) && frame.has("event")) {
                    String evName = frame.get("event").getAsString();
                    if (REPLACEABLE_EVENTS.contains(evName)) {
                        for (int i = outboundQueue.size() - 1; i >= 0; i--) {
                            JsonObject existing = outboundQueue.get(i);
                            if (existing.has("event") && evName.equals(existing.get("event").getAsString())) {
                                outboundQueue.set(i, frame);
                                return;
                            }
                        }
                    }
                }
                outboundQueue.add(frame);
                if (outboundQueue.size() >= COALESCE_MAX_QUEUE) {
                    flushNow = true;
                } else if (!flushScheduled) {
                    flushScheduled = true;
                    scheduleNow = true;
                }
            }
            if (flushNow) {
                flushOutbound();
            } else if (scheduleNow) {
                channel.eventLoop().schedule(this::flushOutbound, COALESCE_FLUSH_MS, TimeUnit.MILLISECONDS);
            }
        }

        private void flushOutbound() {
            List<JsonObject> batch;
            synchronized (outboundQueue) {
                flushScheduled = false;
                if (outboundQueue.isEmpty()) return;
                batch = new ArrayList<>(outboundQueue);
                outboundQueue.clear();
            }
            if (channel == null || !channel.isActive()) return;
            String json;
            if (batch.size() == 1) {
                json = GSON.toJson(batch.get(0));
            } else {
                JsonObject wrapper = new JsonObject();
                wrapper.addProperty("kind", "batch");
                JsonArray arr = new JsonArray(batch.size());
                for (JsonObject item : batch) arr.add(item);
                wrapper.add("frames", arr);
                json = GSON.toJson(wrapper);
            }
            sendWsPayload(json.getBytes(StandardCharsets.UTF_8));
        }

        private void sendWsPayload(byte[] utf8) {
            if (compressGzip && utf8.length > GZIP_MIN_BYTES) {
                try {
                    byte[] gz = gzipBytes(utf8);
                    if (gz.length < utf8.length) {
                        sendWsFrame(0x2, gz);
                        return;
                    }
                } catch (IOException ignored) {}
            }
            sendWsFrame(0x1, utf8);
        }

        private void sendError(String id, String code, String message) {
            JsonObject err = new JsonObject();
            err.addProperty("code", code);
            err.addProperty("message", message);
            JsonObject res = new JsonObject();
            res.addProperty("kind", "res");
            res.addProperty("id", id);
            res.addProperty("ok", false);
            res.add("error", err);
            if (this.boundSessionId != null) {
                enqueueFrame(res);
            } else {
                sendWsPayload(GSON.toJson(res).getBytes(StandardCharsets.UTF_8));
            }
        }

        private synchronized void sendWsFrame(int opcode, byte[] payload) {
            if (channel == null || !channel.isActive()) return;
            int len = payload.length;
            int headerSize = len < 126 ? 2 : (len <= 65535 ? 4 : 10);
            ByteBuf out = channel.alloc().buffer(headerSize + len);
            out.writeByte(0x80 | (opcode & 0x0F));
            if (len < 126) {
                out.writeByte(len);
            } else if (len <= 65535) {
                out.writeByte(126);
                out.writeShort(len);
            } else {
                out.writeByte(127);
                out.writeLong(len);
            }
            out.writeBytes(payload);
            channel.writeAndFlush(out);
        }

        @Override
        public void sendText(String json) throws IOException {
            if (!isOpen()) throw new IOException("Channel closed");
            if (wsMode && this.boundSessionId != null) {
                try {
                    JsonElement el = JsonParser.parseString(json);
                    if (el.isJsonObject()) {
                        enqueueFrame(el.getAsJsonObject());
                        return;
                    }
                } catch (Throwable ignored) {}
            }
            sendWsPayload(json.getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public void closeQuietly() {
            registry.remove(this);
            if (channel != null && channel.isOpen()) {
                channel.close();
            }
        }

        @Override
        public boolean isOpen() {
            return channel != null && channel.isActive();
        }
    }

    private String resolveCorsOrigin(Map<String, String> headers) {
        String allow = config.allowedOrigins == null ? "*" : config.allowedOrigins.trim();
        if (allow.isEmpty() || "*".equals(allow)) {
            return "*";
        }
        String origin = headers.get("origin");
        if (origin == null || origin.isBlank()) return "*";
        for (String item : allow.split(",")) {
            String candidate = item.trim();
            if ("*".equals(candidate) || candidate.equalsIgnoreCase(origin.trim())) {
                return origin.trim();
            }
        }
        return null;
    }

    private static String sanitizeGuestId(String raw) {
        if (raw == null) return null;
        String cleaned = raw.trim().replaceAll("[^a-zA-Z0-9_-]", "");
        if (cleaned.length() > 64) cleaned = cleaned.substring(0, 64);
        return cleaned.length() >= 6 ? cleaned : null;
    }

    private static byte[] gzipBytes(byte[] raw) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(Math.max(1024, raw.length / 4));
        try (GZIPOutputStream gz = new GZIPOutputStream(baos)) {
            gz.write(raw);
        }
        return baos.toByteArray();
    }

    private boolean isAuthorized(Map<String, String> headers, Map<String, String> query) {
        if (config.token == null || config.token.isBlank()) return true;
        String auth = headers.get("authorization");
        if (auth != null && auth.equals("Bearer " + config.token)) return true;
        return config.token.equals(query.get("token"));
    }

    private static int findHeaderEnd(byte[] data) {
        for (int i = 0; i <= data.length - 4; i++) {
            if (data[i] == '\r' && data[i + 1] == '\n' && data[i + 2] == '\r' && data[i + 3] == '\n') {
                return i;
            }
        }
        return -1;
    }

    private static JsonObject errorJson(String msg) {
        JsonObject err = new JsonObject();
        err.addProperty("ok", false);
        err.addProperty("error", msg != null ? msg : "Internal error");
        return err;
    }

    private static void sendCorsPreflight(ChannelHandlerContext ctx, String corsOrigin) {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 204 No Content\r\n");
        if (corsOrigin != null) {
            sb.append("Access-Control-Allow-Origin: ").append(corsOrigin).append("\r\n");
        }
        sb.append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Content-Type, Authorization, X-Wmp-Guest-Id\r\n");
        sb.append("Access-Control-Max-Age: 86400\r\n");
        sb.append("Connection: close\r\n\r\n");
        ctx.writeAndFlush(Unpooled.copiedBuffer(sb.toString(), StandardCharsets.US_ASCII))
            .addListener(ChannelFutureListener.CLOSE);
    }

    private static void sendHttpJson(ChannelHandlerContext ctx, int code, String reason, JsonElement body, String corsOrigin) {
        byte[] payload = GSON.toJson(body).getBytes(StandardCharsets.UTF_8);
        sendHttpBytes(ctx, code, reason, "application/json; charset=utf-8", payload, null, "no-store", corsOrigin);
    }

    private static void sendHttpBytes(
        ChannelHandlerContext ctx,
        int code,
        String reason,
        String contentType,
        byte[] payload,
        String contentEncoding,
        String cacheControl,
        String corsOrigin
    ) {
        StringBuilder header = new StringBuilder();
        header.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        header.append("Content-Type: ").append(contentType).append("\r\n");
        header.append("Content-Length: ").append(payload.length).append("\r\n");
        if (contentEncoding != null && !contentEncoding.isBlank()) {
            header.append("Content-Encoding: ").append(contentEncoding).append("\r\n");
        }
        if (cacheControl != null && !cacheControl.isBlank()) {
            header.append("Cache-Control: ").append(cacheControl).append("\r\n");
        }
        if (corsOrigin != null && !corsOrigin.isBlank()) {
            header.append("Access-Control-Allow-Origin: ").append(corsOrigin).append("\r\n");
            header.append("Access-Control-Allow-Headers: Content-Type, Authorization, X-Wmp-Guest-Id\r\n");
            header.append("Vary: Origin\r\n");
        }
        header.append("Connection: close\r\n\r\n");
        byte[] headerBytes = header.toString().getBytes(StandardCharsets.US_ASCII);
        ByteBuf buf = Unpooled.buffer(headerBytes.length + payload.length);
        buf.writeBytes(headerBytes);
        buf.writeBytes(payload);
        ctx.writeAndFlush(buf).addListener(ChannelFutureListener.CLOSE);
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
}
