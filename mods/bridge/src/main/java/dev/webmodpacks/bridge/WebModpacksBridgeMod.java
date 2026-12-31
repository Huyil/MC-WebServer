package dev.webmodpacks.bridge;

import com.mojang.logging.LogUtils;
import dev.webmodpacks.bridge.adapter.Ae2BridgeAdapter;
import dev.webmodpacks.bridge.adapter.FluxNetworksBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbChunksBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbQuestsBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbTeamsBridgeAdapter;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.net.BridgeNettyServer;
import dev.webmodpacks.bridge.net.McSharedPortBridge;
import dev.webmodpacks.bridge.net.WsClientRegistry;
import dev.webmodpacks.bridge.service.AuditLogService;
import dev.webmodpacks.bridge.service.AuthBridgeService;
import dev.webmodpacks.bridge.service.BridgeDispatcher;
import dev.webmodpacks.bridge.service.ChatBridgeService;
import dev.webmodpacks.bridge.service.ContainerBridgeService;
import dev.webmodpacks.bridge.service.ErrorLogService;
import dev.webmodpacks.bridge.service.MainThreadExecutor;
import dev.webmodpacks.bridge.service.PlayerContextService;
import dev.webmodpacks.bridge.service.RecipeBridgeService;
import dev.webmodpacks.bridge.service.SessionManager;
import dev.webmodpacks.bridge.service.WebAvatarService;
import dev.webmodpacks.bridge.service.WebSessionContext;
import dev.webmodpacks.bridge.service.WorldBridgeService;
import net.minecraft.commands.Commands;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.RegisterCommandsEvent;
import net.neoforged.neoforge.event.ServerChatEvent;
import net.neoforged.neoforge.event.level.BlockEvent;
import net.neoforged.neoforge.event.server.ServerStartedEvent;
import net.neoforged.neoforge.event.server.ServerStoppingEvent;
import net.neoforged.neoforge.event.tick.ServerTickEvent;
import org.slf4j.Logger;

import java.nio.file.Path;

@Mod(WebModpacksBridgeMod.MOD_ID)
public class WebModpacksBridgeMod {
    public static final String MOD_ID = "webmodpacks_bridge";
    public static final String MOD_VERSION = "2.0.0";
    public static final Logger LOGGER = LogUtils.getLogger();

    private MinecraftServer server;
    private BridgeConfig config;
    private Path configPath;
    private AuditLogService auditLogService;
    private ErrorLogService errorLogService;
    private MainThreadExecutor executor;
    private SessionManager sessionManager;
    private WsClientRegistry wsRegistry;
    private PlayerContextService playerService;
    private WorldBridgeService worldService;
    private RecipeBridgeService recipeService;
    private AuthBridgeService authService;
    private ChatBridgeService chatService;
    private WebAvatarService webAvatarService;
    private Ae2BridgeAdapter ae2Adapter;
    private FluxNetworksBridgeAdapter fluxAdapter;
    private FtbQuestsBridgeAdapter questsAdapter;
    private FtbChunksBridgeAdapter chunksAdapter;
    private FtbTeamsBridgeAdapter teamsAdapter;
    private BridgeDispatcher dispatcher;
    private McSharedPortBridge sharedPortBridge;
    private BridgeNettyServer nettyServer;
    private long tickCounter = 0;

    public WebModpacksBridgeMod() {
        NeoForge.EVENT_BUS.register(this);
        LOGGER.info("[WebModpacksBridge] Registered NeoForge event handlers");
    }

