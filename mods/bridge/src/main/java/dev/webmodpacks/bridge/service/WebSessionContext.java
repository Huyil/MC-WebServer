package dev.webmodpacks.bridge.service;

import net.minecraft.world.phys.Vec3;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;

/**
 * Per-browser-session state isolated across concurrent Web players and guest spectators.
 */
public class WebSessionContext {
    public final String sessionId;
    public final String guestName;

    public boolean loggedIn = false;
    public UUID activeUuid;
    public String activeName;
    public String activeSkinUrl;
    public int opLevel = 0;

    public boolean creative = false;
    public int selectedHotbar = 0;
    public String mode = "place";
    public boolean hasSavedLocation = false;
    public Vec3 standingPos;
    public String standingDimension = "minecraft:overworld";

    public boolean hasAe2Pos = false;
    public int ae2X = 0;
    public int ae2Y = 65;
    public int ae2Z = 0;

    public volatile long lastActiveMs = System.currentTimeMillis();

    public WebSessionContext(String sessionId, String defaultDimension) {
        this.sessionId = sessionId;
        this.guestName = computeGuestName(sessionId);
        if (defaultDimension != null && !defaultDimension.isBlank()) {
            this.standingDimension = defaultDimension;
        }
    }

    public boolean isOp() {
        return loggedIn && opLevel >= 2;
    }

    public boolean isSpectator() {
        return !loggedIn;
    }

    public void touch() {
        this.lastActiveMs = System.currentTimeMillis();
    }

    public void clearAccount(String defaultDimension) {
        this.loggedIn = false;
        this.activeUuid = null;
        this.activeName = null;
        this.activeSkinUrl = null;
        this.opLevel = 0;
        this.creative = false;
        this.hasSavedLocation = false;
        this.standingPos = null;
        this.standingDimension = (defaultDimension != null && !defaultDimension.isBlank())
            ? defaultDimension : "minecraft:overworld";
    }

    private static String computeGuestName(String sessionId) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest((sessionId != null ? sessionId : "default").getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("Guest_");
            for (int i = 0; i < 2; i++) {
                sb.append(String.format("%02x", hash[i]));
            }
            return sb.toString();
        } catch (Exception ignored) {
            return "Guest_0000";
        }
    }
}
