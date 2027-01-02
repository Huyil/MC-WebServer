package dev.webmodpacks.bridge.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.serialization.Codec;
import com.mojang.serialization.JsonOps;
import dev.webmodpacks.bridge.config.BridgeConfig;
import net.minecraft.core.NonNullList;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.RegistryOps;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.TagKey;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.crafting.CraftingInput;
import net.minecraft.world.item.crafting.CraftingRecipe;
import net.minecraft.world.item.crafting.Ingredient;
import net.minecraft.world.item.crafting.Recipe;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.RecipeType;
import net.minecraft.world.item.crafting.ShapedRecipe;
import net.minecraft.world.item.crafting.ShapelessRecipe;
import net.neoforged.neoforge.fluids.FluidStack;
import net.neoforged.neoforge.fluids.crafting.SizedFluidIngredient;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class RecipeBridgeService {
    private record CatalogSnapshot(List<Item> items, List<RecipeHolder<?>> recipes, RegistryAccess registryAccess) {}

    private final MinecraftServer server;
    private final BridgeConfig config;
    private final PlayerContextService playerService;
    private final ExecutorService bgExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private volatile JsonObject cachedCatalog;
    private volatile CompletableFuture<JsonObject> buildFuture;

    public RecipeBridgeService(MinecraftServer server, BridgeConfig config, PlayerContextService playerService) {
        this.server = server;
        this.config = config;
        this.playerService = playerService;
    }

    private CatalogSnapshot captureSnapshotOnMainThread() {
        List<Item> items = new ArrayList<>();
        for (Item item : BuiltInRegistries.ITEM) {
            if (item != Items.AIR) items.add(item);
        }
        List<RecipeHolder<?>> recipes = new ArrayList<>(server.getRecipeManager().getRecipes());
        return new CatalogSnapshot(items, recipes, server.overworld().registryAccess());
    }

    public void prewarmAsync(MainThreadExecutor executor) {
        bgExecutor.submit(() -> {
            try {
                Thread.sleep(2000);
                getCatalogAsync(executor);
            } catch (Throwable ignored) {}
        });
    }

    public void shutdown() {
        bgExecutor.shutdownNow();
    }

    public CompletableFuture<JsonObject> getCatalogAsync(MainThreadExecutor executor) {
        JsonObject ready = cachedCatalog;
        if (ready != null) return CompletableFuture.completedFuture(ready);
        synchronized (this) {
            ready = cachedCatalog;
            if (ready != null) return CompletableFuture.completedFuture(ready);
            if (buildFuture != null && !buildFuture.isCompletedExceptionally()) {
                return buildFuture;
            }
            CompletableFuture<JsonObject> future = new CompletableFuture<>();
            this.buildFuture = future;
            bgExecutor.submit(() -> {
                try {
                    CatalogSnapshot snap = executor.callSync(this::captureSnapshotOnMainThread);
                    JsonObject built = buildCatalogOffThread(snap);
                    this.cachedCatalog = built;
                    future.complete(built);
                } catch (Throwable t) {
                    synchronized (this) {
                        if (this.buildFuture == future) this.buildFuture = null;
                    }
                    future.completeExceptionally(t);
                }
            });
            return future;
        }
    }

    public JsonObject getCatalogJson() {
        JsonObject ready = cachedCatalog;
        if (ready != null) return ready;
        CatalogSnapshot snap = captureSnapshotOnMainThread();
        JsonObject built = buildCatalogOffThread(snap);
        this.cachedCatalog = built;
        return built;
    }

    private JsonObject buildCatalogOffThread(CatalogSnapshot snap) {
        JsonArray itemsArr = new JsonArray(snap.items().size());
        for (Item item : snap.items()) {
            ResourceLocation rl = BuiltInRegistries.ITEM.getKey(item);
            JsonObject itemObj = new JsonObject();
            itemObj.addProperty("id", rl.toString());
            itemObj.addProperty("name", item.getDescription().getString());
            itemObj.addProperty("mod", rl.getNamespace());
            itemObj.addProperty("modName", rl.getNamespace());
            itemObj.addProperty("isBlock", item instanceof BlockItem);
            itemsArr.add(itemObj);
        }

        RegistryOps<JsonElement> ops = RegistryOps.create(JsonOps.INSTANCE, snap.registryAccess());
        JsonArray recipesArr = new JsonArray();
        for (RecipeHolder<?> holder : snap.recipes()) {
            Recipe<?> recipe = holder.value();
            ResourceLocation id = holder.id();
            ResourceLocation typeId = BuiltInRegistries.RECIPE_TYPE.getKey(recipe.getType());

            ItemStack result = ItemStack.EMPTY;
            try {
                result = recipe.getResultItem(snap.registryAccess());
            } catch (Throwable ignored) {}
            JsonObject codecJson = null;
            if (result.isEmpty() || (typeId != null && !"minecraft".equals(typeId.getNamespace()))) {
                try {
                    @SuppressWarnings("unchecked")
                    Codec<Recipe<?>> codec = (Codec<Recipe<?>>) (Object) recipe.getSerializer().codec().codec();
                    JsonElement encoded = codec.encodeStart(ops, recipe).result().orElse(null);
                    if (encoded != null && encoded.isJsonObject()) {
                        codecJson = encoded.getAsJsonObject();
                    }
                } catch (Exception ignored) {}
            }

            // Create-family recipes (Create, Create Addition, Dragons Plus, Enchantment Industry, ...)
            // keep their real inputs/results in ProcessingRecipe params that the generic codec
            // extractors below do not understand. Read them through the public ProcessingRecipe API
            // (reflection: the bridge has no compile-time Create dependency).
            CreateExtras createExtras = extractCreateExtras(recipe);
            boolean createProcessing = createExtras != null && createExtras.processingRecipe;

            JsonArray outputs = new JsonArray();
            if (createProcessing) {
                outputs = createExtras.outputs;
                if (outputs.isEmpty() && !result.isEmpty()) {
                    JsonObject outItem = new JsonObject();
                    outItem.addProperty("item", BuiltInRegistries.ITEM.getKey(result.getItem()).toString());
                    outItem.addProperty("count", result.getCount());
                    outputs.add(outItem);
                }
            } else if (createExtras != null && createExtras.outputs != null) {
                // Sequenced assembly: weighted result pool with normalized chances.
                outputs = createExtras.outputs;
            } else if (!result.isEmpty()) {
                JsonObject outItem = new JsonObject();
                outItem.addProperty("item", BuiltInRegistries.ITEM.getKey(result.getItem()).toString());
                outItem.addProperty("count", result.getCount());
                outputs.add(outItem);
            } else if (codecJson != null) {
                extractOutputsFromCodec(codecJson, outputs);
            }

            JsonObject rObj = new JsonObject();
            rObj.addProperty("id", id.toString());
            rObj.addProperty("type", typeId != null ? typeId.toString() : "unknown");
            rObj.addProperty("category", typeId != null ? typeId.getPath() : "crafting");
            rObj.addProperty("source", id.getNamespace().contains("kubejs") ? "kubejs" : "runtime");

            if (codecJson != null) {
                attachExtrasFromCodec(codecJson, rObj);
            }

            if (createProcessing) {
                // ProcessingRecipe params are authoritative for Create-family recipes: replace any
                // generic codec guesses (e.g. fluid results parsed as pseudo-items) with real data.
                rObj.remove("fluidInputs");
                rObj.remove("fluidOutputs");
                if (!createExtras.fluidInputs.isEmpty()) rObj.add("fluidInputs", createExtras.fluidInputs);
                if (!createExtras.fluidOutputs.isEmpty()) rObj.add("fluidOutputs", createExtras.fluidOutputs);
                if (createExtras.timeTicks > 0) rObj.addProperty("timeTicks", createExtras.timeTicks);
                if (createExtras.requiredHeat != null) rObj.addProperty("requiredHeat", createExtras.requiredHeat);
            }

            // Also route non-item outputs (e.g. mekanism:chemical_conversion output { amount: 10, id: "mekanism:redstone" })
            // into fluidOutputs with kind="chemical" instead of creating bogus count=1 item outputs!
            if (!outputs.isEmpty()) {
                JsonArray realOutputs = new JsonArray();
                JsonArray extraFluidOuts = rObj.has("fluidOutputs") ? rObj.getAsJsonArray("fluidOutputs") : new JsonArray();
                for (JsonElement el : outputs) {
                    if (!el.isJsonObject()) continue;
                    JsonObject o = el.getAsJsonObject();
                    String oId = o.has("item") ? o.get("item").getAsString() : "";
                    boolean isChemOut = o.has("_isChemical") && o.get("_isChemical").getAsBoolean();
                    if (isChemOut) {
                        JsonObject fo = new JsonObject();
                        fo.addProperty("id", oId);
                        fo.addProperty("amount", o.has("amount") ? o.get("amount").getAsInt() : o.get("count").getAsInt());
                        fo.addProperty("kind", o.has("_kind") ? o.get("_kind").getAsString() : "chemical");
                        extraFluidOuts.add(fo);
                    } else {
                        realOutputs.add(o);
                    }
                }
                outputs = realOutputs;
                if (!extraFluidOuts.isEmpty()) rObj.add("fluidOutputs", extraFluidOuts);
            }

            boolean hasFluidOut = rObj.has("fluidOutputs") && !rObj.getAsJsonArray("fluidOutputs").isEmpty();
            if (outputs.isEmpty() && !hasFluidOut) continue;

            NonNullList<Ingredient> ings = recipe.getIngredients();
            JsonArray inputs = new JsonArray();
            JsonArray grid = new JsonArray();
            int width = recipe instanceof ShapedRecipe shaped ? shaped.getWidth() : 3;

            for (int i = 0; i < ings.size(); i++) {
                Ingredient ing = ings.get(i);
                ItemStack[] stacks = ing.getItems();
                if (stacks.length == 0) {
                    if (recipe instanceof ShapedRecipe) grid.add((JsonElement) null);
                    continue;
                }
                JsonObject spec = new JsonObject();
                spec.addProperty("item", BuiltInRegistries.ITEM.getKey(stacks[0].getItem()).toString());
                spec.addProperty("count", 1);
                if (stacks.length > 1) {
                    JsonArray alts = new JsonArray();
                    int limit = Math.min(stacks.length, 4);
                    for (int j = 0; j < limit; j++) {
                        alts.add(BuiltInRegistries.ITEM.getKey(stacks[j].getItem()).toString());
                    }
                    spec.add("alternatives", alts);
                }
                inputs.add(spec);
                if (recipe instanceof ShapedRecipe || recipe instanceof ShapelessRecipe) {
                    grid.add(spec);
                }
            }

            if (inputs.isEmpty() && codecJson != null && !createProcessing) {
                // Create processing recipes report item ingredients through getIngredients() only;
                // their codec "ingredients" also mixes in fluid ingredients that are emitted separately.
                extractInputsFromCodec(codecJson, inputs);
            }

            if (recipe instanceof ShapedRecipe && width < 3 && !grid.isEmpty()) {
                JsonArray padded = new JsonArray();
                for (int r = 0; r < 3; r++) {
                    for (int c = 0; c < 3; c++) {
                        int srcIdx = r * width + c;
                        if (c < width && srcIdx < grid.size()) {
                            padded.add(grid.get(srcIdx));
                        } else {
                            padded.add((JsonElement) null);
                        }
                    }
                }
                rObj.add("grid", padded);
            } else if (!grid.isEmpty()) {
                rObj.add("grid", grid);
            }

            rObj.add("inputs", inputs);
            rObj.add("outputs", outputs);
            recipesArr.add(rObj);
        }

        JsonObject catalog = new JsonObject();
        catalog.addProperty("hash", "runtime-" + recipesArr.size() + "-" + itemsArr.size());
        catalog.addProperty("packId", config.packId);
        catalog.add("items", itemsArr);
        catalog.add("recipes", recipesArr);
        catalog.add("tags", new JsonObject());
        this.cachedCatalog = catalog;
        return catalog;
    }

    private CraftingInput buildCraftingInput(JsonArray gridArr, Map<String, Integer> requiredCounts) {
        List<ItemStack> stacks = new ArrayList<>(9);
        for (int i = 0; i < 9; i++) {
            JsonElement el = i < gridArr.size() ? gridArr.get(i) : null;
            if (el == null || el.isJsonNull()) {
                stacks.add(ItemStack.EMPTY);
                continue;
            }
            String id = el.getAsString();
            if (id == null || id.isBlank()) {
                stacks.add(ItemStack.EMPTY);
                continue;
            }
            ResourceLocation rl = ResourceLocation.tryParse(id);
            Item item = rl != null ? BuiltInRegistries.ITEM.get(rl) : Items.AIR;
            if (item == Items.AIR) {
                stacks.add(ItemStack.EMPTY);
                continue;
            }
            stacks.add(new ItemStack(item, 1));
            requiredCounts.merge(id, 1, Integer::sum);
        }
        return CraftingInput.of(3, 3, stacks);
    }

    public JsonObject previewGrid(JsonObject params) {
        ServerLevel level = playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
        ServerPlayer player = playerService.resolvePlayer(level);
        JsonObject out = new JsonObject();
        if (!params.has("grid") || !params.get("grid").isJsonArray()) {
            out.addProperty("matched", false);
            out.addProperty("canCraft", false);
            out.addProperty("maxCraftable", 0);
            return out;
        }
        Map<String, Integer> reqCounts = new LinkedHashMap<>();
        CraftingInput input = buildCraftingInput(params.getAsJsonArray("grid"), reqCounts);
        if (reqCounts.isEmpty()) {
            out.addProperty("matched", false);
            out.addProperty("canCraft", false);
            out.addProperty("maxCraftable", 0);
            return out;
        }

        Optional<RecipeHolder<CraftingRecipe>> matchOpt = server.getRecipeManager().getRecipeFor(RecipeType.CRAFTING, input, level);
        if (matchOpt.isEmpty()) {
            out.addProperty("matched", false);
            out.addProperty("canCraft", false);
            out.addProperty("maxCraftable", 0);
            return out;
        }

        RecipeHolder<CraftingRecipe> holder = matchOpt.get();
        ItemStack result = holder.value().assemble(input, level.registryAccess());
        if (result.isEmpty()) {
            out.addProperty("matched", false);
            out.addProperty("canCraft", false);
            out.addProperty("maxCraftable", 0);
            return out;
        }

        int maxCraftable = Integer.MAX_VALUE;
        boolean usedAe = false;
        JsonArray missing = new JsonArray();
        for (Map.Entry<String, Integer> e : reqCounts.entrySet()) {
            int invHave = playerService.countItem(player, e.getKey());
            int have = playerService.countItemWithAe(player, e.getKey());
            int need = e.getValue();
            if (invHave < need && have >= need) usedAe = true;
            maxCraftable = Math.min(maxCraftable, have / Math.max(1, need));
            if (have < need) {
                JsonObject m = new JsonObject();
                m.addProperty("id", e.getKey());
                m.addProperty("need", need);
                m.addProperty("have", have);
                missing.add(m);
            }
        }
        if (maxCraftable == Integer.MAX_VALUE) maxCraftable = 0;

        JsonObject output = new JsonObject();
        output.addProperty("item", BuiltInRegistries.ITEM.getKey(result.getItem()).toString());
        output.addProperty("count", result.getCount());

        out.addProperty("matched", true);
        out.addProperty("recipeId", holder.id().toString());
        out.add("output", output);
        out.addProperty("canCraft", maxCraftable >= 1);
        out.addProperty("maxCraftable", Math.min(64, maxCraftable));
        out.addProperty("usedAe", usedAe);
        if (!missing.isEmpty()) out.add("missing", missing);
        return out;
    }

    public JsonObject craft(JsonObject params) {
        ServerLevel level = playerService.isLoggedIn() ? playerService.resolveStandingLevel() : server.overworld();
        ServerPlayer player = playerService.resolvePlayer(level);
        int times = params.has("count") ? Math.max(1, Math.min(64, params.get("count").getAsInt())) : 1;

        if (params.has("grid") && params.get("grid").isJsonArray()) {
            Map<String, Integer> reqCounts = new LinkedHashMap<>();
            CraftingInput input = buildCraftingInput(params.getAsJsonArray("grid"), reqCounts);
            if (reqCounts.isEmpty()) {
                return errorResult("Crafting grid is empty");
            }
            Optional<RecipeHolder<CraftingRecipe>> matchOpt = server.getRecipeManager().getRecipeFor(RecipeType.CRAFTING, input, level);
            if (matchOpt.isEmpty()) {
                return errorResult("No matching crafting recipe on live server");
            }
            RecipeHolder<CraftingRecipe> holder = matchOpt.get();
            ItemStack result = holder.value().assemble(input, level.registryAccess());
            if (result.isEmpty()) {
                return errorResult("Recipe has empty output");
            }
            boolean usedAe = false;
            for (Map.Entry<String, Integer> e : reqCounts.entrySet()) {
                int needTotal = e.getValue() * times;
                int invHave = playerService.countItem(player, e.getKey());
                int totalHave = playerService.countItemWithAe(player, e.getKey());
                if (totalHave < needTotal) {
                    return errorResult("Missing ingredient: " + e.getKey() + " (need " + needTotal + ")");
                }
                if (invHave < needTotal) usedAe = true;
            }
            String gridOutId = BuiltInRegistries.ITEM.getKey(result.getItem()).toString();
            int gridOutCount = result.getCount() * times;
            boolean fitsBackpack = playerService.canFitAll(player, gridOutId, gridOutCount);
            if (!fitsBackpack && !playerService.isAe2PoweredForInventory()) {
                return errorResult("背包已满，无法放入合成产物（" + gridOutId + " x" + gridOutCount + "），请先腾出空间");
            }
            for (Map.Entry<String, Integer> e : reqCounts.entrySet()) {
                playerService.consumeItemWithAe(player, e.getKey(), e.getValue() * times);
            }
            NonNullList<ItemStack> remainders = holder.value().getRemainingItems(input);
            for (ItemStack rem : remainders) {
                if (!rem.isEmpty()) {
                    String remId = BuiltInRegistries.ITEM.getKey(rem.getItem()).toString();
                    int remCount = rem.getCount() * times;
                    if (playerService.canFitAll(player, remId, remCount)) {
                        playerService.giveItem(player, remId, remCount);
                    } else if (playerService.isAe2PoweredForInventory()) {
                        ItemStack remStack = rem.copy();
                        remStack.setCount(remCount);
                        int inAe = playerService.insertPickedUpIntoAe(player, remStack);
                        if (inAe < remCount) playerService.giveItem(player, remId, remCount - inAe);
                    } else {
                        playerService.giveItem(player, remId, remCount);
                    }
                }
            }
            String outId = BuiltInRegistries.ITEM.getKey(result.getItem()).toString();
            int outCount = result.getCount() * times;
            if (fitsBackpack) {
                playerService.giveItem(player, outId, outCount);
            } else {
                ItemStack outStack = result.copy();
                outStack.setCount(outCount);
                int inAe = playerService.insertPickedUpIntoAe(player, outStack);
                if (inAe < outCount) playerService.giveItem(player, outId, outCount - inAe);
            }

            JsonArray crafted = new JsonArray();
            JsonObject c = new JsonObject();
            c.addProperty("item", outId);
            c.addProperty("count", outCount);
            crafted.add(c);

            JsonObject out = new JsonObject();
            out.addProperty("ok", true);
            out.addProperty("usedAe", usedAe);
            out.add("crafted", crafted);
            out.add("player", playerService.getPlayerStateJson());
            return out;
        }

        String recipeId = params.has("recipeId") ? params.get("recipeId").getAsString() : "";

        ResourceLocation rl = ResourceLocation.tryParse(recipeId);
        if (rl == null) {
            return errorResult("Invalid recipe id: " + recipeId);
        }
        RecipeHolder<?> holder = server.getRecipeManager().byKey(rl).orElse(null);
        if (holder == null) {
            return errorResult("Recipe not found on live server: " + recipeId);
        }

        Recipe<?> recipe = holder.value();
        ItemStack result = recipe.getResultItem(level.registryAccess());
        if (result.isEmpty()) {
            return errorResult("Recipe has empty output");
        }

        // Resolve required items from player inventory + bound powered AE2 ME network
        Map<String, Integer> toConsume = new LinkedHashMap<>();
        boolean usedAe = false;
        for (Ingredient ing : recipe.getIngredients()) {
            if (ing.isEmpty()) continue;
            String matched = null;
            for (ItemStack alt : ing.getItems()) {
                String id = BuiltInRegistries.ITEM.getKey(alt.getItem()).toString();
                int alreadyPlanned = toConsume.getOrDefault(id, 0);
                if (playerService.countItemWithAe(player, id) >= alreadyPlanned + times) {
                    matched = id;
                    if (playerService.countItem(player, id) < alreadyPlanned + times) usedAe = true;
                    break;
                }
            }
            if (matched == null) {
                ItemStack[] alts = ing.getItems();
                String expected = alts.length > 0 ? BuiltInRegistries.ITEM.getKey(alts[0].getItem()).toString() : "ingredient";
                return errorResult("Missing ingredient: " + expected);
            }
            toConsume.merge(matched, times, Integer::sum);
        }

        String outId = BuiltInRegistries.ITEM.getKey(result.getItem()).toString();
        int outCount = result.getCount() * times;
        boolean fitsBackpack = playerService.canFitAll(player, outId, outCount);
        if (!fitsBackpack && !playerService.isAe2PoweredForInventory()) {
            return errorResult("背包已满，无法放入合成产物（" + outId + " x" + outCount + "），请先腾出空间");
        }
        for (Map.Entry<String, Integer> e : toConsume.entrySet()) {
            playerService.consumeItemWithAe(player, e.getKey(), e.getValue());
        }
        if (fitsBackpack) {
            playerService.giveItem(player, outId, outCount);
        } else {
            ItemStack outStack = result.copy();
            outStack.setCount(outCount);
            int inAe = playerService.insertPickedUpIntoAe(player, outStack);
            if (inAe < outCount) playerService.giveItem(player, outId, outCount - inAe);
        }

        JsonArray crafted = new JsonArray();
        JsonObject c = new JsonObject();
        c.addProperty("item", outId);
        c.addProperty("count", outCount);
        crafted.add(c);

        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("usedAe", usedAe);
        out.add("crafted", crafted);
        out.add("player", playerService.getPlayerStateJson());
        return out;
    }

    private JsonObject errorResult(String msg) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", false);
        out.add("crafted", new JsonArray());
        out.addProperty("error", msg);
        return out;
    }

    // ---------------------------------------------------------------------
    // Create-family processing recipes (reflection fast-path)
    // ---------------------------------------------------------------------

    private static final String CREATE_PROCESSING_RECIPE_CLASS = "com.simibubi.create.content.processing.recipe.ProcessingRecipe";
    private static final String CREATE_SEQUENCED_ASSEMBLY_CLASS = "com.simibubi.create.content.processing.sequenced.SequencedAssemblyRecipe";

    /** True for Create's ProcessingRecipe and every addon recipe extending it (Create Addition, CEI, CDP, ...). */
    private static final ClassValue<Boolean> CREATE_PROCESSING_RECIPE = new ClassValue<>() {
        @Override
        protected Boolean computeValue(Class<?> type) {
            for (Class<?> c = type; c != null && c != Object.class; c = c.getSuperclass()) {
                if (CREATE_PROCESSING_RECIPE_CLASS.equals(c.getName())) return Boolean.TRUE;
            }
            return Boolean.FALSE;
        }
    };

    private static final class CreateExtras {
        JsonArray outputs;
        final JsonArray fluidInputs = new JsonArray();
        final JsonArray fluidOutputs = new JsonArray();
        int timeTicks;
        String requiredHeat;
        boolean processingRecipe;
    }

    private static Method publicMethod(Class<?> type, String name, Class<?>... params) {
        try {
            return type.getMethod(name, params);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static boolean extendsClassNamed(Class<?> type, String className) {
        for (Class<?> c = type; c != null && c != Object.class; c = c.getSuperclass()) {
            if (className.equals(c.getName())) return true;
        }
        return false;
    }

    /**
     * Reads Create's recipe params directly instead of guessing from the serialized codec JSON:
     * getRollableResults() (all item outputs + chance), getFluidResults(), getFluidIngredients(),
     * getProcessingDuration(), getRequiredHeat(). Returns null for every non-Create recipe so the
     * generic extraction path stays untouched for other mods.
     */
    private CreateExtras extractCreateExtras(Recipe<?> recipe) {
        Class<?> cls = recipe.getClass();
        if (Boolean.TRUE.equals(CREATE_PROCESSING_RECIPE.get(cls))) {
            return extractCreateProcessing(recipe, cls);
        }
        if (extendsClassNamed(cls, CREATE_SEQUENCED_ASSEMBLY_CLASS)) {
            return extractCreateSequencedAssembly(recipe, cls);
        }
        return null;
    }

    private CreateExtras extractCreateProcessing(Recipe<?> recipe, Class<?> cls) {
        CreateExtras extras = new CreateExtras();
        extras.processingRecipe = true;
        extras.outputs = new JsonArray();

        // Item results: main output + secondary/byproducts, each with its own chance.
        try {
            Method m = publicMethod(cls, "getRollableResults");
            Object raw = m != null ? m.invoke(recipe) : null;
            if (raw instanceof Iterable<?> results) {
                for (Object out : results) {
                    if (out == null) continue;
                    ItemStack stack = null;
                    try {
                        Method getStack = publicMethod(out.getClass(), "getStack");
                        Object v = getStack != null ? getStack.invoke(out) : null;
                        if (v instanceof ItemStack s) stack = s;
                    } catch (Throwable ignored) {}
                    if (stack == null || stack.isEmpty()) continue;
                    JsonObject o = new JsonObject();
                    o.addProperty("item", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                    o.addProperty("count", Math.max(1, stack.getCount()));
                    try {
                        Method getChance = publicMethod(out.getClass(), "getChance");
                        Object v = getChance != null ? getChance.invoke(out) : null;
                        if (v instanceof Number num) {
                            double chance = Math.round(num.floatValue() * 10000.0d) / 10000.0d;
                            if (chance < 1.0d) o.addProperty("chance", chance);
                        }
                    } catch (Throwable ignored) {}
                    extras.outputs.add(o);
                }
            }
        } catch (Throwable ignored) {}

        // Fluid outputs (e.g. create:mixing/chocolate → create:chocolate 250 mB).
        try {
            Method m = publicMethod(cls, "getFluidResults");
            Object raw = m != null ? m.invoke(recipe) : null;
            if (raw instanceof Iterable<?> results) {
                for (Object el : results) {
                    if (!(el instanceof FluidStack stack) || stack.isEmpty()) continue;
                    ResourceLocation fluidId = BuiltInRegistries.FLUID.getKey(stack.getFluid());
                    if (fluidId == null || "minecraft:empty".equals(fluidId.toString())) continue;
                    JsonObject o = new JsonObject();
                    o.addProperty("id", fluidId.toString());
                    o.addProperty("amount", Math.max(1, stack.getAmount()));
                    o.addProperty("kind", "fluid");
                    extras.fluidOutputs.add(o);
                }
            }
        } catch (Throwable ignored) {}

        // Fluid ingredients (single fluid or fluid tag), emitted separately from item ingredients.
        try {
            Method m = publicMethod(cls, "getFluidIngredients");
            Object raw = m != null ? m.invoke(recipe) : null;
            if (raw instanceof Iterable<?> ingredients) {
                for (Object el : ingredients) {
                    if (!(el instanceof SizedFluidIngredient sized)) continue;
                    JsonObject o = buildFluidIngredientSpec(sized);
                    if (o != null) extras.fluidInputs.add(o);
                }
            }
        } catch (Throwable ignored) {}

        // Processing duration in ticks.
        try {
            Method m = publicMethod(cls, "getProcessingDuration");
            Object v = m != null ? m.invoke(recipe) : null;
            if (v instanceof Integer ticks && ticks > 0) extras.timeTicks = ticks;
        } catch (Throwable ignored) {}

        // Heat requirement ("heated" / "superheated"); "none" is omitted.
        try {
            Method m = publicMethod(cls, "getRequiredHeat");
            Object heat = m != null ? m.invoke(recipe) : null;
            if (heat != null) {
                String name = null;
                Method serialized = publicMethod(heat.getClass(), "getSerializedName");
                if (serialized != null) {
                    Object v = serialized.invoke(heat);
                    if (v instanceof String s) name = s;
                }
                if (name == null) name = heat.toString().toLowerCase(Locale.ROOT);
                if (!name.isEmpty() && !"none".equals(name)) extras.requiredHeat = name;
            }
        } catch (Throwable ignored) {}

        return extras;
    }

    /**
     * FluidSpec JSON for a SizedFluidIngredient. Tag-based ingredients (e.g. c:milk) emit a
     * representative fluid id plus optional "tag" and "alternatives" hints; if the tag resolves
     * to no fluid at all the id falls back to "#<tag>".
     */
    private static JsonObject buildFluidIngredientSpec(SizedFluidIngredient sized) {
        int amount = Math.max(1, sized.amount());
        String tag = null;
        try {
            Object ingredient = sized.ingredient();
            if (ingredient != null) {
                Method tagMethod = publicMethod(ingredient.getClass(), "tag");
                Object tk = tagMethod != null ? tagMethod.invoke(ingredient) : null;
                if (tk instanceof TagKey<?> tagKey) tag = tagKey.location().toString();
            }
        } catch (Throwable ignored) {}

        List<String> ids = new ArrayList<>();
        try {
            FluidStack[] stacks = sized.getFluids();
            if (stacks != null) {
                for (FluidStack stack : stacks) {
                    if (stack == null || stack.isEmpty()) continue;
                    ResourceLocation fluidId = BuiltInRegistries.FLUID.getKey(stack.getFluid());
                    if (fluidId == null) continue;
                    String s = fluidId.toString();
                    if ("minecraft:empty".equals(s) || ids.contains(s)) continue;
                    ids.add(s);
                }
            }
        } catch (Throwable ignored) {}

        JsonObject o = new JsonObject();
        if (!ids.isEmpty()) {
            o.addProperty("id", ids.get(0));
        } else if (tag != null) {
            o.addProperty("id", "#" + tag);
        } else {
            return null;
        }
        o.addProperty("amount", amount);
        o.addProperty("kind", "fluid");
        if (tag != null) o.addProperty("tag", tag);
        if (ids.size() > 1) {
            JsonArray alts = new JsonArray();
            for (int i = 0; i < ids.size() && i < 16; i++) alts.add(ids.get(i));
            o.add("alternatives", alts);
        }
        return o;
    }

    /**
     * Sequenced assembly keeps a weighted result pool; expose every possible output with its
     * normalized probability (e.g. precision mechanism: 120/150 → 0.8, 8/150 → 0.0533, ...).
     */
    private CreateExtras extractCreateSequencedAssembly(Recipe<?> recipe, Class<?> cls) {
        try {
            Field poolField = cls.getField("resultPool");
            Object raw = poolField.get(recipe);
            if (!(raw instanceof List<?> pool) || pool.isEmpty()) return null;
            List<ItemStack> stacks = new ArrayList<>();
            List<Double> weights = new ArrayList<>();
            double total = 0.0d;
            for (Object out : pool) {
                if (out == null) continue;
                ItemStack stack = null;
                double weight = 1.0d;
                try {
                    Method getStack = publicMethod(out.getClass(), "getStack");
                    Object v = getStack != null ? getStack.invoke(out) : null;
                    if (v instanceof ItemStack s) stack = s;
                } catch (Throwable ignored) {}
                try {
                    Method getChance = publicMethod(out.getClass(), "getChance");
                    Object v = getChance != null ? getChance.invoke(out) : null;
                    if (v instanceof Number n) weight = n.floatValue();
                } catch (Throwable ignored) {}
                if (stack == null || stack.isEmpty() || weight <= 0.0d) continue;
                stacks.add(stack);
                weights.add(weight);
                total += weight;
            }
            if (stacks.isEmpty() || total <= 0.0d) return null;
            CreateExtras extras = new CreateExtras();
            extras.outputs = new JsonArray();
            for (int i = 0; i < stacks.size(); i++) {
                ItemStack stack = stacks.get(i);
                JsonObject o = new JsonObject();
                o.addProperty("item", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
                o.addProperty("count", Math.max(1, stack.getCount()));
                double chance = Math.round((weights.get(i) / total) * 10000.0d) / 10000.0d;
                if (chance < 1.0d) o.addProperty("chance", chance);
                extras.outputs.add(o);
            }
            return extras;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void extractOutputsFromCodec(JsonObject c, JsonArray out) {
        String[] singleKeys = {"output", "result", "main_output", "item_output", "secondary_output", "byproduct", "extra_output"};
        for (String k : singleKeys) {
            if (c.has(k)) parseItemSpec(c.get(k), out);
        }
        String[] arrKeys = {"outputs", "results", "item_outputs"};
        for (String k : arrKeys) {
            if (c.has(k) && c.get(k).isJsonArray()) {
                for (JsonElement el : c.getAsJsonArray(k)) parseItemSpec(el, out);
            }
        }
    }

    private void extractInputsFromCodec(JsonObject c, JsonArray inputs) {
        String[] singleKeys = {"input", "ingredient", "item_input", "main_input", "extra_input", "secondary_input", "base", "addition", "template", "mesh", "catalyst"};
        for (String k : singleKeys) {
            if (c.has(k)) parseIngredientSpec(c.get(k), inputs);
        }
        String[] arrKeys = {"inputs", "ingredients", "item_inputs", "item_ingredients"};
        for (String k : arrKeys) {
            if (c.has(k) && c.get(k).isJsonArray()) {
                for (JsonElement el : c.getAsJsonArray(k)) parseIngredientSpec(el, inputs);
            }
        }
    }

    private void parseItemSpec(JsonElement el, JsonArray out) {
        if (el == null || el.isJsonNull()) return;
        if (el.isJsonPrimitive()) {
            String s = el.getAsString();
            if (s.contains(":")) {
                JsonObject o = new JsonObject();
                o.addProperty("item", s);
                o.addProperty("count", 1);
                out.add(o);
            }
            return;
        }
        if (!el.isJsonObject()) return;
        JsonObject obj = el.getAsJsonObject();
        String id = obj.has("id") ? obj.get("id").getAsString()
            : obj.has("item") && obj.get("item").isJsonPrimitive() ? obj.get("item").getAsString()
            : null;
        if (id != null && id.contains(":")) {
            ResourceLocation rl = ResourceLocation.tryParse(id);
            boolean registeredItem = rl != null && BuiltInRegistries.ITEM.containsKey(rl) && BuiltInRegistries.ITEM.get(rl) != Items.AIR;
            boolean hasAmountOnly = obj.has("amount") && !obj.has("count");
            if (hasAmountOnly || !registeredItem) {
                JsonObject o = new JsonObject();
                o.addProperty("item", id);
                int amt = obj.has("amount") && obj.get("amount").isJsonPrimitive() ? obj.get("amount").getAsInt()
                    : obj.has("count") && obj.get("count").isJsonPrimitive() ? obj.get("count").getAsInt() : 1000;
                o.addProperty("amount", Math.max(1, amt));
                o.addProperty("count", 1);
                o.addProperty("_isChemical", true);
                boolean isFluid = rl != null && BuiltInRegistries.FLUID.containsKey(rl) && !id.startsWith("mekanism:");
                o.addProperty("_kind", isFluid ? "fluid" : "chemical");
                out.add(o);
                return;
            }
            JsonObject o = new JsonObject();
            o.addProperty("item", id);
            int cnt = obj.has("count") && obj.get("count").isJsonPrimitive() ? obj.get("count").getAsInt() : 1;
            o.addProperty("count", Math.max(1, cnt));
            if (obj.has("chance") && obj.get("chance").isJsonPrimitive()) {
                o.addProperty("chance", obj.get("chance").getAsDouble());
            }
            out.add(o);
        } else if (obj.has("item") && obj.get("item").isJsonObject()) {
            parseItemSpec(obj.get("item"), out);
        } else if (obj.has("stack") && obj.get("stack").isJsonObject()) {
            parseItemSpec(obj.get("stack"), out);
        }
    }

    private void parseIngredientSpec(JsonElement el, JsonArray inputs) {
        if (el == null || el.isJsonNull()) return;
        if (el.isJsonPrimitive()) {
            String s = el.getAsString();
            if (s.contains(":")) {
                JsonObject o = new JsonObject();
                o.addProperty("item", s);
                o.addProperty("count", 1);
                inputs.add(o);
            }
            return;
        }
        if (!el.isJsonObject()) return;
        JsonObject obj = el.getAsJsonObject();
        int cnt = obj.has("count") && obj.get("count").isJsonPrimitive() ? obj.get("count").getAsInt()
            : obj.has("amount") && obj.get("amount").isJsonPrimitive() ? obj.get("amount").getAsInt() : 1;
        if (obj.has("item") && obj.get("item").isJsonPrimitive()) {
            JsonObject o = new JsonObject();
            o.addProperty("item", obj.get("item").getAsString());
            o.addProperty("count", Math.max(1, cnt));
            inputs.add(o);
        } else if (obj.has("tag") && obj.get("tag").isJsonPrimitive()) {
            String tagStr = obj.get("tag").getAsString();
            JsonObject o = new JsonObject();
            o.addProperty("tag", tagStr);
            o.addProperty("count", Math.max(1, cnt));
            try {
                ResourceLocation trl = ResourceLocation.tryParse(tagStr);
                if (trl != null) {
                    var tagKey = net.minecraft.tags.TagKey.create(net.minecraft.core.registries.Registries.ITEM, trl);
                    var namedOpt = BuiltInRegistries.ITEM.getTag(tagKey);
                    if (namedOpt.isPresent()) {
                        JsonArray alts = new JsonArray();
                        for (var holder : namedOpt.get()) {
                            String itemId = BuiltInRegistries.ITEM.getKey(holder.value()).toString();
                            if (!o.has("item")) o.addProperty("item", itemId);
                            alts.add(itemId);
                            if (alts.size() >= 6) break;
                        }
                        if (!alts.isEmpty()) o.add("alternatives", alts);
                    }
                }
            } catch (Throwable ignored) {}
            inputs.add(o);
        } else if (obj.has("ingredient")) {
            parseIngredientSpec(obj.get("ingredient"), inputs);
        } else if (obj.has("base")) {
            parseIngredientSpec(obj.get("base"), inputs);
        }
    }

    private void attachExtrasFromCodec(JsonObject c, JsonObject rObj) {
        if (c.has("energy") && c.get("energy").isJsonPrimitive()) {
            rObj.addProperty("energyFe", c.get("energy").getAsInt());
        } else if (c.has("energy_required") && c.get("energy_required").isJsonPrimitive()) {
            rObj.addProperty("energyFe", c.get("energy_required").getAsInt());
        }
        if (c.has("duration") && c.get("duration").isJsonPrimitive()) {
            rObj.addProperty("timeTicks", c.get("duration").getAsInt());
        } else if (c.has("cookingtime") && c.get("cookingtime").isJsonPrimitive()) {
            rObj.addProperty("timeTicks", c.get("cookingtime").getAsInt());
        } else if (c.has("time") && c.get("time").isJsonPrimitive()) {
            rObj.addProperty("timeTicks", c.get("time").getAsInt());
        }
        String cat = rObj.has("category") ? rObj.get("category").getAsString().toLowerCase() : "";
        boolean isChemCategory = cat.contains("chemical") || cat.contains("infus") || cat.contains("oxidiz")
            || cat.contains("dissolut") || cat.contains("activat") || cat.contains("centrifug") || cat.contains("separat");

        JsonArray fi = new JsonArray();
        String[] fluidInKeys = {"fluid_input", "chemical_input", "gas_input", "infusion_input", "slurry_input", "pigment_input"};
        for (String k : fluidInKeys) {
            if (c.has(k) && c.get(k).isJsonObject()) {
                boolean chem = !k.startsWith("fluid") || isChemCategory;
                parseFluidSpec(c.getAsJsonObject(k), fi, chem ? "chemical" : "fluid");
            }
        }
        String[] fluidInArrKeys = {"fluid_inputs", "chemical_inputs"};
        for (String k : fluidInArrKeys) {
            if (c.has(k) && c.get(k).isJsonArray()) {
                boolean chem = k.startsWith("chemical") || isChemCategory;
                for (JsonElement el : c.getAsJsonArray(k)) {
                    if (el.isJsonObject()) parseFluidSpec(el.getAsJsonObject(), fi, chem ? "chemical" : "fluid");
                }
            }
        }
        if (!fi.isEmpty()) rObj.add("fluidInputs", fi);

        JsonArray fo = new JsonArray();
        String[] fluidOutKeys = {"fluid_output", "chemical_output", "gas_output", "slurry_output", "pigment_output"};
        for (String k : fluidOutKeys) {
            if (c.has(k) && c.get(k).isJsonObject()) {
                boolean chem = !k.startsWith("fluid") || isChemCategory;
                parseFluidSpec(c.getAsJsonObject(k), fo, chem ? "chemical" : "fluid");
            }
        }
        String[] fluidOutArrKeys = {"fluid_outputs", "chemical_outputs"};
        for (String k : fluidOutArrKeys) {
            if (c.has(k) && c.get(k).isJsonArray()) {
                boolean chem = k.startsWith("chemical") || isChemCategory;
                for (JsonElement el : c.getAsJsonArray(k)) {
                    if (el.isJsonObject()) parseFluidSpec(el.getAsJsonObject(), fo, chem ? "chemical" : "fluid");
                }
            }
        }
        if (!fo.isEmpty()) rObj.add("fluidOutputs", fo);
    }

    private void parseFluidSpec(JsonObject f, JsonArray arr, String defaultKind) {
        String id = f.has("id") && f.get("id").isJsonPrimitive() ? f.get("id").getAsString()
            : f.has("fluid") && f.get("fluid").isJsonPrimitive() ? f.get("fluid").getAsString()
            : f.has("chemical") && f.get("chemical").isJsonPrimitive() ? f.get("chemical").getAsString()
            : f.has("gas") && f.get("gas").isJsonPrimitive() ? f.get("gas").getAsString()
            : f.has("infuse_type") && f.get("infuse_type").isJsonPrimitive() ? f.get("infuse_type").getAsString()
            : f.has("tag") && f.get("tag").isJsonPrimitive() ? f.get("tag").getAsString()
            : null;
        if (id == null && f.has("ingredient") && f.get("ingredient").isJsonObject()) {
            JsonObject inner = f.getAsJsonObject("ingredient");
            id = inner.has("chemical") ? inner.get("chemical").getAsString()
                : inner.has("fluid") ? inner.get("fluid").getAsString()
                : inner.has("id") ? inner.get("id").getAsString()
                : inner.has("tag") ? inner.get("tag").getAsString() : null;
        }
        if (id != null && id.contains(":")) {
            JsonObject o = new JsonObject();
            o.addProperty("id", id);
            o.addProperty("amount", f.has("amount") && f.get("amount").isJsonPrimitive() ? f.get("amount").getAsInt() : 1000);
            String kind = (f.has("chemical") || f.has("gas") || f.has("infuse_type") || "chemical".equals(defaultKind))
                ? "chemical" : "fluid";
            o.addProperty("kind", kind);
            arr.add(o);
        }
    }
}
