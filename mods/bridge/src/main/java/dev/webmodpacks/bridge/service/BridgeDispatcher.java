package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.adapter.Ae2BridgeAdapter;
import dev.webmodpacks.bridge.adapter.CreateFilterBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FluxNetworksBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbChunksBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbQuestsBridgeAdapter;
import dev.webmodpacks.bridge.adapter.FtbTeamsBridgeAdapter;
import dev.webmodpacks.bridge.config.BridgeConfig;
import net.minecraft.server.MinecraftServer;
import net.neoforged.neoforge.internal.versions.neoforge.NeoForgeVersion;

import java.nio.file.Path;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import net.minecraft.nbt.CompoundTag;
import net.minecraft.world.level.ChunkPos;

public class BridgeDispatcher {
    private static final Set<String> AUDITED_METHODS = Set.of(
        "world.place",
        "world.break",
        "world.use",
        "world.useItem",
        "world.createScrollSet",
        "world.attackEntity",
        "world.interactEntity",
        "world.pickup",
        "world.chunkClaim",
        "world.teleport",
        "teams.create",
        "teams.action",
        "menu.transfer",
        "menu.action",
        "player.setCreative",
        "player.give",
        "player.dropItem",
        "player.control",
        "player.moveTo",
        "player.stopMove",
        "ae2.store",
        "ae2.extract",
        "ae2.craftGrid",
        "ae2.encodePattern",
        "ae2.patternTransfer",
        "ae2.prioritySet",
        "quests.collectAllRewards",
        "quests.emergencyItems",
        "chat.send",
        "auth.login",
        "auth.logout",
        "admin.reloadConfig",
        "admin.kickSession",
        "admin.clearErrorLog",
        "flux.configureDevice",
        "flux.selectNetwork",
        "flux.createNetwork",
        "flux.editNetwork",
        "flux.deleteNetwork",
        "flux.setWireless",
        "flux.memberAction",
        "flux.batchConfigure",
        "flux.disconnectDevices",
        "create.filterSet",
        "create.filterItemSet"
    );

    /** Write methods temporarily opened to guests; every target is still checked against the spawn plot. */
    private static final Set<String> GUEST_BUILD_METHODS = Set.of(
        "world.place",
        "world.break",
        "world.use",
        "menu.open",
        "menu.state",
        "player.selectHotbar",
        "world.pickup"
    );

    private static final Set<String> READ_ONLY_METHODS = Set.of(
        "server.handshake",
        "world.snapshot",
        "world.inspect",
        "world.entities",
        "world.mobs",
        "world.chunksMap",
        "world.ultiminePreview",
        "world.createScrollGet",
        "create.filterGet",
        "create.filterItemGet",
        "recipes.catalog",
        "recipes.preview",
        "player.state",
        "quests.book",
        "teams.state",
        "ae2.status",
        "ae2.items",
        "ae2.patternPreview",
        "ae2.patternProviders",
        "ae2.priorityGet",
        "flux.state",
        "chat.history",
        "auth.info",
        "auth.login",
        "auth.restore",
        "auth.logout",
        "auth.ms.start",
        "auth.ms.poll",
        "session.close",
        "menu.close"
    );

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final MainThreadExecutor executor;
    private final SessionManager sessionManager;
    private final PlayerContextService playerService;
    private final WorldBridgeService worldService;
    private final ContainerBridgeService containerService;
    private final RecipeBridgeService recipeService;
    private final AuthBridgeService authService;
    private final ChatBridgeService chatService;
    private final WebAvatarService webAvatarService;
    private final Ae2BridgeAdapter ae2Adapter;
    private final FluxNetworksBridgeAdapter fluxAdapter;
    private final FtbQuestsBridgeAdapter questsAdapter;
    private final FtbChunksBridgeAdapter chunksAdapter;
    private final FtbTeamsBridgeAdapter teamsAdapter;
    private final CreateFilterBridgeAdapter createFilterAdapter;
    private final AuditLogService auditLogService;
    private final ErrorLogService errorLogService;
    private final Path configPath;