    @SubscribeEvent
    public void onServerStarted(ServerStartedEvent event) {
        MinecraftServer server = event.getServer();
        this.server = server;
        this.configPath = server.getServerDirectory().resolve("config").resolve("webmodpacks-bridge.json");
        this.config = BridgeConfig.loadOrCreate(this.configPath);
        this.auditLogService = new AuditLogService(server);
        this.errorLogService = new ErrorLogService(server);
        this.executor = new MainThreadExecutor(server);
        this.sessionManager = new SessionManager(config);
        this.wsRegistry = new WsClientRegistry();
        this.playerService = new PlayerContextService(server, config, sessionManager);
        this.worldService = new WorldBridgeService(server, config, playerService);
        ContainerBridgeService containerService = new ContainerBridgeService(server, config, playerService);
        this.worldService.setContainerService(containerService);
        this.recipeService = new RecipeBridgeService(server, config, playerService);
        this.authService = new AuthBridgeService(server, playerService, config);
        this.chatService = new ChatBridgeService(server, playerService);
        this.webAvatarService = new WebAvatarService(server, playerService);
        this.ae2Adapter = new Ae2BridgeAdapter(server, config, playerService);
        this.fluxAdapter = new FluxNetworksBridgeAdapter(server, config, playerService);
        this.questsAdapter = new FtbQuestsBridgeAdapter(server, config, playerService);
        this.chunksAdapter = new FtbChunksBridgeAdapter(server, config, playerService);
        this.worldService.setChunksAdapter(this.chunksAdapter);
        this.worldService.setFluxAdapter(this.fluxAdapter);
        this.fluxAdapter.setChunksAdapter(this.chunksAdapter);
        containerService.setChunksAdapter(this.chunksAdapter);
        this.teamsAdapter = new FtbTeamsBridgeAdapter(server, config, playerService, chunksAdapter);
        this.dispatcher = new BridgeDispatcher(
            server, config, executor, sessionManager, playerService, worldService, containerService, recipeService, authService, chatService, webAvatarService, ae2Adapter, fluxAdapter, questsAdapter, chunksAdapter, teamsAdapter, auditLogService, errorLogService, configPath
        );

        boolean sharedAttached = false;
        if (config.shareMcPort) {
            this.sharedPortBridge = new McSharedPortBridge(config, dispatcher, wsRegistry, server.getServerDirectory().resolve("config"));
            sharedAttached = this.sharedPortBridge.attach(server);
        }
        if (config.enableStandalonePort || !sharedAttached) {
            this.nettyServer = new BridgeNettyServer(config, dispatcher, wsRegistry);
            this.nettyServer.start();
        }
        this.wsRegistry.setOnClientDisconnected(this::handleWsClientDisconnected);
        this.worldService.setBroadcaster(wsRegistry::broadcastEvent);
        this.chatService.setBroadcaster(wsRegistry::broadcastEvent);
        this.webAvatarService.setBroadcaster(wsRegistry::broadcastEvent);
        this.worldService.forceLoadIslandChunks(true);
        // P1.1: Pre-warm recipes catalog off the main thread shortly after boot
        this.recipeService.prewarmAsync(this.executor);

        LOGGER.info(
            "[WebModpacksBridge] Live bridge ready (sharedPort={}, standalonePort={}, pack={}, ae2={}, ftbquests={}, ftbchunks={})",
            sharedAttached ? server.getPort() : "off",
            this.nettyServer != null ? (config.bindHost + ":" + config.port) : "off",
            config.packId,
            ae2Adapter.isAvailable(),
            questsAdapter.isAvailable(),
            chunksAdapter.isAvailable()
        );
    }

    /** Netty/IO thread callback: schedule cleanup of the RPC sessions owned by a closed WebSocket connection. */
    private void handleWsClientDisconnected(java.util.Set<String> sessionIds) {
        if (sessionIds == null || sessionIds.isEmpty()) return;
        MinecraftServer srv = this.server;
        if (srv == null) return;
        for (String raw : sessionIds) {
            final String sid = SessionManager.normalizeSessionId(raw);
            try {
                srv.execute(() -> cleanupDisconnectedSession(sid));
            } catch (Throwable t) {
                LOGGER.debug("[WebModpacksBridge] WS disconnect scheduling skipped for {}: {}", sid, t.toString());
            }
        }
    }

    /** Runs on the server thread: drop a session once no live connection uses it any more. */
    private void cleanupDisconnectedSession(String sid) {
        try {
            if (sessionManager == null || wsRegistry == null) return;
            // Another tab/connection of the same browser (shared guestId) may still be using this session.
            if (wsRegistry.hasSessionClients(sid)) return;
            if (sessionManager.getExisting(sid) == null) return;
            if (wsRegistry.hasSessionClients(sid)) return;
            sessionManager.runWithSession(sid, () -> {
                WebSessionContext ctx = sessionManager.current();
                if (ctx != null && ctx.loggedIn) playerService.saveCurrentAccountInventory();
                if (webAvatarService != null) webAvatarService.cleanupSession(sid);
                if (worldService != null) worldService.removeViewport(sid);
                sessionManager.removeSession(sid);
                return null;
            });
        } catch (Throwable t) {
            LOGGER.debug("[WebModpacksBridge] Disconnect cleanup skipped for {}: {}", sid, t.toString());
        }
    }

    @SubscribeEvent
    public void onServerStopping(ServerStoppingEvent event) {
        if (this.playerService != null) {
            this.playerService.saveAllInventories();
        }
        if (this.recipeService != null) {
            this.recipeService.shutdown();
        }
        if (this.webAvatarService != null) {
            this.webAvatarService.cleanup();
        }
        if (this.worldService != null) {
            this.worldService.forceLoadIslandChunks(false);
        }
        if (this.sharedPortBridge != null) {
            this.sharedPortBridge.detach();
            this.sharedPortBridge = null;
        }
        if (this.nettyServer != null) {
            this.nettyServer.stop();
            this.nettyServer = null;
        }
        if (this.wsRegistry != null) {
            this.wsRegistry.closeAll();
        }
        LOGGER.info("[WebModpacksBridge] Live bridge stopped");
    }

