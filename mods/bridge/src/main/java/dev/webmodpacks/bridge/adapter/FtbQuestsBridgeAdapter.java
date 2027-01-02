package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.webmodpacks.bridge.WebModpacksBridgeMod;
import dev.webmodpacks.bridge.config.BridgeConfig;
import dev.webmodpacks.bridge.service.PlayerContextService;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.item.ItemStack;
import net.neoforged.fml.ModList;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.Collection;

/**
 * Soft-dependency reflection bridge for FTB Quests (MC 1.21.1 / NeoForge).
 * Reads live ServerQuestFile + TeamData (chapters, quests, dependencies, tasks, rewards, icons).
 */
public class FtbQuestsBridgeAdapter {
    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;

    public FtbQuestsBridgeAdapter(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    public boolean isAvailable() {
        return ModList.get().isLoaded("ftbquests");
    }

    private static String cleanText(Object obj) {
        if (obj == null) return "";
        String raw = (obj instanceof Component comp) ? comp.getString() : obj.toString();
        return raw.replaceAll("[§&][0-9a-fk-orA-FK-OR]", "").trim();
    }

    private static String itemStackToId(Object stackObj) {
        if (stackObj instanceof ItemStack stack && !stack.isEmpty()) {
            return BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
        }
        return null;
    }

    private static String extractIconFromIconObject(Object icon, int depth) {
        if (icon == null || depth > 4) return null;
        // 1. ItemIcon#getStack()
        try {
            Object stackObj = icon.getClass().getMethod("getStack").invoke(icon);
            String id = itemStackToId(stackObj);
            if (id != null) return id;
        } catch (Throwable ignored) {}

        // 2. CombinedIcon / IconList: getIcons()
        try {
            Object iconsObj = icon.getClass().getMethod("getIcons").invoke(icon);
            if (iconsObj instanceof Collection<?> children) {
                for (Object child : children) {
                    String id = extractIconFromIconObject(child, depth + 1);
                    if (id != null) return id;
                }
            }
        } catch (Throwable ignored) {}

        // 3. CombinedIcon / IconList: declared field "list" or "icons"
        for (String fieldName : new String[] { "list", "icons" }) {
            for (Class<?> cls = icon.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
                try {
                    Field f = cls.getDeclaredField(fieldName);
                    f.setAccessible(true);
                    Object val = f.get(icon);
                    if (val instanceof Collection<?> children) {
                        for (Object child : children) {
                            String id = extractIconFromIconObject(child, depth + 1);
                            if (id != null) return id;
                        }
                    }
                    break;
                } catch (NoSuchFieldException ignored) {
                } catch (Throwable ignored) {
                    break;
                }
            }
        }
        return null;
    }

    private static String extractDirectIconId(Object questObj) {
        if (questObj == null) return null;
        // 1. getIcon()
        try {
            Object icon = questObj.getClass().getMethod("getIcon").invoke(questObj);
            String id = extractIconFromIconObject(icon, 0);
            if (id != null) return id;
        } catch (Throwable ignored) {}

        // 2. getRawIcon() (ItemStack method on QuestObjectBase in FTB Quests 1.21.1)
        try {
            Object rawIcon = questObj.getClass().getMethod("getRawIcon").invoke(questObj);
            String id = itemStackToId(rawIcon);
            if (id != null) return id;
            id = extractIconFromIconObject(rawIcon, 0);
            if (id != null) return id;
        } catch (Throwable ignored) {}

        // 3. Declared field rawIcon on QuestObjectBase
        for (Class<?> cls = questObj.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
            try {
                Field f = cls.getDeclaredField("rawIcon");
                f.setAccessible(true);
                Object rawVal = f.get(questObj);
                String id = itemStackToId(rawVal);
                if (id != null) return id;
                id = extractIconFromIconObject(rawVal, 0);
                if (id != null) return id;
                break;
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                break;
            }
        }
        return null;
    }

    private static String extractIconId(Object questObj) {
        String direct = extractDirectIconId(questObj);
        if (direct != null) return direct;

        // 4. For a Quest: check first item task (getTasks() -> getItemStack()) or first item reward (getRewards() -> getItem())
        try {
            Object tasksObj = questObj.getClass().getMethod("getTasks").invoke(questObj);
            if (tasksObj instanceof Collection<?> tasks) {
                for (Object t : tasks) {
                    try {
                        String id = itemStackToId(t.getClass().getMethod("getItemStack").invoke(t));
                        if (id != null) return id;
                    } catch (Throwable ignored) {}
                    String tIcon = extractDirectIconId(t);
                    if (tIcon != null) return tIcon;
                }
            }
        } catch (Throwable ignored) {}

        try {
            Object rewardsObj = questObj.getClass().getMethod("getRewards").invoke(questObj);
            if (rewardsObj instanceof Collection<?> rewards) {
                for (Object r : rewards) {
                    try {
                        String id = itemStackToId(r.getClass().getMethod("getItem").invoke(r));
                        if (id != null) return id;
                    } catch (Throwable ignored) {}
                    String rIcon = extractDirectIconId(r);
                    if (rIcon != null) return rIcon;
                }
            }
        } catch (Throwable ignored) {}

        // 5. For a Chapter: check its first quest's icon (or first quest with a non-book icon)
        try {
            Object questsObj = questObj.getClass().getMethod("getQuests").invoke(questObj);
            if (questsObj instanceof Collection<?> quests) {
                for (Object q : quests) {
                    String qIcon = extractIconId(q);
                    if (qIcon != null && !"minecraft:book".equals(qIcon)) {
                        return qIcon;
                    }
                }
            }
        } catch (Throwable ignored) {}

        return "minecraft:book";
    }

    private static String normalizeResourceLocation(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        if (s.startsWith("ImageIcon[") && s.endsWith("]")) {
            s = s.substring("ImageIcon[".length(), s.length() - 1).trim();
            int comma = s.indexOf(',');
            if (comma > 0) s = s.substring(0, comma).trim();
            if (s.startsWith("texture=")) s = s.substring("texture=".length()).trim();
        }
        if (s.startsWith("\"") && s.endsWith("\"") && s.length() >= 2) {
            s = s.substring(1, s.length() - 1).trim();
        }
        if (s.isEmpty() || !s.contains(":")) return null;
        if (s.contains("@") && !s.contains("/")) return null;
        return s;
    }

    private static String extractTextureString(Object obj) {
        if (obj == null) return null;
        if (obj instanceof java.util.Optional<?> opt) {
            return opt.isPresent() ? extractTextureString(opt.get()) : null;
        }
        if (obj instanceof ResourceLocation rl) {
            return normalizeResourceLocation(rl.toString());
        }
        return normalizeResourceLocation(obj.toString());
    }

    private static String extractCustomIconFromStack(Object stackObj) {
        if (!(stackObj instanceof ItemStack stack) || stack.isEmpty()) return null;
        String itemId = BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
        if (!"ftbquests:custom_icon".equals(itemId)) return null;

        // 1. CustomIconItem.getIcon(ItemStack) -> ResourceLocation
        try {
            Class<?> customIconCls = Class.forName("dev.ftb.mods.ftbquests.item.CustomIconItem");
            Method getIconMethod = customIconCls.getMethod("getIcon", ItemStack.class);
            Object res = getIconMethod.invoke(null, stack);
            String tex = extractTextureString(res);
            if (tex != null) return tex;
        } catch (Throwable ignored) {}

        // 2. Fallback: stack.getComponents() for ftbquests:icon
        try {
            var compType = BuiltInRegistries.DATA_COMPONENT_TYPE.get(ResourceLocation.fromNamespaceAndPath("ftbquests", "icon"));
            if (compType != null) {
                Object val = stack.get(compType);
                String tex = extractTextureString(val);
                if (tex != null) return tex;
            }
        } catch (Throwable ignored) {}

        return null;
    }

    private static String extractIconTextureFromIconObject(Object icon, int depth) {
        if (icon == null || depth > 4) return null;

        // 0. Direct ItemStack (e.g. ftbquests:custom_icon)
        String directStackTex = extractCustomIconFromStack(icon);
        if (directStackTex != null) return directStackTex;

        // 1. ImageIcon: declared field "texture" of type ResourceLocation (or getTexture())
        for (Class<?> cls = icon.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
            try {
                Field f = cls.getDeclaredField("texture");
                f.setAccessible(true);
                Object val = f.get(icon);
                if (val instanceof ResourceLocation rl) {
                    String tex = normalizeResourceLocation(rl.toString());
                    if (tex != null) return tex;
                } else if (val != null && icon.getClass().getName().contains("ImageIcon")) {
                    String tex = extractTextureString(val);
                    if (tex != null) return tex;
                }
                break;
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                break;
            }
        }
        if (icon.getClass().getName().contains("ImageIcon")) {
            try {
                Object texObj = icon.getClass().getMethod("getTexture").invoke(icon);
                String tex = extractTextureString(texObj);
                if (tex != null) return tex;
            } catch (Throwable ignored) {}
            String fromStr = normalizeResourceLocation(icon.toString());
            if (fromStr != null) return fromStr;
        }

        // 2. ItemIcon#getStack() -> ftbquests:custom_icon
        try {
            Object stackObj = icon.getClass().getMethod("getStack").invoke(icon);
            String tex = extractCustomIconFromStack(stackObj);
            if (tex != null) return tex;
        } catch (Throwable ignored) {}

        // 3. CombinedIcon / IconList: getIcons()
        try {
            Object iconsObj = icon.getClass().getMethod("getIcons").invoke(icon);
            if (iconsObj instanceof Collection<?> children) {
                for (Object child : children) {
                    String tex = extractIconTextureFromIconObject(child, depth + 1);
                    if (tex != null) return tex;
                }
            }
        } catch (Throwable ignored) {}

        // 4. CombinedIcon / IconList: declared field "list" or "icons"
        for (String fieldName : new String[] { "list", "icons" }) {
            for (Class<?> cls = icon.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
                try {
                    Field f = cls.getDeclaredField(fieldName);
                    f.setAccessible(true);
                    Object val = f.get(icon);
                    if (val instanceof Collection<?> children) {
                        for (Object child : children) {
                            String tex = extractIconTextureFromIconObject(child, depth + 1);
                            if (tex != null) return tex;
                        }
                    }
                    break;
                } catch (NoSuchFieldException ignored) {
                } catch (Throwable ignored) {
                    break;
                }
            }
        }

        return null;
    }

    private static String extractIconTexture(Object questOrChapter) {
        if (questOrChapter == null) return null;

        // 1. getIcon()
        try {
            Object icon = questOrChapter.getClass().getMethod("getIcon").invoke(questOrChapter);
            String tex = extractIconTextureFromIconObject(icon, 0);
            if (tex != null) return tex;
        } catch (Throwable ignored) {}

        // 2. getRawIcon()
        try {
            Object rawIcon = questOrChapter.getClass().getMethod("getRawIcon").invoke(questOrChapter);
            String tex = extractCustomIconFromStack(rawIcon);
            if (tex != null) return tex;
            tex = extractIconTextureFromIconObject(rawIcon, 0);
            if (tex != null) return tex;
        } catch (Throwable ignored) {}

        // 3. Declared field rawIcon on QuestObjectBase
        for (Class<?> cls = questOrChapter.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
            try {
                Field f = cls.getDeclaredField("rawIcon");
                f.setAccessible(true);
                Object rawVal = f.get(questOrChapter);
                String tex = extractCustomIconFromStack(rawVal);
                if (tex != null) return tex;
                tex = extractIconTextureFromIconObject(rawVal, 0);
                if (tex != null) return tex;
                break;
            } catch (NoSuchFieldException ignored) {
            } catch (Throwable ignored) {
                break;
            }
        }

        return null;
    }

    private Object getServerQuestFile() throws Exception {
        Class<?> serverQuestFileCls = Class.forName("dev.ftb.mods.ftbquests.quest.ServerQuestFile");
        Field instanceField = serverQuestFileCls.getField("INSTANCE");
        return instanceField.get(null);
    }

    private Object resolveTeamData(Object questFile, java.util.UUID accountUuid) {
        if (questFile == null || accountUuid == null) return null;
        try {
            Class<?> teamsApiCls = Class.forName("dev.ftb.mods.ftbteams.api.FTBTeamsAPI");
            Object teamsApi = teamsApiCls.getMethod("api").invoke(null);
            Object teamsMgr = teamsApi.getClass().getMethod("getManager").invoke(teamsApi);
            @SuppressWarnings("unchecked")
            java.util.Optional<Object> teamOpt = (java.util.Optional<Object>) teamsMgr.getClass()
                .getMethod("getTeamForPlayerID", java.util.UUID.class)
                .invoke(teamsMgr, accountUuid);
            if (teamOpt != null && teamOpt.isPresent()) {
                Object team = teamOpt.get();
                for (Method m : questFile.getClass().getMethods()) {
                    if (m.getName().equals("getOrCreateTeamData") && m.getParameterCount() == 1
                        && m.getParameterTypes()[0].isInstance(team)) {
                        return m.invoke(questFile, team);
                    }
                }
            }
        } catch (Throwable ignored) {}

        // Fallback: if the real player with accountUuid is online, resolve via Entity overload
        try {
            ServerPlayer online = server.getPlayerList().getPlayer(accountUuid);
            if (online != null) {
                Method getTeamData = questFile.getClass().getMethod("getOrCreateTeamData", net.minecraft.world.entity.Entity.class);
                return getTeamData.invoke(questFile, online);
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static boolean invokeIsCompleted(Object teamData, Object questObj) {
        if (teamData == null || questObj == null) return false;
        try {
            for (Method m : teamData.getClass().getMethods()) {
                if (m.getName().equals("isCompleted") && m.getParameterCount() == 1
                    && m.getParameterTypes()[0].isInstance(questObj)) {
                    return Boolean.TRUE.equals(m.invoke(teamData, questObj));
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private static boolean invokeIsRewardClaimed(Object teamData, java.util.UUID accountUuid, Object reward) {
        if (teamData == null || accountUuid == null || reward == null) return false;
        try {
            for (Method m : teamData.getClass().getMethods()) {
                if (m.getName().equals("isRewardClaimed") && m.getParameterCount() == 2
                    && m.getParameterTypes()[0] == java.util.UUID.class
                    && m.getParameterTypes()[1].isInstance(reward)) {
                    return Boolean.TRUE.equals(m.invoke(teamData, accountUuid, reward));
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private static long parseHexId(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new IllegalArgumentException("Missing quest/task id");
        }
        String clean = raw.trim();
        if (clean.startsWith("#")) clean = clean.substring(1);
        if (clean.startsWith("0x") || clean.startsWith("0X")) clean = clean.substring(2);
        return Long.parseUnsignedLong(clean, 16);
    }

    private void requireLoggedIn() {
        if (!playerService.isLoggedIn() || playerService.getActiveUuid() == null) {
            throw new IllegalStateException("请先登录游戏账号后再完成任务或领取奖励");
        }
    }

    public JsonObject getQuestBookJson() {
        boolean loggedIn = playerService.isLoggedIn();
        java.util.UUID activeUuid = loggedIn ? playerService.getActiveUuid() : null;
        JsonObject book = new JsonObject();
        book.addProperty("available", isAvailable());
        book.addProperty("loggedIn", loggedIn);
        book.addProperty("accountUuid", loggedIn && activeUuid != null ? activeUuid.toString() : "");
        book.addProperty("title", config.resolvePackName(server) + " Quests");
        book.addProperty("teamName", loggedIn ? playerService.getAccountName() : "未登录");
        JsonArray chaptersArr = new JsonArray();

        if (!isAvailable()) {
            book.add("chapters", chaptersArr);
            return book;
        }

        try {
            Object questFile = getServerQuestFile();
            if (questFile == null) {
                book.add("chapters", chaptersArr);
                return book;
            }

            java.util.UUID accountUuid = (loggedIn && activeUuid != null) ? playerService.getAccountUuid() : null;
            Object teamData = (loggedIn && accountUuid != null) ? resolveTeamData(questFile, accountUuid) : null;

            Collection<?> chapters = (Collection<?>) questFile.getClass().getMethod("getAllChapters").invoke(questFile);
            int order = 0;
            for (Object ch : chapters) {
                JsonObject chObj = new JsonObject();
                long chId = ((Number) ch.getClass().getField("id").get(ch)).longValue();
                chObj.addProperty("id", Long.toHexString(chId));
                chObj.addProperty("title", cleanText(ch.getClass().getMethod("getTitle").invoke(ch)));
                try {
                    Object grp = null;
                    try {
                        grp = ch.getClass().getMethod("getGroup").invoke(ch);
                    } catch (NoSuchMethodException ignored) {
                        grp = ch.getClass().getMethod("getChapterGroup").invoke(ch);
                    }
                    if (grp != null) {
                        String gTitle = cleanText(grp.getClass().getMethod("getTitle").invoke(grp));
                        if (!gTitle.isEmpty()) chObj.addProperty("group", gTitle);
                    }
                } catch (Throwable ignored) {}
                chObj.addProperty("icon", extractIconId(ch));
                String chIconTexture = extractIconTexture(ch);
                if (chIconTexture != null && !chIconTexture.isEmpty()) {
                    chObj.addProperty("iconTexture", chIconTexture);
                }
                chObj.addProperty("order", order++);

                // Chapter Images
                JsonArray imagesArr = new JsonArray();
                try {
                    Object imagesObj = ch.getClass().getMethod("getImages").invoke(ch);
                    if (imagesObj instanceof Collection<?> images) {
                        for (Object img : images) {
                            if (img == null) continue;
                            try {
                                Object imgIcon = img.getClass().getMethod("getImage").invoke(img);
                                String imgTex = extractIconTextureFromIconObject(imgIcon, 0);
                                if (imgTex == null && imgIcon != null) {
                                    imgTex = normalizeResourceLocation(imgIcon.toString());
                                }
                                double imgW = ((Number) img.getClass().getMethod("getWidth").invoke(img)).doubleValue();
                                double imgH = ((Number) img.getClass().getMethod("getHeight").invoke(img)).doubleValue();
                                if (imgTex == null || imgTex.isEmpty() || imgW <= 0 || imgH <= 0) {
                                    continue;
                                }
                                double imgX = ((Number) img.getClass().getMethod("getX").invoke(img)).doubleValue();
                                double imgY = ((Number) img.getClass().getMethod("getY").invoke(img)).doubleValue();
                                double imgRot = 0.0;
                                try {
                                    imgRot = ((Number) img.getClass().getMethod("getRotation").invoke(img)).doubleValue();
                                } catch (Throwable ignored) {}
                                int imgOrder = 0;
                                try {
                                    imgOrder = ((Number) img.getClass().getMethod("getOrder").invoke(img)).intValue();
                                } catch (Throwable ignored) {}
                                int imgAlpha = 255;
                                try {
                                    imgAlpha = ((Number) img.getClass().getMethod("getAlpha").invoke(img)).intValue();
                                } catch (Throwable ignored) {}

                                JsonObject imgObj = new JsonObject();
                                imgObj.addProperty("image", imgTex);
                                imgObj.addProperty("x", imgX);
                                imgObj.addProperty("y", imgY);
                                imgObj.addProperty("width", imgW);
                                imgObj.addProperty("height", imgH);
                                imgObj.addProperty("rotation", imgRot);
                                imgObj.addProperty("order", imgOrder);
                                imgObj.addProperty("alpha", imgAlpha);
                                imagesArr.add(imgObj);
                            } catch (Throwable ignored) {}
                        }
                    }
                } catch (Throwable ignored) {}
                chObj.add("images", imagesArr);

                JsonArray questsArr = new JsonArray();
                Collection<?> quests = (Collection<?>) ch.getClass().getMethod("getQuests").invoke(ch);
                int completedCount = 0;

                for (Object q : quests) {
                    JsonObject qObj = new JsonObject();
                    long qId = ((Number) q.getClass().getField("id").get(q)).longValue();
                    qObj.addProperty("id", Long.toHexString(qId));
                    qObj.addProperty("chapterId", Long.toHexString(chId));
                    qObj.addProperty("title", cleanText(q.getClass().getMethod("getTitle").invoke(q)));

                    String subtitle = "";
                    try {
                        subtitle = cleanText(q.getClass().getMethod("getSubtitle").invoke(q));
                    } catch (Exception ignored) {}
                    if (!subtitle.isEmpty()) qObj.addProperty("subtitle", subtitle);

                    JsonArray descArr = new JsonArray();
                    try {
                        Object rawDesc = q.getClass().getMethod("getRawDescription").invoke(q);
                        if (rawDesc instanceof Collection<?> lines) {
                            for (Object ln : lines) {
                                String clean = cleanText(ln);
                                if (!clean.isEmpty()) descArr.add(clean);
                            }
                        }
                    } catch (Throwable ignored) {}
                    qObj.add("description", descArr);
                    qObj.addProperty("icon", extractIconId(q));
                    String qIconTexture = extractIconTexture(q);
                    if (qIconTexture != null && !qIconTexture.isEmpty()) {
                        qObj.addProperty("iconTexture", qIconTexture);
                    }
                    try {
                        Object inv = q.getClass().getMethod("isInvisible").invoke(q);
                        if (Boolean.TRUE.equals(inv)) {
                            qObj.addProperty("invisible", true);
                        }
                    } catch (Throwable ignored) {}
                    qObj.addProperty("x", ((Number) q.getClass().getMethod("getX").invoke(q)).doubleValue());
                    qObj.addProperty("y", ((Number) q.getClass().getMethod("getY").invoke(q)).doubleValue());
                    try {
                        String rawShape = String.valueOf(q.getClass().getMethod("getShape").invoke(q)).toLowerCase();
                        String shape = switch (rawShape) {
                            case "circle", "square", "rsquare", "diamond", "pentagon", "hexagon", "octagon", "gear", "heart", "none" -> rawShape;
                            default -> "circle";
                        };
                        qObj.addProperty("shape", shape);
                    } catch (Throwable ignored) {
                        qObj.addProperty("shape", "circle");
                    }
                    try {
                        double sz = ((Number) q.getClass().getMethod("getSize").invoke(q)).doubleValue();
                        qObj.addProperty("size", sz > 0.1 ? sz : 1.0);
                    } catch (Throwable ignored) {
                        qObj.addProperty("size", 1.0);
                    }

                    // Dependencies
                    JsonArray depsArr = new JsonArray();
                    try {
                        Object stream = q.getClass().getMethod("streamDependencies").invoke(q);
                        if (stream instanceof java.util.stream.Stream<?> s) {
                            s.forEach(dep -> {
                                try {
                                    long depId = ((Number) dep.getClass().getField("id").get(dep)).longValue();
                                    depsArr.add(Long.toHexString(depId));
                                } catch (Exception ignored) {}
                            });
                        }
                    } catch (Exception ignored) {}
                    qObj.add("dependencies", depsArr);

                    // Tasks
                    JsonArray tasksArr = new JsonArray();
                    try {
                        Collection<?> tasks = (Collection<?>) q.getClass().getMethod("getTasks").invoke(q);
                        for (Object t : tasks) {
                            JsonObject tObj = new JsonObject();
                            long tId = ((Number) t.getClass().getField("id").get(t)).longValue();
                            String clsName = t.getClass().getSimpleName().toLowerCase();
                            String taskType = clsName.contains("checkmark") ? "checkmark"
                                : clsName.contains("item") ? "item"
                                : clsName.contains("advancement") ? "advancement"
                                : clsName.contains("stat") ? "stat"
                                : clsName.contains("dimension") ? "dimension"
                                : clsName.contains("kill") ? "kill" : "other";
                            tObj.addProperty("id", Long.toHexString(tId));
                            tObj.addProperty("type", taskType);
                            tObj.addProperty("title", cleanText(t.getClass().getMethod("getTitle").invoke(t)));

                            long maxProg = 1;
                            try {
                                maxProg = ((Number) t.getClass().getMethod("getMaxProgress").invoke(t)).longValue();
                            } catch (Exception ignored) {}
                            tObj.addProperty("count", Math.max(1, maxProg));

                            if ("item".equals(taskType)) {
                                try {
                                    Object stack = t.getClass().getMethod("getItemStack").invoke(t);
                                    if (stack instanceof ItemStack is && !is.isEmpty()) {
                                        tObj.addProperty("item", BuiltInRegistries.ITEM.getKey(is.getItem()).toString());
                                    }
                                } catch (Exception ignored) {}
                            }

                            long prog = 0;
                            boolean tDone = false;
                            if (teamData != null) {
                                try {
                                    Method getProg = teamData.getClass().getMethod("getProgress", long.class);
                                    prog = ((Number) getProg.invoke(teamData, tId)).longValue();
                                    tDone = prog >= maxProg;
                                } catch (Exception ignored) {}
                            }
                            tObj.addProperty("progress", prog);
                            tObj.addProperty("completed", tDone);
                            tasksArr.add(tObj);
                        }
                    } catch (Exception ignored) {}
                    qObj.add("tasks", tasksArr);

                    // Rewards
                    JsonArray rewardsArr = new JsonArray();
                    boolean anyUnclaimed = false;
                    try {
                        Collection<?> rewards = (Collection<?>) q.getClass().getMethod("getRewards").invoke(q);
                        for (Object r : rewards) {
                            JsonObject rObj = new JsonObject();
                            long rId = ((Number) r.getClass().getField("id").get(r)).longValue();
                            String clsName = r.getClass().getSimpleName().toLowerCase();
                            String rType = clsName.contains("item") ? "item"
                                : clsName.contains("xplevel") ? "xp_levels"
                                : clsName.contains("xp") ? "xp"
                                : clsName.contains("loot") ? "loot"
                                : clsName.contains("command") ? "command" : "other";
                            rObj.addProperty("id", Long.toHexString(rId));
                            rObj.addProperty("type", rType);
                            rObj.addProperty("title", cleanText(r.getClass().getMethod("getTitle").invoke(r)));
                            if ("item".equals(rType)) {
                                try {
                                    Object stack = r.getClass().getMethod("getItem").invoke(r);
                                    if (stack instanceof ItemStack is && !is.isEmpty()) {
                                        rObj.addProperty("item", BuiltInRegistries.ITEM.getKey(is.getItem()).toString());
                                        rObj.addProperty("count", is.getCount());
                                    }
                                } catch (Exception ignored) {}
                            }
                            boolean claimed = invokeIsRewardClaimed(teamData, accountUuid, r);
                            rObj.addProperty("claimed", claimed);
                            if (!claimed) anyUnclaimed = true;
                            rewardsArr.add(rObj);
                        }
                    } catch (Exception ignored) {}
                    qObj.add("rewards", rewardsArr);

                    boolean completed = invokeIsCompleted(teamData, q);
                    if (completed) completedCount++;
                    qObj.addProperty("status", completed ? (anyUnclaimed ? "completed" : "claimed") : "available");
                    qObj.addProperty("canClaim", completed && anyUnclaimed);
                    questsArr.add(qObj);
                }

                chObj.addProperty("completedCount", completedCount);
                chObj.addProperty("totalCount", questsArr.size());
                chObj.add("quests", questsArr);
                chaptersArr.add(chObj);
            }
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.warn("[FtbQuestsBridge] Quest scan failed: {}", e.getMessage());
        }

        book.add("chapters", chaptersArr);
        return book;
    }

    public JsonObject completeCheckmark(JsonObject params) {
        requireLoggedIn();
        if (!isAvailable()) return getQuestBookJson();
        String taskIdHex = params != null && params.has("taskId") && !params.get("taskId").isJsonNull()
            ? params.get("taskId").getAsString()
            : (params != null && params.has("id") && !params.get("id").isJsonNull() ? params.get("id").getAsString() : null);
        long targetTaskId = parseHexId(taskIdHex);

        try {
            Object questFile = getServerQuestFile();
            if (questFile == null) return getQuestBookJson();
            java.util.UUID accountUuid = playerService.getAccountUuid();
            Object teamData = resolveTeamData(questFile, accountUuid);
            if (teamData == null) {
                throw new IllegalStateException("未找到当前账号对应的 FTB Teams 队伍数据");
            }

            Object targetTask = null;
            try {
                targetTask = questFile.getClass().getMethod("getTask", long.class).invoke(questFile, targetTaskId);
            } catch (Throwable ignored) {}
            if (targetTask == null) {
                Collection<?> chapters = (Collection<?>) questFile.getClass().getMethod("getAllChapters").invoke(questFile);
                outer:
                for (Object ch : chapters) {
                    Collection<?> quests = (Collection<?>) ch.getClass().getMethod("getQuests").invoke(ch);
                    for (Object q : quests) {
                        Collection<?> tasks = (Collection<?>) q.getClass().getMethod("getTasks").invoke(q);
                        for (Object t : tasks) {
                            long tid = ((Number) t.getClass().getField("id").get(t)).longValue();
                            if (tid == targetTaskId) {
                                targetTask = t;
                                break outer;
                            }
                        }
                    }
                }
            }
            if (targetTask == null) {
                throw new IllegalArgumentException("未找到指定任务目标: " + taskIdHex);
            }

            long maxProgress = 1L;
            try {
                maxProgress = Math.max(1L, ((Number) targetTask.getClass().getMethod("getMaxProgress").invoke(targetTask)).longValue());
            } catch (Throwable ignored) {}

            boolean updated = false;
            for (Method m : teamData.getClass().getMethods()) {
                if (m.getName().equals("setProgress") && m.getParameterCount() == 2
                    && m.getParameterTypes()[0].isInstance(targetTask)
                    && (m.getParameterTypes()[1] == long.class || m.getParameterTypes()[1] == Long.class)) {
                    m.invoke(teamData, targetTask, maxProgress);
                    updated = true;
                    break;
                }
            }
            if (!updated) {
                try {
                    Method setProgLong = teamData.getClass().getMethod("setProgress", long.class, long.class);
                    setProgLong.invoke(teamData, targetTaskId, maxProgress);
                    updated = true;
                } catch (Throwable ignored) {}
            }
            if (updated) {
                try {
                    teamData.getClass().getMethod("markDirty").invoke(teamData);
                } catch (Throwable ignored) {}
            }
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.warn("[FtbQuestsBridge] completeCheckmark failed: {}", e.getMessage());
            throw new IllegalStateException("完成任务失败: " + e.getMessage(), e);
        }

        return getQuestBookJson();
    }

    public JsonObject submitItems(JsonObject params) {
        requireLoggedIn();
        return getQuestBookJson();
    }

    public JsonObject claimReward(JsonObject params) {
        requireLoggedIn();
        if (!isAvailable()) return getQuestBookJson();
        String questIdHex = params != null && params.has("questId") && !params.get("questId").isJsonNull()
            ? params.get("questId").getAsString()
            : (params != null && params.has("id") && !params.get("id").isJsonNull() ? params.get("id").getAsString() : null);
        long targetQuestId = parseHexId(questIdHex);
        Long targetRewardId = (params != null && params.has("rewardId") && !params.get("rewardId").isJsonNull())
            ? parseHexId(params.get("rewardId").getAsString()) : null;

        try {
            Object questFile = getServerQuestFile();
            if (questFile == null) return getQuestBookJson();
            java.util.UUID accountUuid = playerService.getAccountUuid();
            Object teamData = resolveTeamData(questFile, accountUuid);
            if (teamData == null) {
                throw new IllegalStateException("未找到当前账号对应的 FTB Teams 队伍数据");
            }

            ServerPlayer player = server.getPlayerList().getPlayer(accountUuid);
            if (player == null) {
                player = playerService.resolvePlayer(playerService.resolveStandingLevel());
            }

            Object targetQuest = null;
            try {
                targetQuest = questFile.getClass().getMethod("getQuest", long.class).invoke(questFile, targetQuestId);
            } catch (Throwable ignored) {}
            if (targetQuest == null) {
                Collection<?> chapters = (Collection<?>) questFile.getClass().getMethod("getAllChapters").invoke(questFile);
                outer:
                for (Object ch : chapters) {
                    Collection<?> quests = (Collection<?>) ch.getClass().getMethod("getQuests").invoke(ch);
                    for (Object q : quests) {
                        long qid = ((Number) q.getClass().getField("id").get(q)).longValue();
                        if (qid == targetQuestId) {
                            targetQuest = q;
                            break outer;
                        }
                    }
                }
            }
            if (targetQuest == null) {
                throw new IllegalArgumentException("未找到指定任务: " + questIdHex);
            }

            Collection<?> rewards = (Collection<?>) targetQuest.getClass().getMethod("getRewards").invoke(targetQuest);
            for (Object reward : rewards) {
                long rId = ((Number) reward.getClass().getField("id").get(reward)).longValue();
                if (targetRewardId != null && rId != targetRewardId) continue;
                if (invokeIsRewardClaimed(teamData, accountUuid, reward)) continue;
                claimRewardObject(teamData, accountUuid, player, reward);
            }
            try {
                teamData.getClass().getMethod("markDirty").invoke(teamData);
            } catch (Throwable ignored) {}
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.warn("[FtbQuestsBridge] claimReward failed: {}", e.getMessage());
            throw new IllegalStateException("领取奖励失败: " + e.getMessage(), e);
        }

        return getQuestBookJson();
    }

    private static boolean claimRewardObject(Object teamData, java.util.UUID accountUuid, ServerPlayer player, Object reward) throws Exception {
        for (Method m : teamData.getClass().getMethods()) {
            if (m.getName().equals("claimReward") && m.getParameterCount() == 3
                && m.getParameterTypes()[0].isInstance(player)
                && m.getParameterTypes()[1].isInstance(reward)
                && (m.getParameterTypes()[2] == boolean.class || m.getParameterTypes()[2] == Boolean.class)) {
                try {
                    m.invoke(teamData, player, reward, true);
                } catch (InvocationTargetException e) {
                    throw unwrapInvocationFailure(e);
                }
                return true;
            }
        }
        for (Method m : reward.getClass().getMethods()) {
            if (m.getName().equals("claim") && m.getParameterCount() == 2
                && m.getParameterTypes()[0].isInstance(player)
                && (m.getParameterTypes()[1] == boolean.class || m.getParameterTypes()[1] == Boolean.class)) {
                try {
                    m.invoke(reward, player, true);
                } catch (InvocationTargetException e) {
                    throw unwrapInvocationFailure(e);
                }
                for (Method sm : teamData.getClass().getMethods()) {
                    if (sm.getName().equals("setRewardClaimed") && sm.getParameterCount() == 2
                        && sm.getParameterTypes()[0] == java.util.UUID.class
                        && sm.getParameterTypes()[1].isInstance(reward)) {
                        try {
                            sm.invoke(teamData, accountUuid, reward);
                        } catch (InvocationTargetException e) {
                            throw unwrapInvocationFailure(e);
                        }
                        break;
                    }
                }
                return true;
            }
        }
        return false;
    }

    private static RuntimeException unwrapInvocationFailure(InvocationTargetException e) {
        Throwable cause = e.getCause() != null ? e.getCause() : e;
        String message = cause.getMessage();
        return new RuntimeException(message != null && !message.isBlank() ? message : cause.toString(), cause);
    }

    private JsonObject questActionResponse(int claimed) {
        JsonObject res = new JsonObject();
        res.addProperty("ok", true);
        res.addProperty("claimed", claimed);
        res.add("book", getQuestBookJson());
        try {
            res.add("player", playerService.getPlayerStateJson());
        } catch (Throwable ignored) {}
        return res;
    }

    private static boolean invokeIsExcludedFromClaimAll(Object reward) {
        if (reward == null) return false;
        try {
            Object val = reward.getClass().getMethod("getExcludeFromClaimAll").invoke(reward);
            return Boolean.TRUE.equals(val);
        } catch (Throwable ignored) {}
        return false;
    }

    private static boolean invokeShouldSuppressAutoclaim(Object questFile) {
        if (questFile == null) return false;
        try {
            Object val = questFile.getClass().getMethod("shouldSuppressAllAutoclaiming").invoke(questFile);
            return Boolean.TRUE.equals(val);
        } catch (Throwable ignored) {}
        return false;
    }

    private ServerPlayer resolveActionPlayer(java.util.UUID accountUuid) {
        ServerPlayer player = server.getPlayerList().getPlayer(accountUuid);
        if (player == null) {
            player = playerService.resolvePlayer(playerService.resolveStandingLevel());
        }
        return player;
    }

    public JsonObject collectAllRewards(JsonObject params) {
        requireLoggedIn();
        if (!isAvailable()) return questActionResponse(0);
        int claimedCount = 0;
        try {
            Object questFile = getServerQuestFile();
            if (questFile == null) return questActionResponse(0);
            java.util.UUID accountUuid = playerService.getAccountUuid();
            Object teamData = resolveTeamData(questFile, accountUuid);
            if (teamData == null) {
                throw new IllegalStateException("未找到当前账号对应的 FTB Teams 队伍数据");
            }
            if (invokeShouldSuppressAutoclaim(questFile)) {
                return questActionResponse(0);
            }
            ServerPlayer player = resolveActionPlayer(accountUuid);

            Collection<?> chapters = (Collection<?>) questFile.getClass().getMethod("getAllChapters").invoke(questFile);
            for (Object ch : chapters) {
                Collection<?> quests = (Collection<?>) ch.getClass().getMethod("getQuests").invoke(ch);
                for (Object q : quests) {
                    if (!invokeIsCompleted(teamData, q)) continue;
                    Collection<?> rewards;
                    try {
                        rewards = (Collection<?>) q.getClass().getMethod("getRewards").invoke(q);
                    } catch (Throwable ignored) {
                        continue;
                    }
                    for (Object reward : rewards) {
                        if (invokeIsExcludedFromClaimAll(reward)) continue;
                        if (invokeIsRewardClaimed(teamData, accountUuid, reward)) continue;
                        if (claimRewardObject(teamData, accountUuid, player, reward)) claimedCount++;
                    }
                }
            }
            try {
                teamData.getClass().getMethod("markDirty").invoke(teamData);
            } catch (Throwable ignored) {}
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.warn("[FtbQuestsBridge] collectAllRewards failed: {}", e.getMessage());
            throw new IllegalStateException("一键领取奖励失败: " + e.getMessage(), e);
        }
        return questActionResponse(claimedCount);
    }

    private static final java.util.Map<java.util.UUID, Long> EMERGENCY_LAST_CLAIM = new java.util.concurrent.ConcurrentHashMap<>();

    private static void giveStackToPlayer(ServerPlayer player, ItemStack stack) {
        try {
            Class<?> hooks = Class.forName("dev.architectury.hooks.item.ItemStackHooks");
            Method give = hooks.getMethod("giveItem", ServerPlayer.class, ItemStack.class);
            give.invoke(null, player, stack);
            return;
        } catch (Throwable ignored) {}
        if (!player.getInventory().add(stack)) {
            // Unified web backpack: overflow goes into the ender-chest part before dropping.
            var ender = player.getEnderChestInventory();
            for (int i = 0; i < ender.getContainerSize() && !stack.isEmpty(); i++) {
                ItemStack cur = ender.getItem(i);
                if (!cur.isEmpty() && ItemStack.isSameItemSameComponents(cur, stack) && cur.getCount() < cur.getMaxStackSize()) {
                    int add = Math.min(cur.getMaxStackSize() - cur.getCount(), stack.getCount());
                    cur.grow(add);
                    ender.setItem(i, cur);
                    stack.shrink(add);
                }
            }
            int maxStack = Math.max(1, stack.getMaxStackSize());
            for (int i = 0; i < ender.getContainerSize() && !stack.isEmpty(); i++) {
                if (ender.getItem(i).isEmpty()) {
                    int put = Math.min(maxStack, stack.getCount());
                    ender.setItem(i, stack.copyWithCount(put));
                    stack.shrink(put);
                }
            }
            if (!stack.isEmpty()) player.drop(stack, false);
        }
    }

    private static Object getFtbEmergencyLastItemsGot() {
        try {
            Class<?> msgCls = Class.forName("dev.ftb.mods.ftbquests.net.GetEmergencyItemsMessage");
            Field f = msgCls.getDeclaredField("lastItemsGot");
            f.setAccessible(true);
            return f.get(null);
        } catch (Throwable ignored) {
            return null;
        }
    }

    public JsonObject emergencyItems(JsonObject params) {
        requireLoggedIn();
        JsonObject res = new JsonObject();
        res.addProperty("ok", true);
        JsonArray itemsArr = new JsonArray();
        res.add("items", itemsArr);
        try {
            if (isAvailable()) {
                Object questFile = getServerQuestFile();
                if (questFile != null) {
                    java.util.UUID accountUuid = playerService.getAccountUuid();
                    ServerPlayer player = resolveActionPlayer(accountUuid);

                    long cooldownSeconds = 0L;
                    try {
                        Object cd = questFile.getClass().getMethod("getEmergencyItemsCooldown").invoke(questFile);
                        if (cd instanceof Number num) cooldownSeconds = num.longValue();
                    } catch (Throwable ignored) {}

                    long now = System.currentTimeMillis();
                    Object sharedLastItemsGot = getFtbEmergencyLastItemsGot();
                    long last = 0L;
                    if (sharedLastItemsGot != null) {
                        try {
                            Method getOrDefault = sharedLastItemsGot.getClass().getMethod("getOrDefault", Object.class, long.class);
                            last = ((Number) getOrDefault.invoke(sharedLastItemsGot, accountUuid, 0L)).longValue();
                        } catch (Throwable ignored) {
                            sharedLastItemsGot = null;
                        }
                    }
                    if (sharedLastItemsGot == null) {
                        Long ownLast = EMERGENCY_LAST_CLAIM.get(accountUuid);
                        last = ownLast != null ? ownLast : 0L;
                    }

                    long cooldownMillis = cooldownSeconds * 1000L;
                    long elapsed = now - last;
                    if (cooldownMillis > 0L && elapsed < cooldownMillis) {
                        long remaining = (cooldownMillis - elapsed + 999L) / 1000L;
                        res.addProperty("ok", false);
                        res.addProperty("error", "应急物品冷却中，还需等待 " + remaining + " 秒");
                        res.addProperty("cooldownRemaining", remaining);
                    } else {
                        Collection<?> stacks = (Collection<?>) questFile.getClass().getMethod("getEmergencyItems").invoke(questFile);
                        boolean givenAny = false;
                        for (Object stackObj : stacks) {
                            if (!(stackObj instanceof ItemStack stack) || stack.isEmpty()) continue;
                            ItemStack copy = stack.copy();
                            JsonObject it = new JsonObject();
                            it.addProperty("item", BuiltInRegistries.ITEM.getKey(copy.getItem()).toString());
                            it.addProperty("count", copy.getCount());
                            itemsArr.add(it);
                            giveStackToPlayer(player, copy);
                            givenAny = true;
                        }
                        if (givenAny) {
                            if (sharedLastItemsGot != null) {
                                try {
                                    Method put = sharedLastItemsGot.getClass().getMethod("put", Object.class, long.class);
                                    put.invoke(sharedLastItemsGot, accountUuid, now);
                                } catch (Throwable ignored) {
                                    EMERGENCY_LAST_CLAIM.put(accountUuid, now);
                                }
                            } else {
                                EMERGENCY_LAST_CLAIM.put(accountUuid, now);
                            }
                        }
                    }
                }
            }
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            WebModpacksBridgeMod.LOGGER.warn("[FtbQuestsBridge] emergencyItems failed: {}", e.getMessage());
            throw new IllegalStateException("领取应急物品失败: " + e.getMessage(), e);
        }
        res.add("book", getQuestBookJson());
        try {
            res.add("player", playerService.getPlayerStateJson());
        } catch (Throwable ignored) {}
        return res;
    }
}
