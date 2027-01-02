package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.phys.Vec3;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BiConsumer;

public class ChatBridgeService {
    private static final int MAX_HISTORY = 100;

    private final MinecraftServer server;
    private final PlayerContextService playerService;
    private final Deque<JsonObject> history = new ArrayDeque<>();
    private final AtomicLong seq = new AtomicLong(1);
    private BiConsumer<String, JsonElement> broadcaster;

    public ChatBridgeService(MinecraftServer server, PlayerContextService playerService) {
        this.server = server;
        this.playerService = playerService;
    }

    public void setBroadcaster(BiConsumer<String, JsonElement> broadcaster) {
        this.broadcaster = broadcaster;
    }

    public synchronized void recordAndBroadcast(String sender, String senderUuid, String text, String kind) {
        JsonObject msg = new JsonObject();
        msg.addProperty("id", "msg-" + seq.getAndIncrement());
        msg.addProperty("sender", sender != null ? sender : "Server");
        if (senderUuid != null && !senderUuid.isBlank()) {
            msg.addProperty("senderUuid", senderUuid);
        }
        msg.addProperty("text", text != null ? text : "");
        msg.addProperty("kind", kind != null ? kind : "chat");
        msg.addProperty("ts", System.currentTimeMillis());

        history.addLast(msg);
        while (history.size() > MAX_HISTORY) {
            history.removeFirst();
        }
        if (broadcaster != null) {
            broadcaster.accept("chat.message", msg);
        }
    }

    public synchronized JsonArray getHistoryJson() {
        JsonArray arr = new JsonArray();
        for (JsonObject msg : history) {
            arr.add(msg);
        }
        return arr;
    }

    public JsonObject sendChatOrCommand(JsonObject params) {
        String raw = params.has("message") ? params.get("message").getAsString() : "";
        String message = raw.trim();
        JsonObject out = new JsonObject();
        if (message.isEmpty()) {
            out.addProperty("ok", false);
            return out;
        }

        ServerLevel level = playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
        ServerPlayer player = playerService.resolvePlayer(level);

        if (message.startsWith("/")) {
            Vec3 beforePos = player.position();
            String beforeDim = player.level().dimension().location().toString();
            List<String> outputs = new ArrayList<>();

            CommandSource capturingSource = new CommandSource() {
                @Override
                public void sendSystemMessage(Component component) {
                    String line = component.getString();
                    outputs.add(line);
                    recordAndBroadcast("Server", null, line, "command");
                }

                @Override
                public boolean acceptsSuccess() {
                    return true;
                }

                @Override
                public boolean acceptsFailure() {
                    return true;
                }

                @Override
                public boolean shouldInformAdmins() {
                    return false;
                }
            };

            try {
                int permLevel = server.getProfilePermissions(playerService.getAccountProfile());
                CommandSourceStack stack = player.createCommandSourceStack()
                    .withSource(capturingSource)
                    .withPermission(permLevel);
                server.getCommands().performPrefixedCommand(stack, message);
            } catch (Exception ex) {
                String err = "指令执行失败: " + ex.getMessage();
                outputs.add(err);
                recordAndBroadcast("Server", null, err, "error");
            }

            Vec3 afterPos = player.position();
            String afterDim = player.level().dimension().location().toString();
            boolean teleported = beforePos.distanceToSqr(afterPos) > 0.25 || !beforeDim.equals(afterDim);

            if (teleported) {
                // Explicit command teleport moves the real body anchor and brings the Web camera along.
                playerService.onCommandTeleported(afterPos, afterDim);
                playerService.restoreIdleSpectator(player);
                JsonObject tpObj = new JsonObject();
                tpObj.addProperty("x", afterPos.x);
                tpObj.addProperty("y", afterPos.y);
                tpObj.addProperty("z", afterPos.z);
                tpObj.addProperty("dimension", afterDim);
                if (broadcaster != null) {
                    broadcaster.accept("player.teleported", tpObj);
                }
                out.add("teleported", tpObj);
            }

            JsonArray outArr = new JsonArray();
            for (String line : outputs) outArr.add(line);
            out.addProperty("ok", true);
            out.add("outputs", outArr);
            return out;
        }

        String senderName = player.getGameProfile().getName();
        String senderUuid = player.getUUID().toString();
        server.getPlayerList().broadcastSystemMessage(Component.literal("<" + senderName + "> " + message), false);
        recordAndBroadcast(senderName, senderUuid, message, "chat");
        out.addProperty("ok", true);
        return out;
    }
}