    public BridgeDispatcher(
        MinecraftServer server,
        BridgeConfig config,
        MainThreadExecutor executor,
        SessionManager sessionManager,
        PlayerContextService playerService,
        WorldBridgeService worldService,
        ContainerBridgeService containerService,
        RecipeBridgeService recipeService,
        AuthBridgeService authService,
        ChatBridgeService chatService,
        WebAvatarService webAvatarService,
        Ae2BridgeAdapter ae2Adapter,
        FluxNetworksBridgeAdapter fluxAdapter,
        FtbQuestsBridgeAdapter questsAdapter,
        FtbChunksBridgeAdapter chunksAdapter,
        FtbTeamsBridgeAdapter teamsAdapter,
        AuditLogService auditLogService,
        ErrorLogService errorLogService,
        Path configPath
    ) {
        this.server = server;
        this.config = config;
        this.executor = executor;
        this.sessionManager = sessionManager;
        this.playerService = playerService;
        this.worldService = worldService;
        this.containerService = containerService;
        this.recipeService = recipeService;
        this.authService = authService;
        this.chatService = chatService;
        this.webAvatarService = webAvatarService;
        this.ae2Adapter = ae2Adapter;
        this.fluxAdapter = fluxAdapter;
        this.questsAdapter = questsAdapter;
        this.chunksAdapter = chunksAdapter;
        this.teamsAdapter = teamsAdapter;
        this.createFilterAdapter = new CreateFilterBridgeAdapter(server, playerService, worldService, chunksAdapter, containerService);
        this.auditLogService = auditLogService;
        this.errorLogService = errorLogService;
        this.configPath = configPath;
    }

    public JsonObject buildHandshake() {
        double mspt = server.getAverageTickTimeNanos() / 1_000_000.0;
        double tps = mspt <= 50.0 ? 20.0 : Math.max(0.0, 1000.0 / mspt);

        JsonObject caps = new JsonObject();
        caps.addProperty("world", true);
        caps.addProperty("recipes", true);
        caps.addProperty("ae2", ae2Adapter.isAvailable());
        caps.addProperty("ftbQuests", questsAdapter.isAvailable());
        caps.addProperty("ftbChunks", chunksAdapter.isAvailable());
        caps.addProperty("ftbTeams", teamsAdapter.isAvailable());
        caps.addProperty("ftbUltimine", worldService.isUltimineAvailable());
        caps.addProperty("skyblockBuilder", config.skyblockBuilderIntegration && net.neoforged.fml.ModList.get().isLoaded("skyblockbuilder"));
        caps.addProperty("jadeNbt", true);

        JsonObject obj = new JsonObject();
        obj.addProperty("protocolVersion", 2);
        obj.addProperty("mode", "live");
        obj.addProperty("packId", config.packId);
        obj.addProperty("packName", config.resolvePackName(server));
        obj.addProperty("mcVersion", server.getServerVersion());
        obj.addProperty("loaderVersion", "neoforge-" + NeoForgeVersion.getVersion());
        obj.addProperty("modVersion", WebModpacksBridgeMod.MOD_VERSION);
        obj.addProperty("serverName", server.getMotd());
        obj.addProperty("tps", Math.round(tps * 10.0) / 10.0);
        obj.addProperty("mspt", Math.round(mspt * 10.0) / 10.0);
        obj.addProperty("onlinePlayers", server.getPlayerCount());
        obj.addProperty("dimension", playerService.isLoggedIn() && playerService.getStandingDimension() != null
            ? playerService.getStandingDimension() : config.dimension);
        obj.add("capabilities", caps);
        obj.addProperty("assetPackAvailable", false);
        obj.addProperty("bridgeConnected", true);
        obj.addProperty("sharedPort", config.shareMcPort);
        obj.addProperty("authMode", authService.isMicrosoftAuthEnabled() ? "yggdrasil+microsoft" : "yggdrasil");
        obj.addProperty("activeWebSessions", sessionManager.activeSessionCount());
        return obj;
    }

    public JsonElement handle(String method, JsonObject params) throws Exception {
        return handle(method, params, SessionManager.DEFAULT_SESSION_ID);
    }

