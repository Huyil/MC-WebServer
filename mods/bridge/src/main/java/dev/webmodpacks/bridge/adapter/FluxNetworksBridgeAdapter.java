package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.PlayerContextService;
import net.minecraft.core.BlockPos;
import net.minecraft.core.GlobalPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.neoforged.fml.ModList;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Collection;
import java.util.UUID;

/**
 * Soft-dependency reflection bridge for Flux Networks 8.0.0 (MC 1.21.1 / NeoForge).
 * Supports device settings, network select/create/edit/delete, statistics/connections,
 * and wireless charging configuration.
 */
public class FluxNetworksBridgeAdapter {
    private static final int MAX_CUSTOM_NAME_LENGTH = 24;
    private static final int MAX_NETWORK_NAME_LENGTH = 24;

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private FtbChunksBridgeAdapter chunksAdapter;

    public FluxNetworksBridgeAdapter(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    public void setChunksAdapter(FtbChunksBridgeAdapter chunksAdapter) {
        this.chunksAdapter = chunksAdapter;
    }

    public boolean isAvailable() {
        return ModList.get().isLoaded("fluxnetworks");
    }

    public boolean isFluxDevice(BlockEntity be) {
        if (be == null || !isAvailable()) return false;
        for (Class<?> c = be.getClass(); c != null && c != Object.class; c = c.getSuperclass()) {
            if (c.getName().equals("sonar.fluxnetworks.common.device.TileFluxDevice")) {
                return true;
            }
        }
        return false;
    }

    private ServerLevel activeLevel() {
        return playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
    }

    private void checkEditPermission(ServerLevel level, BlockPos pos) {
        if (chunksAdapter != null) {
            String deny = chunksAdapter.checkBlockModifyPermission(level, pos, true);
            if (deny != null) throw new SecurityException(deny);
        }
    }

    private BlockEntity requireFluxTile(ServerLevel level, BlockPos pos) {
        BlockEntity be = level.getBlockEntity(pos);
        if (!isFluxDevice(be)) {
            throw new IllegalArgumentException("目标方块不是通量网络设备: (" + pos.getX() + "," + pos.getY() + "," + pos.getZ() + ")");
        }
        return be;
    }

    private Object getNetworkData() throws Exception {
        Class<?> cls = Class.forName("sonar.fluxnetworks.common.connection.FluxNetworkData");
        return cls.getMethod("getInstance").invoke(null);
    }

    @SuppressWarnings("unchecked")
    private Collection<Object> getAllNetworks() {
        try {
            Class<?> cls = Class.forName("sonar.fluxnetworks.common.connection.FluxNetworkData");
            Object res = cls.getMethod("getAllNetworks").invoke(null);
            if (res instanceof Collection<?> col) return (Collection<Object>) col;
        } catch (Throwable ignored) {}
        return java.util.List.of();
    }

    private Object getNetworkById(int id) {
        if (id <= 0) return null;
        try {
            Class<?> cls = Class.forName("sonar.fluxnetworks.common.connection.FluxNetworkData");
            Object net = cls.getMethod("getNetwork", int.class).invoke(null, id);
            if (net != null && Boolean.TRUE.equals(invokeNoArg(net, "isValid"))) {
                return net;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private ServerPlayer resolveFluxOwnerPlayer(ServerLevel level) {
        UUID activeUuid = playerService.isLoggedIn() ? playerService.getActiveUuid() : null;
        if (activeUuid != null) {
            ServerPlayer online = server.getPlayerList().getPlayer(activeUuid);
            if (online != null) return online;
        }
        return playerService.resolvePlayer(level);
    }

    private Object getWirelessData(ServerPlayer targetPlayer) {
        if (targetPlayer == null) return null;
        try {
            Class<?> attachCls = Class.forName("sonar.fluxnetworks.register.DataAttachments");
            Object supplier = attachCls.getField("PLAYER_DATA").get(null);
            Object type = supplier.getClass().getMethod("get").invoke(supplier);
            for (Method m : targetPlayer.getClass().getMethods()) {
                if (m.getName().equals("getData") && m.getParameterCount() == 1) {
                    return m.invoke(targetPlayer, type);
                }
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.debug("[FluxBridge] getWirelessData failed: {}", t.getMessage());
        }
        return null;
    }

    private JsonObject serializeWireless(ServerPlayer targetPlayer) {
        Object data = getWirelessData(targetPlayer);
        if (data == null) return null;
        int mode = readInt(invokeNoArg(data, "getWirelessMode"), 0);
        int netId = readInt(invokeNoArg(data, "getWirelessNetwork"), -1);
        JsonObject out = new JsonObject();
        out.addProperty("mode", mode);
        out.addProperty("networkId", netId);
        out.addProperty("enabled", isWirelessActivated("ENABLE_WIRELESS", mode));
        out.addProperty("mainHand", isWirelessActivated("MAIN_HAND", mode));
        out.addProperty("offHand", isWirelessActivated("OFF_HAND", mode));
        out.addProperty("hotBar", isWirelessActivated("HOT_BAR", mode));
        out.addProperty("armor", isWirelessActivated("ARMOR", mode));
        out.addProperty("curios", isWirelessActivated("CURIOS", mode));
        out.addProperty("inventory", isWirelessActivated("INVENTORY", mode));
        return out;
    }

    private boolean isWirelessActivated(String name, int mode) {
        try {
            Class<?> enumCls = Class.forName("sonar.fluxnetworks.api.network.WirelessType");
            @SuppressWarnings({"unchecked", "rawtypes"})
            Object c = Enum.valueOf((Class<Enum>) enumCls, name);
            Object res = enumCls.getMethod("isActivated", int.class).invoke(c, mode);
            if (res instanceof Boolean b) return b;
            int ord = ((Enum<?>) c).ordinal();
            return (mode & (1 << ord)) != 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private JsonObject serializeNetwork(Object net, Player viewer, boolean includeConnections) {
        int id = readInt(invokeNoArg(net, "getNetworkID"), -1);
        String name = readStr(invokeNoArg(net, "getNetworkName"), "Flux Network #" + id);
        int color = readInt(invokeNoArg(net, "getNetworkColor"), 0x2080ff) & 0xFFFFFF;
        Object secObj = invokeNoArg(net, "getSecurityLevel");
        String security = secObj != null ? secObj.toString() : "PRIVATE";
        UUID ownerUuid = (UUID) invokeNoArg(net, "getOwnerUUID");
        UUID viewerUuid = playerService.isLoggedIn() ? playerService.getActiveUuid() : null;
        boolean isOwner = playerService.isOp() || (ownerUuid != null && viewerUuid != null && ownerUuid.equals(viewerUuid));
        boolean canAccess = isOwner || "PUBLIC".equalsIgnoreCase(security);
        if (!canAccess && viewer != null) {
            try {
                Method canM = net.getClass().getMethod("canPlayerAccess", Player.class);
                canAccess = Boolean.TRUE.equals(canM.invoke(net, viewer));
            } catch (Throwable ignored) {}
        }

        Object stats = invokeNoArg(net, "getStatistics");
        JsonObject statsObj = new JsonObject();
        statsObj.addProperty("plugCount", readIntField(stats, "fluxPlugCount", 0));
        statsObj.addProperty("pointCount", readIntField(stats, "fluxPointCount", 0));
        statsObj.addProperty("storageCount", readIntField(stats, "fluxStorageCount", 0));
        statsObj.addProperty("controllerCount", readIntField(stats, "fluxControllerCount", 0));
        statsObj.addProperty("energyInput", readLongField(stats, "energyInput", 0L));
        statsObj.addProperty("energyOutput", readLongField(stats, "energyOutput", 0L));
        statsObj.addProperty("totalBuffer", readLongField(stats, "totalBuffer", 0L));
        statsObj.addProperty("totalEnergy", readLongField(stats, "totalEnergy", 0L));
        statsObj.addProperty("avgTickMicro", readIntField(stats, "averageTickMicro", 0));
        Object energyChangeObj = readField(stats, "energyChange");
        if (energyChangeObj != null) {
            try {
                Method sizeM = energyChangeObj.getClass().getMethod("size");
                Method getM = energyChangeObj.getClass().getMethod("getLong", int.class);
                int n = ((Number) sizeM.invoke(energyChangeObj)).intValue();
                JsonArray changeArr = new JsonArray();
                for (int i = 0; i < n; i++) {
                    changeArr.add(((Number) getM.invoke(energyChangeObj, i)).longValue());
                }
                statsObj.add("energyChange", changeArr);
            } catch (Throwable ignored) {}
        }

        Collection<?> members = invokeNoArg(net, "getAllMembers") instanceof Collection<?> mc ? mc : java.util.List.of();
        Collection<?> conns = invokeNoArg(net, "getAllConnections") instanceof Collection<?> cc ? cc : java.util.List.of();

        JsonObject out = new JsonObject();
        out.addProperty("id", id);
        out.addProperty("name", name);
        out.addProperty("color", color);
        out.addProperty("security", security);
        if (ownerUuid != null) out.addProperty("ownerUuid", ownerUuid.toString());
        else out.add("ownerUuid", JsonNull.INSTANCE);
        out.addProperty("canAccess", canAccess);
        out.addProperty("isOwner", isOwner);
        out.add("stats", statsObj);
        out.addProperty("memberCount", members.size());
        out.addProperty("connectionCount", conns.size());

        if (includeConnections) {
            JsonArray memberArr = new JsonArray();
            for (Object member : members) {
                if (member == null) continue;
                UUID memberUuid = (UUID) invokeNoArg(member, "getPlayerUUID");
                Object access = invokeNoArg(member, "getAccessLevel");
                JsonObject mObj = new JsonObject();
                if (memberUuid != null) mObj.addProperty("uuid", memberUuid.toString());
                mObj.addProperty("name", readStr(invokeNoArg(member, "getCachedName"), ""));
                mObj.addProperty("access", access != null ? access.toString() : "USER");
                memberArr.add(mObj);
            }
            out.add("members", memberArr);

            JsonArray arr = new JsonArray();
            for (Object dev : conns) {
                if (dev == null) continue;
                GlobalPos gpos = (GlobalPos) invokeNoArg(dev, "getGlobalPos");
                if (gpos == null) continue;
                BlockPos bp = gpos.pos();
                JsonObject cObj = new JsonObject();
                JsonObject pObj = new JsonObject();
                pObj.addProperty("x", bp.getX());
                pObj.addProperty("y", bp.getY());
                pObj.addProperty("z", bp.getZ());
                cObj.add("pos", pObj);
                cObj.addProperty("dimension", gpos.dimension().location().toString());
                Object dt = invokeNoArg(dev, "getDeviceType");
                cObj.addProperty("deviceType", dt != null ? dt.toString() : "POINT");
                cObj.addProperty("customName", readStr(invokeNoArg(dev, "getCustomName"), ""));
                cObj.addProperty("priority", readInt(invokeNoArg(dev, "getRawPriority"), 0));
                cObj.addProperty("limit", readLong(invokeNoArg(dev, "getRawLimit"), 0L));
                cObj.addProperty("buffer", readLong(invokeNoArg(dev, "getTransferBuffer"), 0L));
                cObj.addProperty("change", readLong(invokeNoArg(dev, "getTransferChange"), 0L));
                cObj.addProperty("chunkLoaded", Boolean.TRUE.equals(invokeNoArg(dev, "isChunkLoaded")));
                cObj.addProperty("forcedLoading", Boolean.TRUE.equals(invokeNoArg(dev, "isForcedLoading")));
                arr.add(cObj);
            }
            out.add("connections", arr);
        }
        return out;
    }

    public JsonObject buildDeviceState(ServerLevel level, BlockPos pos) {
        BlockEntity be = requireFluxTile(level, pos);
        BlockState st = level.getBlockState(pos);
        String blockId = BuiltInRegistries.BLOCK.getKey(st.getBlock()).toString();
        ServerPlayer viewer = resolveFluxOwnerPlayer(level);

        int netId = readInt(invokeNoArg(be, "getNetworkID"), -1);
        Object selectedNet = getNetworkById(netId);
        Object dt = invokeNoArg(be, "getDeviceType");
        UUID ownerUuid = (UUID) invokeNoArg(be, "getOwnerUUID");

        JsonObject posObj = new JsonObject();
        posObj.addProperty("x", pos.getX());
        posObj.addProperty("y", pos.getY());
        posObj.addProperty("z", pos.getZ());

        JsonObject out = new JsonObject();
        out.addProperty("available", true);
        out.add("pos", posObj);
        out.addProperty("blockId", blockId);
        out.addProperty("deviceType", dt != null ? dt.toString() : "POINT");
        out.addProperty("customName", readStr(invokeNoArg(be, "getCustomName"), ""));
        out.addProperty("networkId", netId);
        out.addProperty("priority", readInt(invokeNoArg(be, "getRawPriority"), 0));
        out.addProperty("limit", readLong(invokeNoArg(be, "getRawLimit"), 0L));
        out.addProperty("maxLimit", readLong(invokeNoArg(be, "getMaxTransferLimit"), 800_000L));
        out.addProperty("disableLimit", Boolean.TRUE.equals(invokeNoArg(be, "getDisableLimit")));
        out.addProperty("surgeMode", Boolean.TRUE.equals(invokeNoArg(be, "getSurgeMode")));
        out.addProperty("forcedLoading", Boolean.TRUE.equals(invokeNoArg(be, "isForcedLoading")));
        out.addProperty("chunkLoaded", Boolean.TRUE.equals(invokeNoArg(be, "isChunkLoaded")));
        out.addProperty("buffer", readLong(invokeNoArg(be, "getTransferBuffer"), 0L));
        out.addProperty("change", readLong(invokeNoArg(be, "getTransferChange"), 0L));
        if (ownerUuid != null) out.addProperty("ownerUuid", ownerUuid.toString());
        else out.add("ownerUuid", JsonNull.INSTANCE);

        if (selectedNet != null) {
            out.add("selectedNetwork", serializeNetwork(selectedNet, viewer, true));
        } else {
            out.add("selectedNetwork", JsonNull.INSTANCE);
        }

        JsonArray nets = new JsonArray();
        for (Object net : getAllNetworks()) {
            if (net == null || !Boolean.TRUE.equals(invokeNoArg(net, "isValid"))) continue;
            nets.add(serializeNetwork(net, viewer, false));
        }
        out.add("networks", nets);

        JsonObject wireless = serializeWireless(viewer);
        if (wireless != null) {
            out.add("wireless", wireless);
        }
        return out;
    }

    public JsonObject getStateRpc(JsonObject params) {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        return buildDeviceState(level, pos);
    }

    public JsonObject configureDevice(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        BlockEntity be = requireFluxTile(level, pos);
        Object handler = invokeNoArg(be, "getTransferHandler");

        if (params.has("customName") && !params.get("customName").isJsonNull()) {
            String nextName = params.get("customName").getAsString().trim();
            if (nextName.length() > MAX_CUSTOM_NAME_LENGTH) nextName = nextName.substring(0, MAX_CUSTOM_NAME_LENGTH);
            Field f = findField(be.getClass(), "mCustomName");
            if (f != null) {
                f.setAccessible(true);
                f.set(be, nextName);
            }
        }
        if (handler != null) {
            if (params.has("priority") && !params.get("priority").isJsonNull()) {
                int p = Math.max(-9999, Math.min(9999, params.get("priority").getAsInt()));
                handler.getClass().getMethod("setPriority", int.class).invoke(handler, p);
            }
            if (params.has("surgeMode") && !params.get("surgeMode").isJsonNull()) {
                boolean sm = params.get("surgeMode").getAsBoolean();
                handler.getClass().getMethod("setSurgeMode", boolean.class).invoke(handler, sm);
            }
            if (params.has("limit") && !params.get("limit").isJsonNull()) {
                long lim = Math.max(0L, params.get("limit").getAsLong());
                handler.getClass().getMethod("setLimit", long.class).invoke(handler, lim);
            }
            if (params.has("disableLimit") && !params.get("disableLimit").isJsonNull()) {
                boolean dl = params.get("disableLimit").getAsBoolean();
                handler.getClass().getMethod("setDisableLimit", boolean.class).invoke(handler, dl);
            }
        }
        if (params.has("forcedLoading") && !params.get("forcedLoading").isJsonNull()) {
            boolean fl = params.get("forcedLoading").getAsBoolean();
            be.getClass().getMethod("setForcedLoading", boolean.class).invoke(be, fl);
        }
        be.setChanged();
        invokeNoArg(be, "sendBlockUpdate");
        return buildDeviceState(level, pos);
    }

    public JsonObject selectNetwork(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        BlockEntity be = requireFluxTile(level, pos);
        ServerPlayer player = resolveFluxOwnerPlayer(level);

        int netId = params.get("networkId").getAsInt();
        if (netId <= 0) {
            invokeNoArg(be, "disconnect");
        } else {
            Object net = getNetworkById(netId);
            if (net == null) {
                throw new IllegalArgumentException("未找到通量网络 #" + netId);
            }
            String password = params.has("password") && !params.get("password").isJsonNull()
                ? params.get("password").getAsString() : "";
            boolean canAccess = playerService.isOp();
            if (!canAccess) {
                try {
                    Method m = net.getClass().getMethod("canPlayerAccess", Player.class, String.class);
                    canAccess = Boolean.TRUE.equals(m.invoke(net, player, password));
                } catch (Throwable ignored) {}
            }
            if (!canAccess) {
                throw new SecurityException("无权限接入该通量网络（密码错误或为私有网络）");
            }
            Method connectM = findMethodByName(be.getClass(), "connect", 1);
            if (connectM != null) {
                connectM.invoke(be, net);
            }
        }
        be.setChanged();
        invokeNoArg(be, "sendBlockUpdate");
        return buildDeviceState(level, pos);
    }

    public JsonObject createNetwork(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        BlockEntity be = requireFluxTile(level, pos);
        ServerPlayer player = resolveFluxOwnerPlayer(level);

        String name = params.has("name") ? params.get("name").getAsString().trim() : "";
        if (name.isEmpty()) throw new IllegalArgumentException("请输入网络名称");
        if (name.length() > MAX_NETWORK_NAME_LENGTH) name = name.substring(0, MAX_NETWORK_NAME_LENGTH);
        int color = params.has("color") ? (params.get("color").getAsInt() & 0xFFFFFF) : 0x2080ff;
        String secStr = params.has("security") ? params.get("security").getAsString().toUpperCase() : "PRIVATE";
        String password = params.has("password") && !params.get("password").isJsonNull()
            ? params.get("password").getAsString() : "";

        Class<?> secCls = Class.forName("sonar.fluxnetworks.api.network.SecurityLevel");
        @SuppressWarnings({"unchecked", "rawtypes"})
        Object sec = Enum.valueOf((Class<Enum>) secCls, secStr);

        Object data = getNetworkData();
        Method createM = data.getClass().getMethod("createNetwork", ServerPlayer.class, String.class, int.class, secCls, String.class);
        Object created = createM.invoke(data, player, name, color, sec, password);
        if (created != null) {
            Method connectM = findMethodByName(be.getClass(), "connect", 1);
            if (connectM != null) connectM.invoke(be, created);
            be.setChanged();
            invokeNoArg(be, "sendBlockUpdate");
        }
        return buildDeviceState(level, pos);
    }

    public JsonObject editNetwork(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        int netId = params.get("networkId").getAsInt();
        Object net = getNetworkById(netId);
        if (net == null) throw new IllegalArgumentException("未找到通量网络 #" + netId);

        UUID ownerUuid = (UUID) invokeNoArg(net, "getOwnerUUID");
        UUID viewerUuid = playerService.isLoggedIn() ? playerService.getActiveUuid() : null;
        if (!playerService.isOp() && (ownerUuid == null || !ownerUuid.equals(viewerUuid))) {
            throw new SecurityException("只有网络拥有者或 OP 可以编辑该网络");
        }

        if (params.has("name") && !params.get("name").isJsonNull()) {
            String name = params.get("name").getAsString().trim();
            if (!name.isEmpty()) {
                if (name.length() > MAX_NETWORK_NAME_LENGTH) name = name.substring(0, MAX_NETWORK_NAME_LENGTH);
                net.getClass().getMethod("setNetworkName", String.class).invoke(net, name);
            }
        }
        if (params.has("color") && !params.get("color").isJsonNull()) {
            int color = params.get("color").getAsInt() & 0xFFFFFF;
            net.getClass().getMethod("setNetworkColor", int.class).invoke(net, color);
        }
        if (params.has("security") && !params.get("security").isJsonNull()) {
            String secStr = params.get("security").getAsString().toUpperCase();
            Class<?> secCls = Class.forName("sonar.fluxnetworks.api.network.SecurityLevel");
            @SuppressWarnings({"unchecked", "rawtypes"})
            Object sec = Enum.valueOf((Class<Enum>) secCls, secStr);
            net.getClass().getMethod("setSecurityLevel", secCls).invoke(net, sec);
        }
        if (params.has("password") && !params.get("password").isJsonNull()) {
            try {
                net.getClass().getMethod("setPassword", String.class).invoke(net, params.get("password").getAsString());
            } catch (Throwable ignored) {}
        }
        return buildDeviceState(level, pos);
    }

    public JsonObject deleteNetwork(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        int netId = params.get("networkId").getAsInt();
        Object net = getNetworkById(netId);
        if (net == null) throw new IllegalArgumentException("未找到通量网络 #" + netId);

        UUID ownerUuid = (UUID) invokeNoArg(net, "getOwnerUUID");
        UUID viewerUuid = playerService.isLoggedIn() ? playerService.getActiveUuid() : null;
        if (!playerService.isOp() && (ownerUuid == null || !ownerUuid.equals(viewerUuid))) {
            throw new SecurityException("只有网络拥有者或 OP 可以删除该网络");
        }

        Object data = getNetworkData();
        Method delM = findMethodByName(data.getClass(), "deleteNetwork", 1);
        if (delM != null) {
            delM.invoke(data, net);
        }
        return buildDeviceState(level, pos);
    }

    public JsonObject memberAction(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        int netId = params.get("networkId").getAsInt();
        Object net = getNetworkById(netId);
        if (net == null) throw new IllegalArgumentException("未找到通量网络 #" + netId);

        UUID targetUuid = UUID.fromString(params.get("targetUuid").getAsString());
        String action = params.get("action").getAsString().toUpperCase();
        byte code = switch (action) {
            case "SET_USER" -> 1;
            case "SET_ADMIN" -> 2;
            case "REMOVE" -> 3;
            case "TRANSFER" -> 4;
            default -> throw new IllegalArgumentException("未知成员操作: " + action);
        };

        ServerPlayer player = resolveFluxOwnerPlayer(level);
        Method change = net.getClass().getMethod("changeMembership", Player.class, UUID.class, byte.class);
        Object resultObj = change.invoke(net, player, targetUuid, code);
        int result = resultObj instanceof Number n ? n.intValue() : -2;
        if (result != -1) {
            String message = switch (result) {
                case 2 -> "需要网络所有者权限";
                case 3 -> "需要网络管理员权限";
                case 6 -> "操作无效，或目标玩家不在线";
                default -> "成员操作失败（错误码 " + result + "）";
            };
            throw new IllegalStateException(message);
        }
        Object data = getNetworkData();
        invokeNoArg(data, "setDirty");
        return buildDeviceState(level, pos);
    }

    public JsonObject batchConfigure(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos origin = readPos(params);
        checkEditPermission(level, origin);
        JsonArray targets = params.has("targets") && params.get("targets").isJsonArray()
            ? params.getAsJsonArray("targets") : new JsonArray();
        for (int i = 0; i < targets.size(); i++) {
            JsonObject t = targets.get(i).getAsJsonObject();
            BlockPos p = new BlockPos(t.get("x").getAsInt(), t.get("y").getAsInt(), t.get("z").getAsInt());
            checkEditPermission(level, p);
            BlockEntity be = requireFluxTile(level, p);
            Object handler = invokeNoArg(be, "getTransferHandler");
            if (handler != null) {
                if (params.has("priority") && !params.get("priority").isJsonNull()) {
                    int priority = Math.max(-9999, Math.min(9999, params.get("priority").getAsInt()));
                    handler.getClass().getMethod("setPriority", int.class).invoke(handler, priority);
                }
                if (params.has("limit") && !params.get("limit").isJsonNull()) {
                    long limit = Math.max(0L, params.get("limit").getAsLong());
                    handler.getClass().getMethod("setLimit", long.class).invoke(handler, limit);
                }
                if (params.has("disableLimit") && !params.get("disableLimit").isJsonNull()) {
                    handler.getClass().getMethod("setDisableLimit", boolean.class).invoke(handler, params.get("disableLimit").getAsBoolean());
                }
                if (params.has("surgeMode") && !params.get("surgeMode").isJsonNull()) {
                    handler.getClass().getMethod("setSurgeMode", boolean.class).invoke(handler, params.get("surgeMode").getAsBoolean());
                }
            }
            if (params.has("forcedLoading") && !params.get("forcedLoading").isJsonNull()) {
                be.getClass().getMethod("setForcedLoading", boolean.class).invoke(be, params.get("forcedLoading").getAsBoolean());
            }
            be.setChanged();
            invokeNoArg(be, "sendBlockUpdate");
        }
        return buildDeviceState(level, origin);
    }

    public JsonObject disconnectDevices(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos origin = readPos(params);
        checkEditPermission(level, origin);
        JsonArray targets = params.has("targets") && params.get("targets").isJsonArray()
            ? params.getAsJsonArray("targets") : new JsonArray();
        for (int i = 0; i < targets.size(); i++) {
            JsonObject t = targets.get(i).getAsJsonObject();
            BlockPos p = new BlockPos(t.get("x").getAsInt(), t.get("y").getAsInt(), t.get("z").getAsInt());
            checkEditPermission(level, p);
            BlockEntity be = requireFluxTile(level, p);
            invokeNoArg(be, "disconnect");
            be.setChanged();
            invokeNoArg(be, "sendBlockUpdate");
        }
        return buildDeviceState(level, origin);
    }

    public JsonObject setWireless(JsonObject params) throws Exception {
        ServerLevel level = activeLevel();
        BlockPos pos = readPos(params);
        checkEditPermission(level, pos);
        ServerPlayer player = resolveFluxOwnerPlayer(level);
        Object data = getWirelessData(player);
        if (data == null) {
            throw new IllegalStateException("无法获取玩家无线充电数据");
        }
        if (params.has("mode") && !params.get("mode").isJsonNull()) {
            data.getClass().getMethod("setWirelessMode", int.class).invoke(data, params.get("mode").getAsInt());
        }
        if (params.has("networkId") && !params.get("networkId").isJsonNull()) {
            data.getClass().getMethod("setWirelessNetwork", int.class).invoke(data, params.get("networkId").getAsInt());
        }
        return buildDeviceState(level, pos);
    }

    private static BlockPos readPos(JsonObject params) {
        return new BlockPos(params.get("x").getAsInt(), params.get("y").getAsInt(), params.get("z").getAsInt());
    }

    private static Object invokeNoArg(Object target, String method) {
        if (target == null) return null;
        try {
            return target.getClass().getMethod(method).invoke(target);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static Method findMethodByName(Class<?> cls, String name, int paramCount) {
        for (Method m : cls.getMethods()) {
            if (m.getName().equals(name) && m.getParameterCount() == paramCount) return m;
        }
        return null;
    }

    private static Field findField(Class<?> cls, String name) {
        for (Class<?> c = cls; c != null && c != Object.class; c = c.getSuperclass()) {
            try {
                return c.getDeclaredField(name);
            } catch (NoSuchFieldException ignored) {}
        }
        return null;
    }

    private static int readInt(Object v, int fallback) {
        return v instanceof Number n ? n.intValue() : fallback;
    }

    private static long readLong(Object v, long fallback) {
        return v instanceof Number n ? n.longValue() : fallback;
    }

    private static String readStr(Object v, String fallback) {
        return v != null ? v.toString() : fallback;
    }

    private static int readIntField(Object target, String fieldName, int fallback) {
        if (target == null) return fallback;
        try {
            Field f = findField(target.getClass(), fieldName);
            if (f != null) {
                f.setAccessible(true);
                Object v = f.get(target);
                if (v instanceof Number n) return n.intValue();
            }
        } catch (Throwable ignored) {}
        return fallback;
    }

    private static Object readField(Object target, String fieldName) {
        if (target == null) return null;
        try {
            Field f = findField(target.getClass(), fieldName);
            if (f != null) {
                f.setAccessible(true);
                return f.get(target);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static long readLongField(Object target, String fieldName, long fallback) {
        if (target == null) return fallback;
        try {
            Field f = findField(target.getClass(), fieldName);
            if (f != null) {
                f.setAccessible(true);
                Object v = f.get(target);
                if (v instanceof Number n) return n.longValue();
            }
        } catch (Throwable ignored) {}
        return fallback;
    }
}
