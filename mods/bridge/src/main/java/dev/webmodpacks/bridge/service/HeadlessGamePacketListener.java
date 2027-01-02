package dev.webmodpacks.bridge.service;

import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.network.PacketSendListener;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.Packet;
import net.minecraft.network.protocol.common.ServerboundKeepAlivePacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.CommonListenerCookie;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.world.entity.RelativeMovement;

import java.util.Collections;
import java.util.Set;
import java.util.function.Consumer;

/**
 * Packet listener for a headless real ServerPlayer. It never talks to a client and never applies
 * client-movement/timeout kicks; the bridge ticks {@link ServerPlayer#doTick()} once per server tick.
 * Teleport requests are applied locally so commands and mod login events can move the real player.
 */
public final class HeadlessGamePacketListener extends ServerGamePacketListenerImpl {
    private final Consumer<ServerPlayer> disconnectHandler;
    private boolean closed;

    public HeadlessGamePacketListener(
        MinecraftServer server,
        HeadlessConnection connection,
        ServerPlayer player,
        CommonListenerCookie cookie,
        Consumer<ServerPlayer> disconnectHandler
    ) {
        super(server, connection, player, cookie);
        this.disconnectHandler = disconnectHandler;
    }

    @Override
    public void tick() {
        if (this.closed) return;
        try {
            this.player.doTick();
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.error(
                "[WebModpacksBridge] Headless player tick failed for {}",
                this.player.getGameProfile().getName(),
                t
            );
        }
    }

    @Override
    public void resetPosition() {
    }

    @Override
    public void send(Packet<?> packet) {
    }

    @Override
    public void send(Packet<?> packet, PacketSendListener listener) {
    }

    @Override
    public void teleport(double x, double y, double z, float yaw, float pitch) {
        this.teleport(x, y, z, yaw, pitch, Collections.emptySet());
    }

    @Override
    public void teleport(double x, double y, double z, float yaw, float pitch, Set<RelativeMovement> relativeMovements) {
        if (this.closed) return;
        this.player.absMoveTo(x, y, z, yaw, pitch);
    }

    @Override
    public void disconnect(Component reason) {
        this.disconnect(new DisconnectionDetails(reason));
    }

    @Override
    public void disconnect(DisconnectionDetails details) {
        if (this.closed) return;
        this.closed = true;
        try {
            if (this.disconnectHandler != null) this.disconnectHandler.accept(this.player);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Headless disconnect handler failed: {}", t.toString());
        }
    }

    @Override
    public void onDisconnect(DisconnectionDetails details) {
    }

    @Override
    public void handleKeepAlive(ServerboundKeepAlivePacket packet) {
    }

    @Override
    public void suspendFlushing() {
    }

    @Override
    public void resumeFlushing() {
    }
}