    public JsonElement handle(String method, JsonObject params, String sessionId) throws Exception {
        final String sid = SessionManager.normalizeSessionId(sessionId);
        // Handle menu.close without hopping onto main thread
        if ("menu.close".equals(method)) {
            return new JsonObject();
        }
        // Microsoft Device Code Flow: run all outbound HTTP calls off the MC server main thread
        if ("auth.ms.start".equals(method)) {
            return authService.msStart();
        }
        if ("auth.ms.poll".equals(method)) {
            AuthBridgeService.MsAuthResult pollRes = authService.pollMicrosoftOffThread(params);
            if (!pollRes.ok() || !"complete".equals(pollRes.status())) {
                return authService.toMsPollJson(pollRes);
            }
            return executor.callSync(() -> sessionManager.runWithSession(sid, () -> {
                WebSessionContext ctx = sessionManager.current();
                playerService.beforeAction();
                try {
                    JsonObject res = authService.completeMicrosoftLogin(pollRes);
                    enforceSingleAccountSession(sid, res);
                    if (auditLogService != null) {
                        auditLogService.record(ctx, "auth.ms.poll", pollRes.name() != null ? pollRes.name() : "microsoft", null, res.has("ok") && res.get("ok").getAsBoolean(), null);
                    }
                    return res;
                } finally {
                    playerService.afterAction();
                }
            }));
        }
        // P1.1: Serve recipes.catalog asynchronously off the MC main thread
        if ("recipes.catalog".equals(method)) {
            return recipeService.getCatalogAsync(executor).get(30, TimeUnit.SECONDS);
        }
        // P1.2: 3-phase non-blocking disk chunk reads for world.snapshot & world.chunksMap
        if ("world.snapshot".equals(method)) {
            WorldBridgeService.SnapshotProbe probe = executor.callSync(
                () -> sessionManager.runWithSession(sid, () -> worldService.prepareSnapshotProbe(params))
            );
            Set<ChunkPos> existingOnDisk = awaitExistingChunks(probe.pendingReads());
            return executor.callSync(
                () -> sessionManager.runWithSession(sid, () -> worldService.finishSnapshotWithDiskHint(params, existingOnDisk))
            );
        }
        if ("world.chunksMap".equals(method)) {
            FtbChunksBridgeAdapter.MapProbe probe = executor.callSync(
                () -> sessionManager.runWithSession(
                    sid,
                    () -> chunksAdapter.prepareChunksMapProbe(params, worldService.getActiveLevel(), worldService.getLastCenterX(), worldService.getLastCenterZ())
                )
            );
            Set<ChunkPos> existingOnDisk = awaitExistingChunks(probe.pendingReads());
            return executor.callSync(
                () -> sessionManager.runWithSession(
                    sid,
                    () -> chunksAdapter.getChunksMapJson(params, worldService.getActiveLevel(), worldService.getLastCenterX(), worldService.getLastCenterZ(), existingOnDisk)
                )
            );
        }
        return executor.callSync(() -> sessionManager.runWithSession(sid, () -> {
            WebSessionContext ctx = sessionManager.current();
            try {
                if (method.startsWith("admin.")) {
                    if (!ctx.loggedIn || !ctx.isOp()) {
                        throw new SecurityException("需要服务器 OP 权限才能访问运维与审计日志面板");
                    }
                    JsonElement adminRes = dispatchAdmin(method, params, ctx);
                    if (AUDITED_METHODS.contains(method) && auditLogService != null) {
                        auditLogService.record(ctx, method, AuditLogService.summarizeTarget(method, params), null, true, null);
                    }
                    return adminRes;
                }
                if (!ctx.loggedIn) {
                    if ("world.cameraSync".equals(method)) {
                        webAvatarService.cleanupSession(sid);
                        JsonObject ok = new JsonObject();
                        ok.addProperty("ok", true);
                        ok.addProperty("spectator", true);
                        return ok;
                    }
                    boolean guestBuildCall = config.guestSpawnEditEnabled && GUEST_BUILD_METHODS.contains(method);
                    if (!READ_ONLY_METHODS.contains(method) && !guestBuildCall) {
                        throw new SecurityException(config.guestSpawnEditEnabled
                            ? "临时访客仅可在出生点领地内建造，其他操作请先登录皮肤站账号"
                            : "观察者模式仅支持浏览，请先登录皮肤站账号");
                    }
                }
                JsonElement res;
                playerService.beforeAction();
                try {
                    res = dispatchInternal(method, params, sid);
                } finally {
                    playerService.afterAction();
                }
                if (AUDITED_METHODS.contains(method) && auditLogService != null) {
                    String detail = null;
                    if ("auth.login".equals(method) && res instanceof JsonObject jo && jo.has("ok") && !jo.get("ok").getAsBoolean()) {
                        auditLogService.record(ctx, method, AuditLogService.summarizeTarget(method, params), null, false, jo.has("error") ? jo.get("error").getAsString() : "failed");
                    } else {
                        auditLogService.record(ctx, method, AuditLogService.summarizeTarget(method, params), detail, true, null);
                    }
                }
                return res;
            } catch (Exception e) {
                if ((AUDITED_METHODS.contains(method) || e instanceof SecurityException) && auditLogService != null) {
                    auditLogService.record(ctx, method, AuditLogService.summarizeTarget(method, params), null, false, e.getMessage());
                }
                if (errorLogService != null) {
                    String lvl = (e instanceof SecurityException) ? "WARN" : "ERROR";
                    errorLogService.record(lvl, "rpc", method, ctx, e.getClass().getSimpleName(), e.getMessage(), e);
                }
                throw e;
            }
        }));
    }

