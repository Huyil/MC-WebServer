package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.mojang.authlib.GameProfile;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.PlayerContextService;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.neoforged.fml.ModList;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Soft-dependency reflection bridge for FTB Teams (MC 1.21.1 / NeoForge 2101.1.10).
 * Supports listing teams/players, creating party teams, invites, join/leave, kick,
 * promote/demote, ownership transfer, allies, disband, and FTB Chunks protection settings.
 */
public class FtbTeamsBridgeAdapter {
    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private final FtbChunksBridgeAdapter chunksAdapter;

    public FtbTeamsBridgeAdapter(
        MinecraftServer server,
        BridgeConfig config,
        PlayerContextService playerService,
        FtbChunksBridgeAdapter chunksAdapter
    ) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
        this.chunksAdapter = chunksAdapter;
    }

    public boolean isAvailable() {
        return ModList.get().isLoaded("ftbteams");
    }

    private Object getTeamManager() {
        if (!isAvailable()) return null;
        try {
            Class<?> apiCls = Class.forName("dev.ftb.mods.ftbteams.api.FTBTeamsAPI");
            Object api = apiCls.getMethod("api").invoke(null);
            if (api == null) return null;
            return api.getClass().getMethod("getManager").invoke(api);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FtbTeamsBridge] Failed to resolve TeamManager: {}", t.getMessage());
            return null;
        }
    }

    private static Object invokeNoArg(Object target, String name) {
        if (target == null) return null;
        try {
            return target.getClass().getMethod(name).invoke(target);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static String teamTypeOf(Object team) {
        if (Boolean.TRUE.equals(invokeNoArg(team, "isPartyTeam"))) return "party";
        if (Boolean.TRUE.equals(invokeNoArg(team, "isServerTeam"))) return "server";
        return "player";
    }

    private static int extractColorRgb(Object team) {
        Object colorObj = invokeNoArg(team, "getColor");
        if (colorObj instanceof Number n) return n.intValue() & 0xFFFFFF;
        Object rgb = invokeNoArg(colorObj, "rgb");
        if (rgb instanceof Number n) return n.intValue() & 0xFFFFFF;
        return 0x3b82f6;
    }

    private static String formatHex(int rgb) {
        return String.format("#%06x", rgb & 0xFFFFFF);
    }

    private static Object parseColor4I(String hex) {
        try {
            Class<?> c4i = Class.forName("dev.ftb.mods.ftblibrary.icon.Color4I");
            if (hex != null && !hex.isBlank()) {
                String clean = hex.trim();
                if (!clean.startsWith("#")) clean = "#" + clean;
                if (clean.length() == 7) {
                    int rgb = Integer.parseInt(clean.substring(1), 16);
                    return c4i.getMethod("rgb", int.class, int.class, int.class)
                        .invoke(null, (rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
                }
                return c4i.getMethod("fromString", String.class).invoke(null, clean);
            }
            return c4i.getMethod("rgb", int.class, int.class, int.class).invoke(null, 59, 130, 246);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private String resolvePlayerName(Object manager, UUID uuid) {
        if (uuid == null) return "";
        ServerPlayer online = server.getPlayerList().getPlayer(uuid);
        if (online != null) return online.getGameProfile().getName();
        try {
            Object comp = manager.getClass().getMethod("getPlayerName", UUID.class).invoke(manager, uuid);
            if (comp instanceof Component c) {
                String s = c.getString();
                if (s != null && !s.isBlank()) return s;
            }
        } catch (Throwable ignored) {}
        try {
            var cache = server.getProfileCache();
            if (cache != null) {
                Optional<GameProfile> opt = cache.get(uuid);
                if (opt.isPresent()) return opt.get().getName();
            }
        } catch (Throwable ignored) {}
        return uuid.toString().substring(0, 8);
    }

    private GameProfile resolveProfileByParam(Object manager, JsonObject params) {
        if (params.has("targetUuid") && !params.get("targetUuid").isJsonNull()) {
            try {
                UUID u = UUID.fromString(params.get("targetUuid").getAsString().trim());
                return new GameProfile(u, resolvePlayerName(manager, u));
            } catch (Throwable ignored) {}
        }
        String name = params.has("targetName") && !params.get("targetName").isJsonNull()
            ? params.get("targetName").getAsString().trim()
            : "";
        if (name.isEmpty()) return null;

        ServerPlayer online = server.getPlayerList().getPlayerByName(name);
        if (online != null) return online.getGameProfile();

        try {
            var cache = server.getProfileCache();
            if (cache != null) {
                Optional<GameProfile> opt = cache.get(name);
                if (opt.isPresent()) return opt.get();
            }
        } catch (Throwable ignored) {}

        // Search FTB known player teams
        try {
            Object known = manager.getClass().getMethod("getKnownPlayerTeams").invoke(manager);
            if (known instanceof Map<?, ?> map) {
                for (Map.Entry<?, ?> e : map.entrySet()) {
                    if (!(e.getKey() instanceof UUID u)) continue;
                    String pName = resolvePlayerName(manager, u);
                    if (pName.equalsIgnoreCase(name)) {
                        return new GameProfile(u, pName);
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private Object getPropertyField(String className, String fieldName) {
        try {
            Class<?> cls = Class.forName(className);
            Field f = cls.getField(fieldName);
            return f.get(null);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private boolean getBoolProperty(Object team, String className, String fieldName, boolean fallback) {
        Object prop = getPropertyField(className, fieldName);
        if (prop == null) return fallback;
        try {
            for (Method m : team.getClass().getMethods()) {
                if (m.getName().equals("getProperty") && m.getParameterCount() == 1) {
                    Object val = m.invoke(team, prop);
                    if (val instanceof Boolean b) return b;
                }
            }
        } catch (Throwable ignored) {}
        return fallback;
    }

    private void setTeamProperty(Object team, String className, String fieldName, Object value) {
        if (value == null) return;
        Object prop = getPropertyField(className, fieldName);
        if (prop == null) return;
        try {
            for (Method m : team.getClass().getMethods()) {
                if (m.getName().equals("setProperty") && m.getParameterCount() == 2) {
                    m.invoke(team, prop, value);
                    return;
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FtbTeamsBridge] setProperty {} failed: {}", fieldName, t.getMessage());
        }
    }

    private Object getTeamRankEnum(String rankName) {
        try {
            Class<?> rankCls = Class.forName("dev.ftb.mods.ftbteams.api.TeamRank");
            for (Object c : rankCls.getEnumConstants()) {
                if (c.toString().equalsIgnoreCase(rankName)) return c;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    @SuppressWarnings("unchecked")
    private Map<UUID, Object> getPlayersByRank(Object team, String rankName) {
        Map<UUID, Object> out = new LinkedHashMap<>();
        Object rankEnum = getTeamRankEnum(rankName);
        if (rankEnum == null) return out;
        try {
            for (Method m : team.getClass().getMethods()) {
                if (m.getName().equals("getPlayersByRank") && m.getParameterCount() == 1) {
                    Object res = m.invoke(team, rankEnum);
                    if (res instanceof Map<?, ?> map) {
                        for (Map.Entry<?, ?> e : map.entrySet()) {
                            if (e.getKey() instanceof UUID u) out.put(u, e.getValue());
                        }
                    }
                    break;
                }
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private void syncAndSave(Object manager, Object... teams) {
        try {
            if (teams != null && teams.length > 0) {
                Class<?> teamArrCls = Class.forName("[Ldev.ftb.mods.ftbteams.api.Team;");
                Object arr = java.lang.reflect.Array.newInstance(
                    Class.forName("dev.ftb.mods.ftbteams.api.Team"), teams.length);
                for (int i = 0; i < teams.length; i++) {
                    if (teams[i] != null) {
                        invokeNoArg(teams[i], "markDirty");
                        java.lang.reflect.Array.set(arr, i, teams[i]);
                    }
                }
                Method sync = manager.getClass().getMethod("syncToAll", teamArrCls);
                sync.invoke(manager, arr);
            }
        } catch (Throwable ignored) {}
        try {
            manager.getClass().getMethod("saveNow").invoke(manager);
        } catch (Throwable ignored) {}
    }

    private void invokeAddMember(Object team, UUID uuid, String rankName) throws Exception {
        Object rankEnum = getTeamRankEnum(rankName);
        if (rankEnum == null) throw new IllegalStateException("TeamRank not found: " + rankName);
        Class<?> rankCls = Class.forName("dev.ftb.mods.ftbteams.api.TeamRank");
        Method m = team.getClass().getMethod("addMember", UUID.class, rankCls);
        m.invoke(team, uuid, rankEnum);
    }

    private void invokeRemoveMember(Object team, UUID uuid) throws Exception {
        Method m = team.getClass().getMethod("removeMember", UUID.class);
        m.invoke(team, uuid);
    }

    private static Throwable unwrap(Throwable t) {
        Throwable cur = t;
        while (cur instanceof InvocationTargetException ite && ite.getCause() != null) {
            cur = ite.getCause();
        }
        return cur;
    }

    public JsonObject getTeamsStateJson() {
        boolean available = isAvailable();
        boolean loggedIn = playerService.isLoggedIn();
        UUID activeUuid = loggedIn ? playerService.getActiveUuid() : null;

        JsonObject out = new JsonObject();
        out.addProperty("available", available);
        out.addProperty("loggedIn", loggedIn);
        if (loggedIn && activeUuid != null) {
            out.addProperty("playerUuid", activeUuid.toString());
            out.addProperty("playerName", playerService.getActiveName() != null ? playerService.getActiveName() : "");
        }

        Object manager = available ? getTeamManager() : null;
        if (manager == null) {
            out.add("team", JsonNull.INSTANCE);
            out.add("allTeams", new JsonArray());
            out.add("knownPlayers", new JsonArray());
            return out;
        }

        // Active team detail
        Object activeTeam = null;
        if (loggedIn && activeUuid != null) {
            try {
                @SuppressWarnings("unchecked")
                Optional<Object> opt = (Optional<Object>) manager.getClass()
                    .getMethod("getTeamForPlayerID", UUID.class)
                    .invoke(manager, activeUuid);
                if (opt != null && opt.isPresent()) activeTeam = opt.get();
            } catch (Throwable ignored) {}
            if (activeTeam == null) {
                try {
                    @SuppressWarnings("unchecked")
                    Optional<Object> opt = (Optional<Object>) manager.getClass()
                        .getMethod("getPlayerTeamForPlayerID", UUID.class)
                        .invoke(manager, activeUuid);
                    if (opt != null && opt.isPresent()) activeTeam = opt.get();
                } catch (Throwable ignored) {}
            }
        }

        if (activeTeam != null) {
            JsonObject td = new JsonObject();
            String type = teamTypeOf(activeTeam);
            UUID tid = (UUID) invokeNoArg(activeTeam, "getId");
            UUID ownerId = (UUID) invokeNoArg(activeTeam, "getOwner");
            Object rankObj = null;
            try {
                rankObj = activeTeam.getClass().getMethod("getRankForPlayer", UUID.class).invoke(activeTeam, activeUuid);
            } catch (Throwable ignored) {}
            String myRank = rankObj != null ? rankObj.toString().toLowerCase() : "none";
            boolean isOwner = ownerId != null && ownerId.equals(activeUuid);
            boolean isOfficer = isOwner || "officer".equals(myRank);

            td.addProperty("id", tid != null ? tid.toString() : "");
            td.addProperty("shortName", String.valueOf(invokeNoArg(activeTeam, "getShortName")));
            td.addProperty("type", type);
            Object disp = invokeNoArg(activeTeam, "getDisplayName");
            Object desc = invokeNoArg(activeTeam, "getDescription");
            td.addProperty("displayName", disp != null ? disp.toString() : "");
            td.addProperty("description", desc != null ? desc.toString() : "");
            td.addProperty("color", formatHex(extractColorRgb(activeTeam)));
            td.addProperty("freeToJoin", Boolean.TRUE.equals(invokeNoArg(activeTeam, "isFreeToJoin")));
            if (ownerId != null) td.addProperty("ownerUuid", ownerId.toString());
            else td.add("ownerUuid", JsonNull.INSTANCE);
            td.addProperty("ownerName", ownerId != null ? resolvePlayerName(manager, ownerId) : "");
            td.addProperty("myRank", myRank);
            td.addProperty("isOwner", isOwner);
            td.addProperty("isOfficer", isOfficer);

            // Members (OWNER, OFFICER, MEMBER)
            JsonArray membersArr = new JsonArray();
            Map<UUID, String> seenMembers = new LinkedHashMap<>();
            for (String r : List.of("OWNER", "OFFICER", "MEMBER")) {
                for (UUID u : getPlayersByRank(activeTeam, r).keySet()) {
                    seenMembers.putIfAbsent(u, r.toLowerCase());
                }
            }
            if (ownerId != null && !seenMembers.containsKey(ownerId)) {
                seenMembers.put(ownerId, "owner");
            }
            if (seenMembers.isEmpty() && activeUuid != null && "player".equals(type)) {
                seenMembers.put(activeUuid, "owner");
            }
            for (Map.Entry<UUID, String> e : seenMembers.entrySet()) {
                JsonObject m = new JsonObject();
                m.addProperty("uuid", e.getKey().toString());
                m.addProperty("name", resolvePlayerName(manager, e.getKey()));
                m.addProperty("rank", e.getValue());
                m.addProperty("online", server.getPlayerList().getPlayer(e.getKey()) != null);
                membersArr.add(m);
            }
            td.add("members", membersArr);

            JsonArray alliesArr = new JsonArray();
            for (UUID u : getPlayersByRank(activeTeam, "ALLY").keySet()) {
                JsonObject a = new JsonObject();
                a.addProperty("uuid", u.toString());
                a.addProperty("name", resolvePlayerName(manager, u));
                alliesArr.add(a);
            }
            td.add("allies", alliesArr);

            JsonArray invitedArr = new JsonArray();
            for (UUID u : getPlayersByRank(activeTeam, "INVITED").keySet()) {
                JsonObject iv = new JsonObject();
                iv.addProperty("uuid", u.toString());
                iv.addProperty("name", resolvePlayerName(manager, u));
                invitedArr.add(iv);
            }
            td.add("invited", invitedArr);

            JsonObject cs = new JsonObject();
            String propsCls = "dev.ftb.mods.ftbchunks.api.FTBChunksProperties";
            cs.addProperty("allowAllFakePlayers", getBoolProperty(activeTeam, propsCls, "ALLOW_ALL_FAKE_PLAYERS", false));
            cs.addProperty("allowExplosions", getBoolProperty(activeTeam, propsCls, "ALLOW_EXPLOSIONS", false));
            cs.addProperty("allowMobGriefing", getBoolProperty(activeTeam, propsCls, "ALLOW_MOB_GRIEFING", true));
            cs.addProperty("allowPvp", getBoolProperty(activeTeam, propsCls, "ALLOW_PVP", true));
            td.add("chunkSettings", cs);

            int[] quota = chunksAdapter.readTeamQuota(activeTeam);
            td.addProperty("claimedCount", quota[0]);
            td.addProperty("maxClaimChunks", quota[1]);
            td.addProperty("forceLoadedCount", quota[2]);
            td.addProperty("maxForceLoadChunks", quota[3]);

            out.add("team", td);
        } else {
            out.add("team", JsonNull.INSTANCE);
        }

        // All party & server teams
        JsonArray allTeamsArr = new JsonArray();
        try {
            Object teamsObj = manager.getClass().getMethod("getTeams").invoke(manager);
            if (teamsObj instanceof Collection<?> col) {
                for (Object t : col) {
                    String type = teamTypeOf(t);
                    if ("player".equals(type)) continue;
                    UUID tid = (UUID) invokeNoArg(t, "getId");
                    JsonObject ts = new JsonObject();
                    ts.addProperty("id", tid != null ? tid.toString() : "");
                    ts.addProperty("shortName", String.valueOf(invokeNoArg(t, "getShortName")));
                    Object disp = invokeNoArg(t, "getDisplayName");
                    ts.addProperty("displayName", disp != null ? disp.toString() : "");
                    ts.addProperty("color", formatHex(extractColorRgb(t)));
                    ts.addProperty("type", type);
                    Object members = invokeNoArg(t, "getMembers");
                    ts.addProperty("memberCount", members instanceof Collection<?> mc ? mc.size() : 0);
                    ts.addProperty("freeToJoin", Boolean.TRUE.equals(invokeNoArg(t, "isFreeToJoin")));
                    boolean invitedSelf = false;
                    if (activeUuid != null) {
                        try {
                            invitedSelf = Boolean.TRUE.equals(
                                t.getClass().getMethod("isInvited", UUID.class).invoke(t, activeUuid));
                        } catch (Throwable ignored) {}
                    }
                    ts.addProperty("invitedSelf", invitedSelf);
                    allTeamsArr.add(ts);
                }
            }
        } catch (Throwable ignored) {}
        out.add("allTeams", allTeamsArr);

        // Known players
        JsonArray playersArr = new JsonArray();
        Map<UUID, String> knownMap = new LinkedHashMap<>();
        for (ServerPlayer sp : server.getPlayerList().getPlayers()) {
            knownMap.put(sp.getUUID(), sp.getGameProfile().getName());
        }
        try {
            Object kp = manager.getClass().getMethod("getKnownPlayerTeams").invoke(manager);
            if (kp instanceof Map<?, ?> map) {
                for (Object k : map.keySet()) {
                    if (k instanceof UUID u && !knownMap.containsKey(u)) {
                        knownMap.put(u, resolvePlayerName(manager, u));
                    }
                }
            }
        } catch (Throwable ignored) {}
        for (Map.Entry<UUID, String> e : knownMap.entrySet()) {
            JsonObject p = new JsonObject();
            p.addProperty("uuid", e.getKey().toString());
            p.addProperty("name", e.getValue());
            p.addProperty("online", server.getPlayerList().getPlayer(e.getKey()) != null);
            playersArr.add(p);
        }
        out.add("knownPlayers", playersArr);
        return out;
    }

    private JsonObject buildActionResult(boolean ok, String message, JsonObject params, ServerLevel level, double centerX, double centerZ) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", ok);
        out.addProperty("message", message != null ? message : "");
        out.add("teams", getTeamsStateJson());
        out.add("map", chunksAdapter.getChunksMapJson(params, level, centerX, centerZ));
        return out;
    }

    public JsonObject createPartyTeam(JsonObject params, ServerLevel level, double centerX, double centerZ) {
        UUID activeUuid = playerService.getActiveUuid();
        if (!playerService.isLoggedIn() || activeUuid == null) {
            throw new IllegalStateException("请先登录游戏账号后再创建 FTB 队伍");
        }
        Object manager = getTeamManager();
        if (manager == null) {
            return buildActionResult(false, "FTB Teams 未加载", params, level, centerX, centerZ);
        }
        String displayName = params.has("displayName") && !params.get("displayName").isJsonNull()
            ? params.get("displayName").getAsString().trim()
            : "";
        if (displayName.isEmpty()) {
            return buildActionResult(false, "队伍名称不能为空", params, level, centerX, centerZ);
        }
        if (displayName.length() > 32) displayName = displayName.substring(0, 32);
        String description = params.has("description") && !params.get("description").isJsonNull()
            ? params.get("description").getAsString().trim()
            : "";
        String colorHex = params.has("color") && !params.get("color").isJsonNull()
            ? params.get("color").getAsString().trim()
            : "#3b82f6";

        try {
            ServerPlayer realOnline = server.getPlayerList().getPlayer(activeUuid);
            Object color4I = parseColor4I(colorHex);
            Class<?> c4iCls = Class.forName("dev.ftb.mods.ftblibrary.icon.Color4I");
            Method createM = manager.getClass().getMethod(
                "createParty", UUID.class, ServerPlayer.class, String.class, String.class, c4iCls);
            Object created = createM.invoke(manager, activeUuid, realOnline, displayName, description, color4I);
            syncAndSave(manager, created);
            return buildActionResult(true, "已创建队伍「" + displayName + "」", params, level, centerX, centerZ);
        } catch (Throwable t) {
            Throwable cause = unwrap(t);
            String msg = cause.getMessage() != null && !cause.getMessage().isBlank() ? cause.getMessage() : cause.getClass().getSimpleName();
            if (msg.toLowerCase().contains("already in a party")) msg = "你已经在一个组队中，请先退出当前队伍";
            WebModpacksBridgeMod.LOGGER.warn("[FtbTeamsBridge] createParty failed: {}", msg, cause);
            return buildActionResult(false, "创建队伍失败: " + msg, params, level, centerX, centerZ);
        }
    }

    public JsonObject teamAction(JsonObject params, ServerLevel level, double centerX, double centerZ) {
        UUID activeUuid = playerService.getActiveUuid();
        if (!playerService.isLoggedIn() || activeUuid == null) {
            throw new IllegalStateException("请先登录游戏账号后再管理 FTB 队伍");
        }
        Object manager = getTeamManager();
        if (manager == null) {
            return buildActionResult(false, "FTB Teams 未加载", params, level, centerX, centerZ);
        }
        String action = params.has("action") && !params.get("action").isJsonNull()
            ? params.get("action").getAsString()
            : "";

        try {
            @SuppressWarnings("unchecked")
            Optional<Object> teamOpt = (Optional<Object>) manager.getClass()
                .getMethod("getTeamForPlayerID", UUID.class)
                .invoke(manager, activeUuid);
            Object team = (teamOpt != null && teamOpt.isPresent()) ? teamOpt.get() : null;
            if (team == null) {
                return buildActionResult(false, "未找到你的队伍数据", params, level, centerX, centerZ);
            }
            String type = teamTypeOf(team);
            boolean isParty = "party".equals(type);
            UUID ownerId = (UUID) invokeNoArg(team, "getOwner");
            boolean isOwner = ownerId != null && ownerId.equals(activeUuid);
            boolean isOfficer = isOwner || Boolean.TRUE.equals(
                team.getClass().getMethod("isOfficerOrBetter", UUID.class).invoke(team, activeUuid));

            CommandSourceStack adminSource = server.createCommandSourceStack().withLevel(level).withPermission(4);
            ServerPlayer realOnline = server.getPlayerList().getPlayer(activeUuid);

            switch (action) {
                case "updateSettings" -> {
                    if (!isOfficer && !"player".equals(type)) {
                        return buildActionResult(false, "需要队长或管理员权限", params, level, centerX, centerZ);
                    }
                    String tProps = "dev.ftb.mods.ftbteams.api.property.TeamProperties";
                    String cProps = "dev.ftb.mods.ftbchunks.api.FTBChunksProperties";
                    if (params.has("displayName") && !params.get("displayName").isJsonNull()) {
                        String dn = params.get("displayName").getAsString().trim();
                        if (!dn.isEmpty()) setTeamProperty(team, tProps, "DISPLAY_NAME", dn.length() > 32 ? dn.substring(0, 32) : dn);
                    }
                    if (params.has("description") && !params.get("description").isJsonNull()) {
                        setTeamProperty(team, tProps, "DESCRIPTION", params.get("description").getAsString().trim());
                    }
                    if (params.has("color") && !params.get("color").isJsonNull()) {
                        Object c4 = parseColor4I(params.get("color").getAsString());
                        if (c4 != null) setTeamProperty(team, tProps, "COLOR", c4);
                    }
                    if (params.has("freeToJoin") && !params.get("freeToJoin").isJsonNull()) {
                        setTeamProperty(team, tProps, "FREE_TO_JOIN", params.get("freeToJoin").getAsBoolean());
                    }
                    if (params.has("allowAllFakePlayers") && !params.get("allowAllFakePlayers").isJsonNull()) {
                        setTeamProperty(team, cProps, "ALLOW_ALL_FAKE_PLAYERS", params.get("allowAllFakePlayers").getAsBoolean());
                    }
                    if (params.has("allowExplosions") && !params.get("allowExplosions").isJsonNull()) {
                        setTeamProperty(team, cProps, "ALLOW_EXPLOSIONS", params.get("allowExplosions").getAsBoolean());
                    }
                    if (params.has("allowMobGriefing") && !params.get("allowMobGriefing").isJsonNull()) {
                        setTeamProperty(team, cProps, "ALLOW_MOB_GRIEFING", params.get("allowMobGriefing").getAsBoolean());
                    }
                    if (params.has("allowPvp") && !params.get("allowPvp").isJsonNull()) {
                        setTeamProperty(team, cProps, "ALLOW_PVP", params.get("allowPvp").getAsBoolean());
                    }
                    syncAndSave(manager, team);
                    return buildActionResult(true, "队伍设置已保存", params, level, centerX, centerZ);
                }

                case "invite" -> {
                    if (!isParty || !isOfficer) {
                        return buildActionResult(false, "需要组队队长或管理员权限才能邀请", params, level, centerX, centerZ);
                    }
                    GameProfile target = resolveProfileByParam(manager, params);
                    if (target == null) return buildActionResult(false, "未找到该玩家", params, level, centerX, centerZ);
                    invokeAddMember(team, target.getId(), "INVITED");
                    syncAndSave(manager, team);
                    return buildActionResult(true, "已邀请 " + target.getName(), params, level, centerX, centerZ);
                }

                case "join" -> {
                    if (isParty) return buildActionResult(false, "请先退出当前组队再加入其他队伍", params, level, centerX, centerZ);
                    String tidStr = params.has("teamId") ? params.get("teamId").getAsString() : "";
                    UUID tid = UUID.fromString(tidStr);
                    @SuppressWarnings("unchecked")
                    Optional<Object> targetOpt = (Optional<Object>) manager.getClass()
                        .getMethod("getTeamByID", UUID.class).invoke(manager, tid);
                    if (targetOpt == null || targetOpt.isEmpty()) {
                        return buildActionResult(false, "目标队伍不存在", params, level, centerX, centerZ);
                    }
                    Object targetTeam = targetOpt.get();
                    if (!"party".equals(teamTypeOf(targetTeam))) {
                        return buildActionResult(false, "只能加入玩家组队", params, level, centerX, centerZ);
                    }
                    boolean free = Boolean.TRUE.equals(invokeNoArg(targetTeam, "isFreeToJoin"));
                    boolean invited = Boolean.TRUE.equals(targetTeam.getClass().getMethod("isInvited", UUID.class).invoke(targetTeam, activeUuid));
                    if (!free && !invited) {
                        return buildActionResult(false, "该队伍未开放自由加入，需要队长邀请", params, level, centerX, centerZ);
                    }
                    invokeAddMember(targetTeam, activeUuid, "MEMBER");
                    Object personalTeam = manager.getClass().getMethod("getPersonalTeamForPlayerID", UUID.class).invoke(manager, activeUuid);
                    if (personalTeam != null) {
                        Class<?> absTeamCls = Class.forName("dev.ftb.mods.ftbteams.data.AbstractTeam");
                        personalTeam.getClass().getMethod("setEffectiveTeam", absTeamCls).invoke(personalTeam, targetTeam);
                    }
                    syncAndSave(manager, personalTeam, targetTeam);
                    return buildActionResult(true, "已加入队伍", params, level, centerX, centerZ);
                }

                case "leave" -> {
                    if (!isParty) return buildActionResult(false, "个人队伍无法退出", params, level, centerX, centerZ);
                    team.getClass().getMethod("leave", UUID.class).invoke(team, activeUuid);
                    syncAndSave(manager, team);
                    return buildActionResult(true, "已退出队伍", params, level, centerX, centerZ);
                }

                case "kick" -> {
                    if (!isParty || !isOfficer) return buildActionResult(false, "需要队长或管理员权限", params, level, centerX, centerZ);
                    GameProfile target = resolveProfileByParam(manager, params);
                    if (target == null) return buildActionResult(false, "未找到该成员", params, level, centerX, centerZ);
                    if (target.getId().equals(ownerId)) return buildActionResult(false, "不能踢出队长", params, level, centerX, centerZ);
                    team.getClass().getMethod("kick", CommandSourceStack.class, Collection.class)
                        .invoke(team, realOnline != null ? realOnline.createCommandSourceStack() : adminSource, List.of(target));
                    syncAndSave(manager, team);
                    return buildActionResult(true, "已踢出 " + target.getName(), params, level, centerX, centerZ);
                }

                case "promote", "demote" -> {
                    if (!isParty || !isOwner) return buildActionResult(false, "只有队长可以升降级成员", params, level, centerX, centerZ);
                    GameProfile target = resolveProfileByParam(manager, params);
                    if (target == null) return buildActionResult(false, "未找到该成员", params, level, centerX, centerZ);
                    if (target.getId().equals(ownerId)) return buildActionResult(false, "不能修改队长职级", params, level, centerX, centerZ);
                    invokeAddMember(team, target.getId(), "promote".equals(action) ? "OFFICER" : "MEMBER");
                    syncAndSave(manager, team);
                    return buildActionResult(true, ("promote".equals(action) ? "已升为管理员：" : "已降为成员：") + target.getName(), params, level, centerX, centerZ);
                }

                case "transferOwner" -> {
                    if (!isParty || !isOwner) return buildActionResult(false, "只有队长可以转让队长", params, level, centerX, centerZ);
                    GameProfile target = resolveProfileByParam(manager, params);
                    if (target == null) return buildActionResult(false, "未找到该成员", params, level, centerX, centerZ);
                    team.getClass().getMethod("transferOwnership", CommandSourceStack.class, GameProfile.class)
                        .invoke(team, realOnline != null ? realOnline.createCommandSourceStack() : adminSource, target);
                    syncAndSave(manager, team);
                    return buildActionResult(true, "已将队长转让给 " + target.getName(), params, level, centerX, centerZ);
                }

                case "addAlly" -> {
                    if (!isOfficer && !"player".equals(type)) return buildActionResult(false, "需要队长或管理员权限", params, level, centerX, centerZ);
                    GameProfile target = resolveProfileByParam(manager, params);
                    if (target == null) return buildActionResult(false, "未找到该玩家", params, level, centerX, centerZ);
                    invokeAddMember(team, target.getId(), "ALLY");
                    syncAndSave(manager, team);
                    return buildActionResult(true, "已添加盟友 " + target.getName(), params, level, centerX, centerZ);
                }

                case "removeAlly" -> {
                    if (!isOfficer && !"player".equals(type)) return buildActionResult(false, "需要队长或管理员权限", params, level, centerX, centerZ);
                    GameProfile target = resolveProfileByParam(manager, params);
                    if (target == null) return buildActionResult(false, "未找到该盟友", params, level, centerX, centerZ);
                    invokeRemoveMember(team, target.getId());
                    syncAndSave(manager, team);
                    return buildActionResult(true, "已移除盟友 " + target.getName(), params, level, centerX, centerZ);
                }

                case "disband" -> {
                    if (!isParty || !isOwner) return buildActionResult(false, "只有队长可以解散队伍", params, level, centerX, centerZ);
                    team.getClass().getMethod("forceDisband", CommandSourceStack.class).invoke(team, adminSource);
                    syncAndSave(manager);
                    return buildActionResult(true, "已解散队伍", params, level, centerX, centerZ);
                }

                default -> {
                    return buildActionResult(false, "未知队伍操作: " + action, params, level, centerX, centerZ);
                }
            }
        } catch (Throwable t) {
            Throwable cause = unwrap(t);
            String msg = cause.getMessage() != null && !cause.getMessage().isBlank() ? cause.getMessage() : cause.getClass().getSimpleName();
            WebModpacksBridgeMod.LOGGER.warn("[FtbTeamsBridge] action {} failed: {}", action, msg, cause);
            return buildActionResult(false, "操作失败: " + msg, params, level, centerX, centerZ);
        }
    }
}
