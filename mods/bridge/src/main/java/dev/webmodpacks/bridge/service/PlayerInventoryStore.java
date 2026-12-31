package dev.webmodpacks.bridge.service;

import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.Tag;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.storage.LevelResource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Persists Web FakePlayer inventories, selected hotbar slot, XP and the ender chest (the extra
 * 27 unified backpack slots) to compressed NBT under `<world>/webmodpacks/players/<accountUuid>.dat`
 * with atomic temp-file swaps.
 */
public class PlayerInventoryStore {
    private final Path dir;
    private final Set<UUID> loadedAccounts = ConcurrentHashMap.newKeySet();

    public PlayerInventoryStore(MinecraftServer server) {
        this.dir = server.getWorldPath(LevelResource.ROOT).resolve("webmodpacks").resolve("players");
    }

    private Path fileFor(UUID accountUuid) {
        return dir.resolve(accountUuid.toString() + ".dat");
    }

    /** Loads saved inventory into the FakePlayer once per server lifecycle. */
    public void loadOnce(UUID accountUuid, ServerPlayer player) {
        if (accountUuid == null || player == null) return;
        if (!loadedAccounts.add(accountUuid)) return;
        Path file = fileFor(accountUuid);
        if (!Files.exists(file)) return;
        try {
            CompoundTag root = NbtIo.readCompressed(file, NbtAccounter.unlimitedHeap());
            if (root.contains("Inventory", Tag.TAG_LIST)) {
                ListTag invTag = root.getList("Inventory", Tag.TAG_COMPOUND);
                player.getInventory().load(invTag);
            }
            // Unified web backpack: the player's vanilla ender chest (27 slots) is persisted alongside the main inventory.
            if (root.contains("EnderItems", Tag.TAG_LIST)) {
                ListTag enderTag = root.getList("EnderItems", Tag.TAG_COMPOUND);
                player.getEnderChestInventory().fromTag(enderTag, player.level().registryAccess());
            }
            if (root.contains("SelectedItemSlot", Tag.TAG_INT)) {
                int slot = root.getInt("SelectedItemSlot");
                if (slot >= 0 && slot < 9) {
                    player.getInventory().selected = slot;
                }
            }
            if (root.contains("XpLevel", Tag.TAG_INT)) {
                player.experienceLevel = root.getInt("XpLevel");
            }
            if (root.contains("XpProgress", Tag.TAG_FLOAT)) {
                player.experienceProgress = root.getFloat("XpProgress");
            }
            WebModpacksBridgeMod.LOGGER.info("[WebModpacksBridge] Loaded Web inventory for {}", accountUuid);
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to load Web inventory for {}: {}", accountUuid, t.getMessage());
        }
    }

    /** Atomically saves the FakePlayer's current inventory, selected slot, and XP to disk. */
    public void save(UUID accountUuid, ServerPlayer player) {
        if (accountUuid == null || player == null) return;
        try {
            Files.createDirectories(dir);
            CompoundTag root = new CompoundTag();
            ListTag invTag = new ListTag();
            player.getInventory().save(invTag);
            root.put("Inventory", invTag);
            // Persist the ender chest as the extra 27 slots of the unified web backpack (same NBT key vanilla uses).
            root.put("EnderItems", player.getEnderChestInventory().createTag(player.level().registryAccess()));
            root.putInt("SelectedItemSlot", player.getInventory().selected);
            root.putInt("XpLevel", player.experienceLevel);
            root.putFloat("XpProgress", player.experienceProgress);

            Path target = fileFor(accountUuid);
            Path tmp = dir.resolve(accountUuid.toString() + ".dat.tmp");
            NbtIo.writeCompressed(root, tmp);
            try {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (Exception ignored) {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (Throwable t) {
            WebModpacksBridgeMod.LOGGER.warn("[WebModpacksBridge] Failed to save Web inventory for {}: {}", accountUuid, t.getMessage());
        }
    }
}
