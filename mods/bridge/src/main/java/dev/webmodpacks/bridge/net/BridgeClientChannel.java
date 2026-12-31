package dev.webmodpacks.bridge.net;

import java.io.IOException;

public interface BridgeClientChannel {
    void sendText(String json) throws IOException;
    void closeQuietly();
    boolean isOpen();
    /** Non-null for direct browser WS clients bound to a single guestId/sessionId; null for multiplexed Gateway. */
    default String getBoundSessionId() { return null; }
}
