package dev.webmodpacks.bridge.adapter;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.neoforged.fml.ModList;

import java.lang.reflect.Method;
import java.util.List;

/**
 * Reflection helper to decode AE2 1.21.1 encoded crafting/stonecutting/smithing/processing
 * patterns into compact JSON metadata for the Web UI (icon override + kind badge + tooltip).
 */
public final class Ae2PatternMetadata {
    private static volatile boolean initialized = false;
    private static volatile boolean available = false;
    private static Method isEncodedMethod;
    private static Method decodeMethod;
    private static Method getPrimaryOutputMethod;
    private static Method getOutputsMethod;
    private static Method getInputsMethod;
    private static Method gsWhatMethod;
    private static Method gsAmountMethod;
    private static Method inputPossibleMethod;
    private static Method inputMultiplierMethod;
    private static Class<?> aeItemKeyCls;
    private static Method aeItemGetItemMethod;
    private static Class<?> aeFluidKeyCls;
    private static Method aeFluidGetFluidMethod;

    private Ae2PatternMetadata() {}

    private static void ensureInit() {
        if (initialized) return;
        initialized = true;
        if (!ModList.get().isLoaded("ae2")) return;
        try {
            Class<?> helperCls = Class.forName("appeng.api.crafting.PatternDetailsHelper");
            Class<?> detailsCls = Class.forName("appeng.api.crafting.IPatternDetails");
            Class<?> gsCls = Class.forName("appeng.api.stacks.GenericStack");
            Class<?> iInputCls = Class.forName("appeng.api.crafting.IPatternDetails$IInput");

            isEncodedMethod = helperCls.getMethod("isEncodedPattern", ItemStack.class);
            decodeMethod = helperCls.getMethod("decodePattern", ItemStack.class, Level.class);
            getPrimaryOutputMethod = detailsCls.getMethod("getPrimaryOutput");
            getOutputsMethod = detailsCls.getMethod("getOutputs");
            getInputsMethod = detailsCls.getMethod("getInputs");
            gsWhatMethod = gsCls.getMethod("what");
            gsAmountMethod = gsCls.getMethod("amount");
            inputPossibleMethod = iInputCls.getMethod("getPossibleInputs");
            inputMultiplierMethod = iInputCls.getMethod("getMultiplier");

            aeItemKeyCls = Class.forName("appeng.api.stacks.AEItemKey");
            aeItemGetItemMethod = aeItemKeyCls.getMethod("getItem");
            try {
                aeFluidKeyCls = Class.forName("appeng.api.stacks.AEFluidKey");
                aeFluidGetFluidMethod = aeFluidKeyCls.getMethod("getFluid");
            } catch (Throwable ignored) {}
            available = true;
        } catch (Throwable ignored) {
            available = false;
        }
    }

    public static boolean isEncodedPattern(ItemStack stack) {
        if (stack == null || stack.isEmpty()) return false;
        ensureInit();
        if (!available) return false;
        try {
            return Boolean.TRUE.equals(isEncodedMethod.invoke(null, stack));
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static String extractKeyId(Object aeKey) {
        if (aeKey == null) return null;
        try {
            if (aeItemKeyCls != null && aeItemKeyCls.isInstance(aeKey)) {
                Item item = (Item) aeItemGetItemMethod.invoke(aeKey);
                if (item != null) return BuiltInRegistries.ITEM.getKey(item).toString();
            }
            if (aeFluidKeyCls != null && aeFluidKeyCls.isInstance(aeKey)) {
                Object fluid = aeFluidGetFluidMethod.invoke(aeKey);
                if (fluid instanceof net.minecraft.world.level.material.Fluid f) {
                    return BuiltInRegistries.FLUID.getKey(f).toString();
                }
            }
            Method getId = aeKey.getClass().getMethod("getId");
            Object id = getId.invoke(aeKey);
            if (id != null) return id.toString();
        } catch (Throwable ignored) {}
        return null;
    }

    public static JsonObject describe(ItemStack stack, Level level) {
        if (stack == null || stack.isEmpty() || level == null) return null;
        ensureInit();
        if (!available) return null;
        try {
            if (!Boolean.TRUE.equals(isEncodedMethod.invoke(null, stack))) return null;
            Object details = decodeMethod.invoke(null, stack, level);
            if (details == null) return null;

            String clsName = details.getClass().getSimpleName();
            String kind;
            boolean isCrafting;
            if (clsName.contains("Processing")) {
                kind = "processing";
                isCrafting = false;
            } else if (clsName.contains("Stonecutting")) {
                kind = "stonecutting";
                isCrafting = true;
            } else if (clsName.contains("Smithing")) {
                kind = "smithing";
                isCrafting = true;
            } else {
                kind = "crafting";
                isCrafting = true;
            }

            String primaryOutput = "";
            long primaryCount = 1;
            Object primary = getPrimaryOutputMethod.invoke(details);
            if (primary != null) {
                String pid = extractKeyId(gsWhatMethod.invoke(primary));
                if (pid != null) primaryOutput = pid;
                primaryCount = Math.max(1L, ((Number) gsAmountMethod.invoke(primary)).longValue());
            }

            JsonArray outputsArr = new JsonArray();
            Object outputsObj = getOutputsMethod.invoke(details);
            if (outputsObj instanceof List<?> outs) {
                for (Object gs : outs) {
                    if (gs == null) continue;
                    String oid = extractKeyId(gsWhatMethod.invoke(gs));
                    long oamt = ((Number) gsAmountMethod.invoke(gs)).longValue();
                    if (oid != null && oamt > 0) {
                        JsonObject oo = new JsonObject();
                        oo.addProperty("id", oid);
                        oo.addProperty("count", oamt);
                        outputsArr.add(oo);
                        if (primaryOutput.isEmpty()) {
                            primaryOutput = oid;
                            primaryCount = oamt;
                        }
                    }
                }
            }

            JsonArray inputsArr = new JsonArray();
            Object inputsObj = getInputsMethod.invoke(details);
            if (inputsObj instanceof Object[] inps) {
                for (Object inp : inps) {
                    if (inp == null) continue;
                    Object possObj = inputPossibleMethod.invoke(inp);
                    long mult = Math.max(1L, ((Number) inputMultiplierMethod.invoke(inp)).longValue());
                    if (possObj instanceof Object[] poss && poss.length > 0 && poss[0] != null) {
                        String iid = extractKeyId(gsWhatMethod.invoke(poss[0]));
                        long iamt = Math.max(1L, ((Number) gsAmountMethod.invoke(poss[0])).longValue()) * mult;
                        if (iid != null) {
                            JsonObject io = new JsonObject();
                            io.addProperty("id", iid);
                            io.addProperty("count", iamt);
                            inputsArr.add(io);
                        }
                    }
                }
            }

            JsonObject meta = new JsonObject();
            meta.addProperty("kind", kind);
            meta.addProperty("isCrafting", isCrafting);
            meta.addProperty("primaryOutput", primaryOutput);
            meta.addProperty("primaryCount", primaryCount);
            meta.add("outputs", outputsArr);
            meta.add("inputs", inputsArr);
            return meta;
        } catch (Throwable ignored) {
            return null;
        }
    }
}