    public JsonObject buildAdminStatus() {
        double mspt = server.getAverageTickTimeNanos() / 1_000_000.0;
        double tps = mspt <= 50.0 ? 20.0 : Math.max(0.0, 1000.0 / mspt);
        Runtime rt = Runtime.getRuntime();
        long memUsedMb = (rt.totalMemory() - rt.freeMemory()) / (1024L * 1024L);
        long memMaxMb = rt.maxMemory() / (1024L * 1024L);

        JsonArray sessionsArr = new JsonArray();
        for (WebSessionContext s : sessionManager.allSessions()) {
            JsonObject so = new JsonObject();
            so.addProperty("sessionId", s.sessionId);
            so.addProperty("name", s.loggedIn && s.activeName != null ? s.activeName : s.guestName);
            so.addProperty("guestName", s.guestName);
            if (s.loggedIn && s.activeUuid != null) so.addProperty("uuid", s.activeUuid.toString());
            so.addProperty("loggedIn", s.loggedIn);
            so.addProperty("isOp", s.isOp());
            so.addProperty("opLevel", s.opLevel);
            so.addProperty("dimension", s.standingDimension != null ? s.standingDimension : config.dimension);
            so.addProperty("lastActiveMs", s.lastActiveMs);
            sessionsArr.add(so);
        }

        JsonObject out = new JsonObject();
        out.addProperty("tps", Math.round(tps * 10.0) / 10.0);
        out.addProperty("mspt", Math.round(mspt * 10.0) / 10.0);
        out.addProperty("memoryUsedMb", memUsedMb);
        out.addProperty("memoryMaxMb", memMaxMb);
        out.addProperty("onlinePlayers", server.getPlayerCount());
        out.addProperty("activeWebSessions", sessionManager.activeSessionCount());
        out.addProperty("sharedPort", config.shareMcPort);
        out.addProperty("mcPort", server.getPort());
        out.addProperty("standalonePortEnabled", config.enableStandalonePort);
        out.addProperty("authMode", authService.isMicrosoftAuthEnabled() ? "yggdrasil+microsoft" : "yggdrasil");
        out.addProperty("microsoftAuthEnabled", authService.isMicrosoftAuthEnabled());
        out.addProperty("usingStaticToken", config.token != null && !config.token.isBlank());
        out.addProperty("creativePermissionLevel", config.creativePermissionLevel);
        out.addProperty("ftbChunksBypassPermissionLevel", config.ftbChunksBypassPermissionLevel);
        // Legacy flags kept for older panels; the actual checks use the per-account permission thresholds above.
        out.addProperty("requireOpForCreative", config.creativePermissionLevel > 0);
        out.addProperty("enforceFtbChunksClaim", config.ftbChunksBypassPermissionLevel > 0);
        out.addProperty("allowGuestSpectator", config.allowGuestSpectator);
        out.addProperty("guestBuildEnabled", config.guestSpawnEditEnabled);
        out.addProperty("forceLoadViewRadiusChunks", config.forceLoadViewRadiusChunks);
        out.addProperty("maxWsConnections", config.maxWsConnections);
        out.addProperty("maxRpcPerSecond", config.maxRpcPerSecond);
        out.addProperty("auditTotal", auditLogService != null ? auditLogService.getTotalCount() : 0L);
        out.addProperty("errorTotal", errorLogService != null ? errorLogService.getTotalCount() : 0L);
        out.add("sessions", sessionsArr);
        return out;
    }

