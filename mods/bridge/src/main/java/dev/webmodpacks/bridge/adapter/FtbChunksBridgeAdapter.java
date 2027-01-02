package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.PlayerContextService;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.Vec3;
import net.neoforged.fml.ModList;

import java.lang.reflect.Method;
import java.util.Base64;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Soft-dependency reflection bridge for FTB Chunks (MC 1.21.1 / NeoForge).
 * Reads claimed/force-loaded chunks, samples full 16x16 height-shaded terrain (including
 * already-existing on-disk chunks without ever generating new .mca files), and performs claim actions.
 */
public class FtbChunksBridgeAdapter {
    private static final int VOID_R = 0x0c;
    private static final int VOID_G = 0x14;
    private static final int VOID_B = 0x24;
    private static final String VOID_COLOR = "#0c1424";
    private static final long HOT_TILE_TTL_MS = 8_000L;
    private static final long DISK_TILE_TTL_MS = 60_000L;
    private static final int MAX_TILE_CACHE = 2048;
    private static final int MAX_DISK_READS_PER_REQ = 48;

    private static final class CachedTile {
        final String terrainB64;
        final String avgColor;
        final boolean hasTerrain;
        final boolean onDisk;
        final long sampledAtMs;

        CachedTile(String terrainB64, String avgColor, boolean hasTerrain, boolean onDisk, long sampledAtMs) {
            this.terrainB64 = terrainB64;
            this.avgColor = avgColor;
            this.hasTerrain = hasTerrain;
            this.onDisk = onDisk;
            this.sampledAtMs = sampledAtMs;
        }
    }

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private final Map<String, CachedTile> tileCache = new LinkedHashMap<>(512, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CachedTile> eldest) {
            return size() > MAX_TILE_CACHE;
        }
    };

    public FtbChunksBridgeAdapter(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    public boolean isAvailable() {
        return ModList.get().isLoaded("ftbchunks");
    }

    public void invalidateChunk(String dimId, int cx, int cz) {
        tileCache.remove(dimId + ":" + cx + ":" + cz);
    }

    /**
     * Unified FTB Chunks protection check for Web players.
     * Returns null if allowed, or a localized denial message if blocked.
     */
    public String checkBlockModifyPermission(ServerLevel level, BlockPos pos, boolean isEdit) {
        if (!playerService.isLoggedIn()) {
            if (!config.guestSpawnEditEnabled) {
                return "观察者模式无法修改世界，请先登录皮肤站账号";
            }
            if (playerService.isInGuestBuildZone(level, pos)) return null;
            return "临时访客仅可编辑出生点领地内的方块，其他区域请先登录皮肤站账号";
        }
        if (!isAvailable()) return null;
        int bypassLevel = config.ftbChunksBypassPermissionLevel;
        if (bypassLevel <= 0) return null;
        if (playerService.hasPermissionLevel(bypassLevel)) return null;
        UUID accountUuid = playerService.getActiveUuid();
        if (accountUuid == null) return "请先登录皮肤站账号";

        try {
            Object cm = getChunkManager();
            if (cm == null) return null;
            Object chunk = getClaimedChunk(cm, level.dimension(), pos.getX() >> 4, pos.getZ() >> 4);
            if (chunk == null) return null; // Unclaimed wilderness is allowed

            Object teamData = chunk.getClass().getMethod("getTeamData").invoke(chunk);
            if (teamData != null) {
                Object team = teamData.getClass().getMethod("getTeam").invoke(teamData);
                if (team != null) {
                    try {
                        Object rankObj = team.getClass().getMethod("getRankForPlayer", UUID.class).invoke(team, accountUuid);
                        if (rankObj != null) {
                            String rankName = rankObj.toString().toUpperCase();
                            if (rankName.contains("MEMBER") || rankName.contains("OFFICER") || rankName.contains("OWNER") || rankName.contains("ALLY")) {
                                return null;
                            }
                        }
                    } catch (Throwable ignored) {}
                    try {
                        Object isMember = team.getClass().getMethod("isMember", UUID.class).invoke(team, accountUuid);
                        if (Boolean.TRUE.equals(isMember)) return null;
                    } catch (Throwable ignored) {}
                    try {
                        Object isAlly = team.getClass().getMethod("isAlly", UUID.class).invoke(team, accountUuid);
                        if (Boolean.TRUE.equals(isAlly)) return null;
                    } catch (Throwable ignored) {}
                    // If the chunk is owned by another team, block edit/interact for non-members/non-allies
                    String ownerName = "其他队伍";
                    try {
                        Object nameObj = team.getClass().getMethod("getName").invoke(team);
                        if (nameObj instanceof Component c) ownerName = c.getString();
                        else if (nameObj != null) ownerName = nameObj.toString();
                    } catch (Throwable ignored) {}
                    return "该区块已被队伍 [" + ownerName + "] 圈地保护，无权操作";
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FtbChunksBridge] Permission check error at {}: {}", pos, t.getMessage());
        }
        return null;
    }

    Object getChunkManager() {
        if (!isAvailable()) return null;
        try {
            Class<?> apiCls = Class.forName("dev.ftb.mods.ftbchunks.api.FTBChunksAPI");
            Object api = apiCls.getMethod("api").invoke(null);
            if (api == null) return null;
            return api.getClass().getMethod("getManager").invoke(api);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FtbChunksBridge] Failed to resolve ClaimedChunkManager: {}", t.getMessage());
            return null;
        }
    }

    Object resolveTeamDataForTeam(Object chunkManager, Object team) {
        if (chunkManager == null || team == null) return null;
        try {
            for (Method m : chunkManager.getClass().getMethods()) {
                if (m.getName().equals("getOrCreateData") && m.getParameterCount() == 1
                    && m.getParameterTypes()[0].isInstance(team)) {
                    return m.invoke(chunkManager, team);
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FtbChunksBridge] Failed to resolve ChunkTeamData for team: {}", t.getMessage());
        }
        return null;
    }

    private Object resolveTeamData(Object chunkManager, UUID playerUuid) {
        if (chunkManager == null || playerUuid == null) return null;
        if (!playerService.isLoggedIn() || playerService.getActiveUuid() == null) return null;
        try {
            Class<?> teamsApiCls = Class.forName("dev.ftb.mods.ftbteams.api.FTBTeamsAPI");
            Object teamsApi = teamsApiCls.getMethod("api").invoke(null);
            if (teamsApi == null) return null;
            Object teamsMgr = teamsApi.getClass().getMethod("getManager").invoke(teamsApi);
            if (teamsMgr == null) return null;

            @SuppressWarnings("unchecked")
            Optional<Object> teamOpt = (Optional<Object>) teamsMgr.getClass()
                .getMethod("getTeamForPlayerID", UUID.class)
                .invoke(teamsMgr, playerUuid);
            if (teamOpt == null || teamOpt.isEmpty()) return null;

            return resolveTeamDataForTeam(chunkManager, teamOpt.get());
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FtbChunksBridge] Failed to resolve ChunkTeamData: {}", t.getMessage());
        }
        return null;
    }

    int[] readTeamQuota(Object team) {
        int[] res = new int[] { 0, 0, 0, 0 }; // claimed, maxClaim, forced, maxForce
        Object cm = getChunkManager();
        Object td = resolveTeamDataForTeam(cm, team);
        if (td == null) return res;
        res[0] = readCollectionSize(td, "getClaimedChunks");
        res[1] = readIntMethod(td, "getMaxClaimChunks");
        res[2] = readCollectionSize(td, "getForceLoadedChunks");
        res[3] = readIntMethod(td, "getMaxForceLoadChunks");
        return res;
    }

    private Object createChunkDimPos(ResourceKey<Level> dimension, int cx, int cz) throws Exception {
        Class<?> cdpCls = Class.forName("dev.ftb.mods.ftblibrary.math.ChunkDimPos");
        return cdpCls.getConstructor(ResourceKey.class, int.class, int.class).newInstance(dimension, cx, cz);
    }

    private Object getClaimedChunk(Object chunkManager, ResourceKey<Level> dimension, int cx, int cz) {
        if (chunkManager == null) return null;
        try {
            Object cdp = createChunkDimPos(dimension, cx, cz);
            return chunkManager.getClass().getMethod("getChunk", cdp.getClass()).invoke(chunkManager, cdp);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static int readCollectionSize(Object target, String methodName) {
        if (target == null) return 0;
        try {
            Object val = target.getClass().getMethod(methodName).invoke(target);
            if (val instanceof Collection<?> col) return col.size();
            if (val instanceof Map<?, ?> map) return map.size();
        } catch (Throwable ignored) {}
        return 0;
    }

    private static int readIntMethod(Object target, String methodName) {
        if (target == null) return 0;
        try {
            Object val = target.getClass().getMethod(methodName).invoke(target);
            if (val instanceof Number n) return n.intValue();
        } catch (Throwable ignored) {}
        return 0;
    }

    private static Object invokeNoArg(Object target, String methodName) {
        if (target == null) return null;
        try {
            return target.getClass().getMethod(methodName).invoke(target);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static String extractOwnerName(Object team) {
        if (team == null) return "";
        Object nameObj = invokeNoArg(team, "getName");
        if (nameObj instanceof Component comp) return comp.getString();
        return nameObj != null ? nameObj.toString() : "";
    }

    private static Integer extractOwnerColor(Object team) {
        if (team == null) return null;
        Object colorObj = invokeNoArg(team, "getColor");
        if (colorObj == null) return null;
        if (colorObj instanceof Number n) return n.intValue() & 0xFFFFFF;
        Object rgb = invokeNoArg(colorObj, "rgb");
        if (rgb instanceof Number n) return n.intValue() & 0xFFFFFF;
        Object val = invokeNoArg(colorObj, "getValue");
        if (val instanceof Number n) return n.intValue() & 0xFFFFFF;
        return null;
    }

    private static String extractTeamType(Object team) {
        if (team == null) return "player";
        if (Boolean.TRUE.equals(invokeNoArg(team, "isPartyTeam"))) return "party";
        if (Boolean.TRUE.equals(invokeNoArg(team, "isServerTeam"))) return "server";
        return "player";
    }

    private static boolean isSameTeam(Object ownTeamData, Object ccTeamData) {
        if (ownTeamData == null || ccTeamData == null) return false;
        if (ownTeamData.equals(ccTeamData)) return true;
        Object ownTeam = invokeNoArg(ownTeamData, "getTeam");
        Object ccTeam = invokeNoArg(ccTeamData, "getTeam");
        if (ownTeam != null && ccTeam != null) {
            if (ownTeam.equals(ccTeam)) return true;
            Object ownId = invokeNoArg(ownTeam, "getId");
            Object ccId = invokeNoArg(ccTeam, "getId");
            if (ownId != null && ownId.equals(ccId)) return true;
        }
        return false;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private static String formatHexColor(int rgb) {
        return String.format("#%06x", rgb & 0xFFFFFF);
    }

    private static int clampByte(int v) {
        return v < 0 ? 0 : (Math.min(v, 255));
    }

    private static int readIntParam(JsonObject params, String key, int defaultValue) {
        if (params != null && params.has(key) && !params.get(key).isJsonNull()) {
            return params.get(key).getAsInt();
        }
        return defaultValue;
    }

    private CachedTile sampleChunkTerrain(ServerLevel level, LevelChunk chunk, int cx, int cz, boolean onDisk, long nowMs) {
        BlockPos.MutableBlockPos cursor = new BlockPos.MutableBlockPos();
        int minBuild = level.getMinBuildHeight();
        int maxBuild = level.getMaxBuildHeight() - 1;
        int[] heights = new int[256];
        int[] baseRgb = new int[256];

        long rSum = 0;
        long gSum = 0;
        long bSum = 0;
        int nonVoidCount = 0;

        for (int lz = 0; lz < 16; lz++) {
            for (int lx = 0; lx < 16; lx++) {
                int idx = (lz << 4) | lx;
                int topY = chunk.getHeight(Heightmap.Types.WORLD_SURFACE, lx, lz);
                int color = 0;
                int foundY = minBuild;
                if (topY > minBuild) {
                    int scanY = Math.min(topY, maxBuild);
                    int scanFloor = Math.max(minBuild, scanY - 8);
                    while (scanY >= scanFloor) {
                        cursor.set((cx << 4) + lx, scanY, (cz << 4) + lz);
                        BlockState state = chunk.getBlockState(cursor);
                        if (!state.isAir()) {
                            int mcCol = state.getMapColor(level, cursor).col;
                            if (mcCol != 0) {
                                color = mcCol;
                                foundY = scanY;
                                break;
                            }
                        }
                        scanY--;
                    }
                }
                heights[idx] = foundY;
                baseRgb[idx] = color & 0xFFFFFF;
            }
        }

        byte[] rgbBytes = new byte[256 * 3];
        for (int lz = 0; lz < 16; lz++) {
            for (int lx = 0; lx < 16; lx++) {
                int idx = (lz << 4) | lx;
                int rgb = baseRgb[idx];
                int outOff = idx * 3;
                if (rgb == 0) {
                    rgbBytes[outOff] = (byte) VOID_R;
                    rgbBytes[outOff + 1] = (byte) VOID_G;
                    rgbBytes[outOff + 2] = (byte) VOID_B;
                } else {
                    int h = heights[idx];
                    int northH = lz > 0 ? heights[((lz - 1) << 4) | lx] : h;
                    float shade = h > northH ? 1.14f : (h < northH ? 0.86f : 1.0f);
                    int r = clampByte(Math.round(((rgb >> 16) & 0xFF) * shade));
                    int g = clampByte(Math.round(((rgb >> 8) & 0xFF) * shade));
                    int b = clampByte(Math.round((rgb & 0xFF) * shade));
                    rgbBytes[outOff] = (byte) r;
                    rgbBytes[outOff + 1] = (byte) g;
                    rgbBytes[outOff + 2] = (byte) b;
                    rSum += r;
                    gSum += g;
                    bSum += b;
                    nonVoidCount++;
                }
            }
        }

        if (nonVoidCount > 0) {
            int avgRgb = ((int) (rSum / nonVoidCount) << 16)
                | ((int) (gSum / nonVoidCount) << 8)
                | ((int) (bSum / nonVoidCount));
            String b64 = Base64.getEncoder().encodeToString(rgbBytes);
            return new CachedTile(b64, formatHexColor(avgRgb), true, onDisk, nowMs);
        }
        return new CachedTile(null, VOID_COLOR, false, onDisk, nowMs);
    }

    public record MapProbe(
        Map<ChunkPos, java.util.concurrent.CompletableFuture<Optional<net.minecraft.nbt.CompoundTag>>> pendingReads
    ) {}

    public MapProbe prepareChunksMapProbe(JsonObject params, ServerLevel level, double centerX, double centerZ) {
        int centerChunkX = readIntParam(params, "centerChunkX", ((int) Math.floor(centerX)) >> 4);
        int centerChunkZ = readIntParam(params, "centerChunkZ", ((int) Math.floor(centerZ)) >> 4);
        int radiusChunks = Math.max(2, Math.min(12, readIntParam(params, "radiusChunks", 5)));
        String dimId = level.dimension().location().toString();
        long nowMs = System.currentTimeMillis();

        java.util.List<int[]> coords = new java.util.ArrayList<>((radiusChunks * 2 + 1) * (radiusChunks * 2 + 1));
        for (int cz = centerChunkZ - radiusChunks; cz <= centerChunkZ + radiusChunks; cz++) {
            for (int cx = centerChunkX - radiusChunks; cx <= centerChunkX + radiusChunks; cx++) {
                coords.add(new int[] { cx, cz });
            }
        }
        coords.sort((a, b) -> {
            int da = (a[0] - centerChunkX) * (a[0] - centerChunkX) + (a[1] - centerChunkZ) * (a[1] - centerChunkZ);
            int db = (b[0] - centerChunkX) * (b[0] - centerChunkX) + (b[1] - centerChunkZ) * (b[1] - centerChunkZ);
            return Integer.compare(da, db);
        });

        Map<ChunkPos, java.util.concurrent.CompletableFuture<Optional<net.minecraft.nbt.CompoundTag>>> pending = new java.util.HashMap<>();
        int diskReadsLeft = MAX_DISK_READS_PER_REQ;
        for (int[] cPos : coords) {
            if (diskReadsLeft <= 0) break;
            int cx = cPos[0];
            int cz = cPos[1];
            if (level.getChunkSource().getChunkNow(cx, cz) != null) continue;
            CachedTile cached = tileCache.get(dimId + ":" + cx + ":" + cz);
            if (cached != null && (nowMs - cached.sampledAtMs) < DISK_TILE_TTL_MS) continue;
            diskReadsLeft--;
            try {
                ChunkPos cp = new ChunkPos(cx, cz);
                pending.put(cp, level.getChunkSource().chunkMap.read(cp));
            } catch (Throwable ignored) {}
        }
        return new MapProbe(pending);
    }

    public JsonObject getChunksMapJson(JsonObject params, ServerLevel level, double centerX, double centerZ) {
        return getChunksMapJson(params, level, centerX, centerZ, null);
    }

    public JsonObject getChunksMapJson(JsonObject params, ServerLevel level, double centerX, double centerZ, java.util.Set<ChunkPos> knownOnDisk) {
        boolean loggedIn = playerService.isLoggedIn();
        UUID activeUuid = loggedIn ? playerService.getActiveUuid() : null;
        boolean available = isAvailable();

        int centerChunkX = readIntParam(params, "centerChunkX", ((int) Math.floor(centerX)) >> 4);
        int centerChunkZ = readIntParam(params, "centerChunkZ", ((int) Math.floor(centerZ)) >> 4);
        int radiusChunks = Math.max(2, Math.min(12, readIntParam(params, "radiusChunks", 5)));

        Vec3 standPos = loggedIn ? playerService.getStandingPos() : null;
        double playerX = standPos != null ? standPos.x : centerX;
        double playerZ = standPos != null ? standPos.z : centerZ;

        Object chunkManager = available ? getChunkManager() : null;
        Object teamData = (chunkManager != null && loggedIn && activeUuid != null)
            ? resolveTeamData(chunkManager, activeUuid)
            : null;
        Object ownTeam = invokeNoArg(teamData, "getTeam");

        int claimedCount = readCollectionSize(teamData, "getClaimedChunks");
        int maxClaimChunks = readIntMethod(teamData, "getMaxClaimChunks");
        int forceLoadedCount = readCollectionSize(teamData, "getForceLoadedChunks");
        int maxForceLoadChunks = readIntMethod(teamData, "getMaxForceLoadChunks");

        String dimId = level.dimension().location().toString();
        JsonObject out = new JsonObject();
        out.addProperty("available", available);
        out.addProperty("loggedIn", loggedIn);
        out.addProperty("dimension", dimId);
        out.addProperty("centerChunkX", centerChunkX);
        out.addProperty("centerChunkZ", centerChunkZ);
        out.addProperty("radiusChunks", radiusChunks);
        out.addProperty("playerX", round2(playerX));
        out.addProperty("playerZ", round2(playerZ));
        out.addProperty("claimedCount", claimedCount);
        out.addProperty("maxClaimChunks", maxClaimChunks);
        out.addProperty("forceLoadedCount", forceLoadedCount);
        out.addProperty("maxForceLoadChunks", maxForceLoadChunks);

        if (ownTeam != null) {
            Object tid = invokeNoArg(ownTeam, "getId");
            if (tid != null) out.addProperty("teamId", tid.toString());
            String tName = extractOwnerName(ownTeam);
            if (!tName.isEmpty()) out.addProperty("teamName", tName);
            Integer tColor = extractOwnerColor(ownTeam);
            if (tColor != null) out.addProperty("teamColor", formatHexColor(tColor));
            out.addProperty("teamType", extractTeamType(ownTeam));
        }

        JsonArray chunksArr = new JsonArray();
        long nowMs = System.currentTimeMillis();
        int diskReadsLeft = MAX_DISK_READS_PER_REQ;

        // Build chunk coordinate list sorted center-first so the island renders on the very first poll
        java.util.List<int[]> coords = new java.util.ArrayList<>((radiusChunks * 2 + 1) * (radiusChunks * 2 + 1));
        for (int cz = centerChunkZ - radiusChunks; cz <= centerChunkZ + radiusChunks; cz++) {
            for (int cx = centerChunkX - radiusChunks; cx <= centerChunkX + radiusChunks; cx++) {
                coords.add(new int[] { cx, cz });
            }
        }
        coords.sort((a, b) -> {
            int da = (a[0] - centerChunkX) * (a[0] - centerChunkX) + (a[1] - centerChunkZ) * (a[1] - centerChunkZ);
            int db = (b[0] - centerChunkX) * (b[0] - centerChunkX) + (b[1] - centerChunkZ) * (b[1] - centerChunkZ);
            return Integer.compare(da, db);
        });

        for (int[] cPos : coords) {
            int cx = cPos[0];
            int cz = cPos[1];
                String cacheKey = dimId + ":" + cx + ":" + cz;
                CachedTile cached = tileCache.get(cacheKey);
                LevelChunk hotChunk = level.getChunkSource().getChunkNow(cx, cz);
                CachedTile tile = null;

                if (hotChunk != null) {
                    if (cached != null && !cached.onDisk && (nowMs - cached.sampledAtMs) < HOT_TILE_TTL_MS) {
                        tile = cached;
                    } else {
                        tile = sampleChunkTerrain(level, hotChunk, cx, cz, false, nowMs);
                        tileCache.put(cacheKey, tile);
                    }
                } else {
                    if (cached != null && (nowMs - cached.sampledAtMs) < DISK_TILE_TTL_MS) {
                        tile = cached;
                    } else if (knownOnDisk != null) {
                        ChunkPos cp = new ChunkPos(cx, cz);
                        boolean existsOnDisk = knownOnDisk.contains(cp);
                        if (existsOnDisk) {
                            try {
                                LevelChunk loaded = level.getChunk(cx, cz);
                                tile = sampleChunkTerrain(level, loaded, cx, cz, true, nowMs);
                                tileCache.put(cacheKey, tile);
                            } catch (Throwable ignored) {}
                        } else {
                            tile = new CachedTile(null, VOID_COLOR, false, true, nowMs);
                            tileCache.put(cacheKey, tile);
                        }
                    } else if (diskReadsLeft > 0) {
                        diskReadsLeft--;
                        boolean existsOnDisk = false;
                        try {
                            var readOpt = level.getChunkSource().chunkMap.read(new ChunkPos(cx, cz)).join();
                            existsOnDisk = readOpt != null && readOpt.isPresent();
                        } catch (Throwable ignored) {}
                        if (existsOnDisk) {
                            try {
                                LevelChunk diskChunk = level.getChunk(cx, cz);
                                tile = sampleChunkTerrain(level, diskChunk, cx, cz, true, nowMs);
                            } catch (Throwable ignored) {
                                tile = new CachedTile(null, VOID_COLOR, false, true, nowMs);
                            }
                        } else {
                            tile = new CachedTile(null, VOID_COLOR, false, true, nowMs);
                        }
                        tileCache.put(cacheKey, tile);
                    } else if (cached != null) {
                        tile = cached;
                    }
                }

                JsonObject cell = new JsonObject();
                cell.addProperty("cx", cx);
                cell.addProperty("cz", cz);
                boolean hasTerrain = tile != null && tile.hasTerrain;
                cell.addProperty("loaded", hotChunk != null || hasTerrain);
                if (hotChunk == null && tile != null && tile.onDisk) {
                    cell.addProperty("onDisk", true);
                }
                if (tile != null) {
                    cell.addProperty("avgColor", tile.avgColor);
                    if (tile.terrainB64 != null) {
                        cell.addProperty("terrainB64", tile.terrainB64);
                    }
                }

                if (chunkManager != null) {
                    Object cc = getClaimedChunk(chunkManager, level.dimension(), cx, cz);
                    if (cc != null) {
                        cell.addProperty("claimed", true);
                        Object forced = invokeNoArg(cc, "isForceLoaded");
                        cell.addProperty("forceLoaded", Boolean.TRUE.equals(forced));

                        Object ccTeamData = invokeNoArg(cc, "getTeamData");
                        Object ccTeam = invokeNoArg(ccTeamData, "getTeam");
                        String ownerName = extractOwnerName(ccTeam);
                        if (!ownerName.isEmpty()) {
                            cell.addProperty("ownerName", ownerName);
                        }
                        Integer ownerColor = extractOwnerColor(ccTeam);
                        if (ownerColor != null) {
                            cell.addProperty("ownerColor", ownerColor);
                        }
                        cell.addProperty("isOwnTeam", isSameTeam(teamData, ccTeamData));
                    }
                }

                chunksArr.add(cell);
        }

        out.add("chunks", chunksArr);
        return out;
    }

    private Method findChunkActionMethod(Object teamData, String methodName, Class<?> cdpCls, int paramCount) {
        Class<?>[] candidates;
        try {
            candidates = new Class<?>[] {
                Class.forName("dev.ftb.mods.ftbchunks.api.ChunkTeamData"),
                teamData.getClass()
            };
        } catch (ClassNotFoundException ignored) {
            candidates = new Class<?>[] { teamData.getClass() };
        }
        for (Class<?> cls : candidates) {
            for (Method m : cls.getMethods()) {
                if (!m.getName().equals(methodName) || m.getParameterCount() != paramCount) continue;
                Class<?>[] p = m.getParameterTypes();
                if (!p[0].isAssignableFrom(CommandSourceStack.class) || !p[1].isAssignableFrom(cdpCls)) continue;
                if (p[2] != boolean.class && p[2] != Boolean.class) continue;
                if (paramCount == 4 && p[3] != boolean.class && p[3] != Boolean.class) continue;
                try {
                    m.setAccessible(true);
                } catch (Throwable ignored) {}
                return m;
            }
        }
        return null;
    }

    private Object invokeChunkAction(Object teamData, String methodName, CommandSourceStack source, Object cdp, boolean preferForceAdmin) throws Exception {
        Class<?> cdpCls = cdp.getClass();
        if (preferForceAdmin) {
            Method m4 = findChunkActionMethod(teamData, methodName, cdpCls, 4);
            if (m4 != null) {
                return m4.invoke(teamData, source, cdp, false, true);
            }
        }
        Method m3 = findChunkActionMethod(teamData, methodName, cdpCls, 3);
        if (m3 != null) {
            return m3.invoke(teamData, source, cdp, false);
        }
        Method m4Fallback = findChunkActionMethod(teamData, methodName, cdpCls, 4);
        if (m4Fallback != null) {
            return m4Fallback.invoke(teamData, source, cdp, false, preferForceAdmin);
        }
        throw new NoSuchMethodException("FTB Chunks 缺少 " + methodName + " 方法");
    }

    private static Throwable unwrapCause(Throwable t) {
        Throwable cur = t;
        while (cur instanceof java.lang.reflect.InvocationTargetException ite && ite.getCause() != null) {
            cur = ite.getCause();
        }
        return cur;
    }

    private static boolean readClaimSuccess(Object result) {
        if (result == null) return false;
        Object ok = invokeNoArg(result, "isSuccess");
        return Boolean.TRUE.equals(ok);
    }

    private static String localizeProblemId(String id) {
        if (id == null) return null;
        String lower = id.toLowerCase();
        if (lower.contains("already_claimed")) return "该区块已被其他队伍圈地";
        if (lower.contains("not_enough_power") || lower.contains("too_many_claims")) return "圈地数量已达上限";
        if (lower.contains("dimension_forbidden")) return "该维度禁止圈地";
        if (lower.contains("not_owner")) return "该区块不属于你的队伍";
        if (lower.contains("not_claimed")) return "请先圈地后再强加载";
        if (lower.contains("already_loaded")) return "该区块已处于强加载状态";
        if (lower.contains("not_loaded")) return "该区块未强加载";
        if (lower.contains("not_enough_force") || lower.contains("too_many_force")) return "强加载数量已达上限";
        return null;
    }

    private static String readClaimMessage(Object result, String fallback) {
        if (result == null) return fallback;
        Object rid = invokeNoArg(result, "getResultId");
        if (rid instanceof String s) {
            String zh = localizeProblemId(s);
            if (zh != null) return zh;
        }
        Object msgObj = invokeNoArg(result, "getMessage");
        if (msgObj instanceof Component comp) {
            String s = comp.getString();
            if (s != null && !s.isBlank()) return s;
        } else if (msgObj != null) {
            String s = msgObj.toString();
            if (!s.isBlank()) return s;
        }
        return fallback;
    }

    private JsonObject buildActionResponse(boolean ok, String message, JsonObject params, ServerLevel level, double centerX, double centerZ) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", ok);
        out.addProperty("message", message != null ? message : "");
        out.add("map", getChunksMapJson(params, level, centerX, centerZ));
        return out;
    }

    public JsonObject claimChunkAction(JsonObject params, ServerLevel level, double centerX, double centerZ) {
        UUID activeUuid = playerService.getActiveUuid();
        if (!playerService.isLoggedIn() || activeUuid == null) {
            throw new IllegalStateException("请先登录游戏账号后再圈地或强加载区块");
        }
        if (!isAvailable()) {
            return buildActionResponse(false, "FTB Chunks 未加载", params, level, centerX, centerZ);
        }

        int cx = params.get("cx").getAsInt();
        int cz = params.get("cz").getAsInt();
        String action = params.has("action") && !params.get("action").isJsonNull()
            ? params.get("action").getAsString()
            : "";

        try {
            ServerPlayer realOnline = server.getPlayerList().getPlayer(activeUuid);
            boolean useAdminSource = (realOnline == null);
            CommandSourceStack source = useAdminSource
                ? server.createCommandSourceStack().withLevel(level).withPermission(4)
                : realOnline.createCommandSourceStack().withLevel(level);

            Object chunkManager = getChunkManager();
            Object teamData = resolveTeamData(chunkManager, activeUuid);
            if (chunkManager == null || teamData == null) {
                return buildActionResponse(false, "无法获取 FTB 队伍数据", params, level, centerX, centerZ);
            }

            Object cdp = createChunkDimPos(level.dimension(), cx, cz);
            Class<?> cdpCls = cdp.getClass();
            Object existingChunk = chunkManager.getClass().getMethod("getChunk", cdpCls).invoke(chunkManager, cdp);
            if (existingChunk != null && ("unclaim".equals(action) || "forceLoad".equals(action) || "unforceLoad".equals(action))) {
                String deny = checkBlockModifyPermission(level, new BlockPos((cx << 4) + 8, 64, (cz << 4) + 8), true);
                if (deny != null) {
                    return buildActionResponse(false, deny, params, level, centerX, centerZ);
                }
            }
            Object result;

            switch (action) {
                case "claim" -> result = invokeChunkAction(teamData, "claim", source, cdp, false);
                case "unclaim" -> result = invokeChunkAction(teamData, "unclaim", source, cdp, useAdminSource);
                case "forceLoad" -> {
                    Object existing = chunkManager.getClass().getMethod("getChunk", cdpCls).invoke(chunkManager, cdp);
                    if (existing == null) {
                        Object claimRes = invokeChunkAction(teamData, "claim", source, cdp, false);
                        if (!readClaimSuccess(claimRes)) {
                            return buildActionResponse(false, readClaimMessage(claimRes, "区块圈地失败，无法强加载"), params, level, centerX, centerZ);
                        }
                    }
                    result = invokeChunkAction(teamData, "forceLoad", source, cdp, useAdminSource);
                }
                case "unforceLoad" -> {
                    try {
                        result = invokeChunkAction(teamData, "unForceLoad", source, cdp, useAdminSource);
                    } catch (NoSuchMethodException ignored) {
                        result = invokeChunkAction(teamData, "unforceLoad", source, cdp, useAdminSource);
                    }
                }
                default -> {
                    return buildActionResponse(false, "未知区块操作: " + action, params, level, centerX, centerZ);
                }
            }

            boolean ok = readClaimSuccess(result);
            String msg = readClaimMessage(result, ok ? "操作成功" : "操作失败");
            return buildActionResponse(ok, msg, params, level, centerX, centerZ);
        } catch (Throwable t) {
            Throwable cause = unwrapCause(t);
            String errMsg = cause.getMessage() != null && !cause.getMessage().isBlank()
                ? cause.getMessage()
                : cause.getClass().getSimpleName();
            WebModpacksBridgeMod.LOGGER.warn("[FtbChunksBridge] chunk action {} ({},{}) failed: {}", action, cx, cz, errMsg, cause);
            return buildActionResponse(false, "区块操作失败: " + errMsg, params, level, centerX, centerZ);
        }
    }
}