    @SubscribeEvent
    public void onServerTick(ServerTickEvent.Post event) {
        tickCounter++;
        // P1.3: Persist Web FakePlayer inventories every 30s (600 ticks)
        if (tickCounter % 600 == 0 && playerService != null) {
            playerService.saveAllInventories();
        }
        if (tickCounter % 200 == 0 && sessionManager != null) {
            for (String expiredId : sessionManager.findIdleSessions(15 * 60 * 1000L)) {
                try {
                    sessionManager.runWithSession(expiredId, () -> {
                        if (sessionManager.current().loggedIn) playerService.saveCurrentAccountInventory();
                        return null;
                    });
                } catch (Throwable ignored) {}
                if (webAvatarService != null) webAvatarService.cleanupSession(expiredId);
                if (worldService != null) worldService.removeViewport(expiredId);
                sessionManager.removeSession(expiredId);
            }
        }
        // P1.4: Zero-cost idle mode when no WebSocket clients are attached
        if (wsRegistry == null || !wsRegistry.hasClients()) {
            if (webAvatarService != null) {
                webAvatarService.cleanup();
            }
            return;
        }
        if (worldService != null) {
            worldService.tickViewportSync(tickCounter);
        }
        if (tickCounter % 15 == 0 && webAvatarService != null) {
            webAvatarService.pollOnlinePlayers();
        }
        if (tickCounter % 2 == 0 && worldService != null) {
            worldService.pollMobUpdates();
        }
        if (tickCounter % 20 == 0 && worldService != null) {
            worldService.pollDropUpdates();
        }
        // Push server status heartbeat every 5 seconds (100 ticks)
        if (tickCounter % 100 == 0 && dispatcher != null) {
            wsRegistry.broadcastEvent("server.status", dispatcher.buildHandshake());
        }
    }

    @SubscribeEvent
    public void onRegisterCommands(RegisterCommandsEvent event) {
        event.getDispatcher().register(
            Commands.literal("wmp")
                .requires(src -> src.hasPermission(2))
                .then(Commands.literal("status").executes(ctx -> {
                    if (dispatcher == null) return 0;
                    var st = dispatcher.buildAdminStatus();
                    ctx.getSource().sendSuccess(() -> Component.literal(
                        String.format(
                            "[WebModpacks] TPS=%.1f MSPT=%.1f WebSessions=%d SharedPort=%s(%d) Audit=%d Mem=%d/%dMB",
                            st.get("tps").getAsDouble(),
                            st.get("mspt").getAsDouble(),
                            st.get("activeWebSessions").getAsInt(),
                            st.get("sharedPort").getAsBoolean(),
                            st.get("mcPort").getAsInt(),
                            st.get("auditTotal").getAsLong(),
                            st.get("memoryUsedMb").getAsLong(),
                            st.get("memoryMaxMb").getAsLong()
                        )
                    ), false);
                    return 1;
                }))
                .then(Commands.literal("reload").executes(ctx -> {
                    if (config == null || configPath == null) return 0;
                    BridgeConfig reloaded = BridgeConfig.loadOrCreate(configPath);
                    config.copyFrom(reloaded);
                    ctx.getSource().sendSuccess(() -> Component.literal("[WebModpacks] 已热重载 config/webmodpacks-bridge.json"), true);
                    return 1;
                }))
        );
    }

    @SubscribeEvent
    public void onServerChat(ServerChatEvent event) {
        if (chatService != null) {
            chatService.recordAndBroadcast(
                event.getPlayer().getGameProfile().getName(),
                event.getPlayer().getUUID().toString(),
                event.getRawText(),
                "chat"
            );
        }
    }

    @SubscribeEvent
    public void onBlockBreak(BlockEvent.BreakEvent event) {
        if (worldService != null && event.getLevel() instanceof ServerLevel level) {
            BlockPos pos = event.getPos();
            worldService.notifyExternalBlockChange(level, pos);
            worldService.notifyExternalBlockChange(level, pos.above());
            worldService.notifyExternalBlockChange(level, pos.below());
        }
    }

    @SubscribeEvent
    public void onBlockPlace(BlockEvent.EntityPlaceEvent event) {
        if (worldService != null && event.getLevel() instanceof ServerLevel level) {
            BlockPos pos = event.getPos();
            worldService.notifyExternalBlockChange(level, pos);
            worldService.notifyExternalBlockChange(level, pos.above());
            worldService.notifyExternalBlockChange(level, pos.below());
        }
    }
}