    private JsonElement dispatchAdmin(String method, JsonObject params, WebSessionContext ctx) {
        return switch (method) {
            case "admin.status" -> buildAdminStatus();
            case "admin.auditLog" -> auditLogService != null ? auditLogService.queryJson(params) : new JsonObject();
            case "admin.errorLog" -> errorLogService != null ? errorLogService.queryJson(params) : new JsonObject();
            case "admin.clearErrorLog" -> errorLogService != null ? errorLogService.clear() : new JsonObject();
            case "admin.reloadConfig" -> {
                if (configPath != null) {
                    BridgeConfig reloaded = BridgeConfig.loadOrCreate(configPath);
                    config.copyFrom(reloaded);
                }
                JsonObject res = new JsonObject();
                res.addProperty("ok", true);
                res.addProperty("message", "配置已热重载");
                res.add("status", buildAdminStatus());
                yield res;
            }
            case "admin.kickSession" -> {
                String targetId = params.has("targetSessionId") ? params.get("targetSessionId").getAsString() : "";
                String norm = SessionManager.normalizeSessionId(targetId);
                if (!norm.isEmpty()) {
                    try {
                        playerService.endSession(norm);
                    } catch (Exception ignored) {}
                    webAvatarService.cleanupSession(norm);
                    worldService.removeViewport(norm);
                    sessionManager.removeSession(norm);
                }
                JsonObject res = new JsonObject();
                res.addProperty("ok", true);
                res.addProperty("kicked", norm);
                res.add("status", buildAdminStatus());
                yield res;
            }
            default -> throw new IllegalArgumentException("Unknown admin method: " + method);
        };
    }

    /**
     * Only one Web session may be logged in per account. After a successful login/restore, tear down every other
     * logged-in session bound to the same account UUID (inventory saved first, avatar and viewport removed).
     */
    private void enforceSingleAccountSession(String currentSid, JsonObject authResult) {
        if (authResult == null || !authResult.has("ok") || !authResult.get("ok").getAsBoolean()) return;
        if (!playerService.isLoggedIn()) return;
        UUID accountUuid = playerService.getActiveUuid();
        if (accountUuid == null) return;
        String current = SessionManager.normalizeSessionId(currentSid);
        for (WebSessionContext other : sessionManager.otherLoggedInSessionsFor(accountUuid, current)) {
            String otherSid = other.sessionId;
            if (otherSid == null || otherSid.equals(current)) continue;
            try {
                playerService.endSession(otherSid);
            } catch (Exception ignored) {}
            try { webAvatarService.cleanupSession(otherSid); } catch (Throwable ignored) {}
            try { worldService.removeViewport(otherSid); } catch (Throwable ignored) {}
            other.clearAccount(config.dimension);
            sessionManager.removeSession(otherSid);
            WebModpacksBridgeMod.LOGGER.info("[WebModpacksBridge] Displaced previous Web session {} for account {} (new session {})", otherSid, accountUuid, current);
        }
    }

