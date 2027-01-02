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
    /** Auth provider for the current logged-in session ("yggdrasil" or "microsoft"). */
    public String authProvider = "yggdrasil";
    /** guest = visitor FakePlayer, shadow = real headless ServerPlayer, proxy = FakePlayer bound to an online client. */
    public String executionMode = "guest";
    public UUID activeUuid;
    public String activeName;
    public String activeSkinUrl;
    public int opLevel = 0;

    public boolean creative = false;
    public int selectedHotbar = 0;
    public String mode = "place";
    public boolean hasSavedLocation = false;
    /** Free-camera/logical action origin (moves with the Web view and map jumps). */
    public Vec3 standingPos;
    public String standingDimension = "minecraft:overworld";
    /** Anchor of the real player entity: stays put while the Web free-camera moves. */
    public Vec3 bodyPos;
    public String bodyDimension = "minecraft:overworld";

    /** True while the Web session drives the shadow player entity instead of anchoring it. */
    public boolean controlling = false;
    /** off | follow (click-to-move) | firstPerson (WASD + mouse look). */
    public String controlMode = "off";
    public float controlYaw = 0f;
    public float controlPitch = 0f;
    public float inputForward = 0f;
    public float inputStrafe = 0f;
    public boolean inputJump = false;
    public boolean inputSneak = false;
    public boolean inputSprint = false;
    public int inputSeq = 0;
    public long lastInputMs = 0L;
    /** True when the entity remains controlled after arriving (persistent selection). */
    public boolean controlKeepSelected = false;
    /** Throttling state for player.moved control-state broadcasts. */
    public long lastControlStateMs = 0L;
    public boolean hasControlStateSnapshot = false;
    public double lastControlStateX = 0.0;
    public double lastControlStateY = 0.0;
    public double lastControlStateZ = 0.0;
    public float lastControlStateYaw = 0f;
    public float lastControlStatePitch = 0f;
    /** Remaining waypoints (block coordinates) for click-to-move, or null. */
    public java.util.List<GroundPathfinder.Point> movePath = null;
    public int movePathIndex = 0;
    public boolean movingTo = false;
    public int moveStuckTicks = 0;
    public double moveLastX = 0.0;
    public double moveLastZ = 0.0;

    public boolean hasAe2Pos = false;
    public int ae2X = 0;
    public int ae2Y = 65;
    public int ae2Z = 0;
    public String ae2Dimension = "minecraft:overworld";
    /** Server-set only: this session actually right-clicked an AE2 terminal in world.use. */
    public boolean ae2DirectTerminal = false;
    /** Last server-side AE2 access denial reason (for status/debug; not trusted from client). */
    public String ae2AccessError = null;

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

    public boolean hasPermissionLevel(int requiredLevel) {
        return loggedIn && opLevel >= Math.max(0, requiredLevel);
    }

    public boolean isSpectator() {
        return !loggedIn;
    }

    public void touch() {
        this.lastActiveMs = System.currentTimeMillis();
    }

    public void clearAccount(String defaultDimension) {
        this.loggedIn = false;
        this.authProvider = "yggdrasil";
        this.executionMode = "guest";
        this.activeUuid = null;
        this.activeName = null;
        this.activeSkinUrl = null;
        this.opLevel = 0;
        this.creative = false;
        this.hasSavedLocation = false;
        this.hasAe2Pos = false;
        this.ae2Dimension = "minecraft:overworld";
        this.ae2DirectTerminal = false;
        this.ae2AccessError = null;
        this.standingPos = null;
        this.standingDimension = (defaultDimension != null && !defaultDimension.isBlank())
            ? defaultDimension : "minecraft:overworld";
        this.bodyPos = null;
        this.bodyDimension = (defaultDimension != null && !defaultDimension.isBlank())
            ? defaultDimension : "minecraft:overworld";
        this.controlling = false;
        this.controlMode = "off";
        this.controlYaw = 0f;
        this.controlPitch = 0f;
        this.inputForward = 0f;
        this.inputStrafe = 0f;
        this.inputJump = false;
        this.inputSneak = false;
        this.inputSprint = false;
        this.inputSeq = 0;
        this.lastInputMs = 0L;
        this.controlKeepSelected = false;
        this.lastControlStateMs = 0L;
        this.hasControlStateSnapshot = false;
        this.movePath = null;
        this.movePathIndex = 0;
        this.movingTo = false;
        this.moveStuckTicks = 0;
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
