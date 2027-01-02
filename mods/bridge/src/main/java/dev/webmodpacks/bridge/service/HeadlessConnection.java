package dev.webmodpacks.bridge.service;

import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import io.netty.channel.Channel;
import io.netty.channel.embedded.EmbeddedChannel;
import net.minecraft.network.Connection;
import net.minecraft.network.ConnectionProtocol;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.network.PacketListener;
import net.minecraft.network.PacketSendListener;
import net.minecraft.network.ProtocolInfo;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.Packet;
import net.minecraft.network.protocol.PacketFlow;
import net.minecraft.resources.ResourceLocation;
import net.neoforged.neoforge.network.connection.ConnectionType;
import net.neoforged.neoforge.network.registration.ChannelAttributes;
import net.neoforged.neoforge.network.registration.NetworkChannel;
import net.neoforged.neoforge.network.registration.NetworkPayloadSetup;

import java.lang.reflect.Field;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * A serverbound connection with no client behind it. It satisfies the vanilla/NeoForge packet
 * plumbing used by {@link net.minecraft.server.players.PlayerList#placeNewPlayer} while dropping
 * every outbound packet, so a real headless ServerPlayer can participate in the normal login flow.
 */
public final class HeadlessConnection extends Connection {
    private static final SocketAddress LOOPBACK = new InetSocketAddress("127.0.0.1", 0);

    private final Channel headlessChannel = new EmbeddedChannel();

    public HeadlessConnection() {
        super(PacketFlow.SERVERBOUND);
        configureNeoForgePayloads();
    }

    private void configureNeoForgePayloads() {
        try {
            Class<?> registryClass = Class.forName("net.neoforged.neoforge.network.registration.NetworkRegistry");
            Field registrationsField = registryClass.getDeclaredField("PAYLOAD_REGISTRATIONS");
            registrationsField.setAccessible(true);
            Object raw = registrationsField.get(null);
            if (!(raw instanceof Map<?, ?> protocols)) return;
            Map<ConnectionProtocol, Map<ResourceLocation, NetworkChannel>> channels = new EnumMap<>(ConnectionProtocol.class);
            for (Map.Entry<?, ?> protocolEntry : protocols.entrySet()) {
                if (!(protocolEntry.getKey() instanceof ConnectionProtocol protocol)) continue;
                if (!(protocolEntry.getValue() instanceof Map<?, ?> registrations)) continue;
                Map<ResourceLocation, NetworkChannel> protocolChannels = new LinkedHashMap<>();
                for (Object registration : registrations.values()) {
                    ResourceLocation id = (ResourceLocation) registration.getClass().getMethod("id").invoke(registration);
                    String version = (String) registration.getClass().getMethod("version").invoke(registration);
                    protocolChannels.put(id, new NetworkChannel(id, version));
                }
                channels.put(protocol, protocolChannels);
            }
            ChannelAttributes.setPayloadSetup(this, new NetworkPayloadSetup(channels));
            ChannelAttributes.setConnectionType(this, ConnectionType.NEOFORGE);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Headless connection payload setup failed: {}", t.toString());
        }
    }

    @Override
    public Channel channel() {
        return this.headlessChannel;
    }

    @Override
    public boolean isConnected() {
        return false;
    }

    @Override
    public boolean isMemoryConnection() {
        return false;
    }

    @Override
    public SocketAddress getRemoteAddress() {
        return LOOPBACK;
    }

    @Override
    public String getLoggableAddress(boolean logIPs) {
        return "web-headless";
    }

    @Override
    public <T extends PacketListener> void setupInboundProtocol(ProtocolInfo<T> protocol, T listener) {
        // No client pipeline: the listener is still attached to the player by PlayerList.
    }

    @Override
    public void setupOutboundProtocol(ProtocolInfo<?> protocol) {
    }

    @Override
    public void setListenerForServerboundHandshake(PacketListener listener) {
    }

    @Override
    public void send(Packet<?> packet) {
    }

    @Override
    public void send(Packet<?> packet, PacketSendListener listener) {
    }

    @Override
    public void send(Packet<?> packet, PacketSendListener listener, boolean flush) {
    }

    @Override
    public void disconnect(Component reason) {
    }

    @Override
    public void disconnect(DisconnectionDetails details) {
    }

    @Override
    public void tick() {
    }

    @Override
    public void flushChannel() {
    }

    @Override
    public void handleDisconnection() {
    }
}