    private JsonElement dispatchInternal(String method, JsonObject params, String sid) throws Exception {
        return switch (method) {
            case "server.handshake" -> buildHandshake();
            case "session.close" -> {
                playerService.endSession(sid);
                webAvatarService.cleanupSession(sid);
                worldService.removeViewport(sid);
                sessionManager.removeSession(sid);
                JsonObject res = new JsonObject();
                res.addProperty("ok", true);
                yield res;
            }
            case "world.snapshot" -> worldService.getSnapshot(params);
            case "world.place" -> worldService.placeBlock(params);
            case "world.break" -> worldService.breakBlock(params);
            case "world.use" -> worldService.useBlock(params);
            case "world.useItem" -> worldService.useItem(params);
            case "world.createScrollGet" -> worldService.getCreateScrollValues(params);
            case "world.createScrollSet" -> worldService.setCreateScrollValue(params);
            case "create.filterGet" -> createFilterAdapter.getBlockFilters(params);
            case "create.filterSet" -> createFilterAdapter.setBlockFilter(params);
            case "create.filterItemGet" -> createFilterAdapter.getHeldFilter(params);
            case "create.filterItemSet" -> createFilterAdapter.setHeldFilter(params);
            case "world.inspect" -> worldService.inspectBlock(params);
            case "world.entities" -> worldService.getEntitiesJson();
            case "world.mobs" -> worldService.getMobsJson();
            case "world.attackEntity" -> worldService.attackEntity(params);
            case "world.interactEntity" -> worldService.interactEntity(params);
            case "world.pickup" -> worldService.pickupItems(params);
            case "world.ultiminePreview" -> worldService.previewUltimine(params);
            case "world.ultimineCycleShape" -> worldService.cycleUltimineShape(params);
            case "world.cameraSync" -> webAvatarService.updateFromCamera(params);
            case "world.chunksMap" -> chunksAdapter.getChunksMapJson(params, worldService.getActiveLevel(), worldService.getLastCenterX(), worldService.getLastCenterZ());
            case "world.chunkClaim" -> chunksAdapter.claimChunkAction(params, worldService.getActiveLevel(), worldService.getLastCenterX(), worldService.getLastCenterZ());
            case "world.teleport" -> worldService.teleportTo(params);
            case "teams.state" -> teamsAdapter.getTeamsStateJson();
            case "teams.create" -> teamsAdapter.createPartyTeam(params, worldService.getActiveLevel(), worldService.getLastCenterX(), worldService.getLastCenterZ());
            case "teams.action" -> teamsAdapter.teamAction(params, worldService.getActiveLevel(), worldService.getLastCenterX(), worldService.getLastCenterZ());
            case "menu.open", "menu.state" -> containerService.openOrState(params);
            case "menu.transfer" -> containerService.transfer(params);
            case "menu.action" -> containerService.action(params);
            case "menu.close" -> new JsonObject();
            case "player.state" -> playerService.getPlayerStateJson();
            case "player.setMode" -> playerService.setMode(params);
            case "player.setCreative" -> playerService.setCreative(params);
            case "player.give" -> {
                JsonObject res = playerService.giveItemRpc(params);
                webAvatarService.refreshHeldItem();
                yield res;
            }
            case "player.selectHotbar" -> {
                JsonObject res = playerService.selectHotbar(params);
                webAvatarService.refreshHeldItem();
                yield res;
            }
            case "player.setHotbarSlot" -> {
                JsonObject res = playerService.setHotbarSlot(params);
                webAvatarService.refreshHeldItem();
                yield res;
            }
            case "player.pickBlock" -> {
                JsonObject res = playerService.pickBlockRpc(params);
                webAvatarService.refreshHeldItem();
                yield res;
            }
            case "player.dropItem" -> {
                JsonObject res = playerService.dropItemRpc(params, webAvatarService.getAvatarPosition(sessionManager.currentSessionId()));
                worldService.pollEntityUpdates();
                webAvatarService.refreshHeldItem();
                yield res;
            }
            case "player.control" -> playerService.playerControlRpc(params);
            case "player.moveTo" -> playerService.playerMoveToRpc(params);
            case "player.stopMove" -> playerService.playerStopMoveRpc(params);
            case "player.input" -> playerService.playerInputRpc(params);
            case "recipes.catalog" -> recipeService.getCatalogJson();
            case "recipes.preview" -> recipeService.previewGrid(params);
            case "recipes.craft" -> recipeService.craft(params);
            case "ae2.status", "ae2.items" -> ae2Adapter.getNetworkStatusJson();
            case "ae2.store" -> ae2Adapter.storeFromPlayer(params);
            case "ae2.extract" -> ae2Adapter.extractToPlayer(params);
            case "ae2.craftGrid" -> ae2Adapter.craftFromGrid(params);
            case "ae2.patternPreview" -> ae2Adapter.previewPattern(params);
            case "ae2.encodePattern" -> ae2Adapter.encodePattern(params);
            case "ae2.patternProviders" -> ae2Adapter.getPatternProvidersJson();
            case "ae2.patternTransfer" -> ae2Adapter.transferPattern(params);
            case "ae2.craftPlan" -> ae2Adapter.planCraft(params);
            case "ae2.craftSubmit" -> ae2Adapter.submitCraft(params);
            case "ae2.craftCancel" -> ae2Adapter.cancelCraft(params);
            case "ae2.priorityGet" -> ae2Adapter.priorityGet(params);
            case "ae2.prioritySet" -> ae2Adapter.prioritySet(params);
            case "flux.state" -> fluxAdapter.getStateRpc(params);
            case "flux.configureDevice" -> fluxAdapter.configureDevice(params);
            case "flux.selectNetwork" -> fluxAdapter.selectNetwork(params);
            case "flux.createNetwork" -> fluxAdapter.createNetwork(params);
            case "flux.editNetwork" -> fluxAdapter.editNetwork(params);
            case "flux.deleteNetwork" -> fluxAdapter.deleteNetwork(params);
            case "flux.setWireless" -> fluxAdapter.setWireless(params);
            case "flux.memberAction" -> fluxAdapter.memberAction(params);
            case "flux.batchConfigure" -> fluxAdapter.batchConfigure(params);
            case "flux.disconnectDevices" -> fluxAdapter.disconnectDevices(params);
            case "quests.book" -> questsAdapter.getQuestBookJson();
            case "quests.completeCheckmark" -> questsAdapter.completeCheckmark(params);
            case "quests.submitItems" -> questsAdapter.submitItems(params);
            case "quests.claimReward" -> questsAdapter.claimReward(params);
            case "quests.collectAllRewards" -> questsAdapter.collectAllRewards(params);
            case "quests.emergencyItems" -> questsAdapter.emergencyItems(params);
            case "auth.info" -> authService.getAuthInfoJson();
            case "auth.login" -> {
                JsonObject res = authService.login(params);
                enforceSingleAccountSession(sid, res);
                yield res;
            }
            case "auth.restore" -> {
                JsonObject res = authService.restore(params);
                enforceSingleAccountSession(sid, res);
                yield res;
            }
            case "auth.logout" -> {
                playerService.saveCurrentAccountInventory();
                JsonObject res = authService.logout();
                webAvatarService.cleanupSession(sid);
                yield res;
            }
            case "chat.send" -> chatService.sendChatOrCommand(params);
            case "chat.history" -> chatService.getHistoryJson();
            default -> throw new IllegalArgumentException("Unknown RPC method: " + method);
        };
    }

    private static Set<ChunkPos> awaitExistingChunks(Map<ChunkPos, CompletableFuture<Optional<CompoundTag>>> pending) {
        Set<ChunkPos> existing = new HashSet<>();
        if (pending == null || pending.isEmpty()) return existing;
        long deadline = System.currentTimeMillis() + 3000L;
        for (Map.Entry<ChunkPos, CompletableFuture<Optional<CompoundTag>>> entry : pending.entrySet()) {
            long rem = Math.max(50L, deadline - System.currentTimeMillis());
            try {
                Optional<CompoundTag> opt = entry.getValue().get(rem, TimeUnit.MILLISECONDS);
                if (opt != null && opt.isPresent()) {
                    existing.add(entry.getKey());
                }
            } catch (Throwable ignored) {}
        }
        return existing;
    }
}
