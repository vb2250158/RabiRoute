package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Objects;

/** Keyed, ordered changes between two saved layouts. Live drafts use GlassWidgets.preview. */
public final class WidgetDelta {
    private WidgetDelta() {}

    private static LinkedHashMap<String, JSONObject> index(JSONArray input) throws JSONException {
        if (input == null || input.length() > GlassWidgets.MAX_ITEMS)
            throw new JSONException("Invalid widget count");
        JSONArray items = GlassWidgets.layout(input.toString());
        LinkedHashMap<String, JSONObject> result = new LinkedHashMap<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.getJSONObject(i);
            result.put(GlassWidgets.id(item), item);
        }
        return result;
    }

    // Saved widget fields are scalar. JSONObject key order varies across Android and the JVM.
    private static boolean sameFields(JSONObject a, JSONObject b) {
        if (a == null || a.length() != b.length()) return false;
        for (Iterator<String> it = a.keys(); it.hasNext();) {
            String key = it.next();
            if (!b.has(key) || !Objects.equals(a.opt(key), b.opt(key))) return false;
        }
        return true;
    }

    /** Returns {} for identical layouts. Replacements keep their slot, additions append by default. */
    public static JSONObject diff(JSONArray before, JSONArray after) throws JSONException {
        LinkedHashMap<String, JSONObject> current = index(before), target = index(after);
        JSONArray put = new JSONArray(), drop = new JSONArray();
        for (Iterator<String> it = current.keySet().iterator(); it.hasNext();) {
            String key = it.next();
            if (!target.containsKey(key)) {
                drop.put(key);
                it.remove();
            }
        }
        for (String key : target.keySet()) {
            JSONObject item = target.get(key);
            if (!sameFields(current.put(key, item), item)) put.put(item);
        }
        ArrayList<String> order = new ArrayList<>(target.keySet());
        boolean reordered = !order.equals(new ArrayList<>(current.keySet()));
        JSONObject patch = new JSONObject();
        if (put.length() == 0 && drop.length() == 0 && !reordered) return patch;
        patch.put("put", put).put("drop", drop);
        if (reordered) patch.put("order", new JSONArray(order));
        return patch;
    }

    /** Validates the entire change on a copy. A rejected patch leaves the saved layout untouched. */
    public static JSONArray apply(JSONArray before, JSONObject patch) throws JSONException {
        if (patch == null) throw new JSONException("Missing widget patch");
        LinkedHashMap<String, JSONObject> current = index(before);
        if (patch.length() == 0) return new JSONArray(current.values());
        JSONArray put = patch.getJSONArray("put"), drop = patch.getJSONArray("drop");
        JSONArray order = patch.has("order") ? patch.getJSONArray("order") : null;
        if (patch.length() != (order == null ? 2 : 3) || drop.length() > current.size())
            throw new JSONException("Invalid widget patch");
        HashSet<String> removed = new HashSet<>();
        for (int i = 0; i < drop.length(); i++) {
            String key = drop.getString(i);
            if (current.remove(key) == null) throw new JSONException("Invalid widget removal");
            removed.add(key);
        }
        LinkedHashMap<String, JSONObject> replacements = index(put);
        for (String key : replacements.keySet()) {
            if (removed.contains(key)) throw new JSONException("Conflicting widget changes");
        }
        current.putAll(replacements);
        if (current.size() > GlassWidgets.MAX_ITEMS) throw new JSONException("Too many widgets");
        if (order == null) return new JSONArray(current.values());
        if (order.length() != current.size()) throw new JSONException("Incomplete widget order");
        JSONArray sorted = new JSONArray();
        for (int i = 0; i < order.length(); i++) {
            JSONObject item = current.remove(order.getString(i));
            if (item == null) throw new JSONException("Invalid widget order");
            sorted.put(item);
        }
        return sorted;
    }

    private static JSONObject visiblePet(JSONArray items, String id) {
        if (items == null) return null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && "pet".equals(item.optString("k"))
                    && GlassWidgets.id(item).equals(id) && GlassWidgets.visible(item))
                return item;
        }
        return null;
    }

    /** Moving a visible pet does not invalidate its current animation or dialogue. */
    public static boolean samePet(JSONArray before, JSONArray after) {
        return samePet(before, after, "pet");
    }

    public static boolean samePet(JSONArray before, JSONArray after, String id) {
        JSONObject a = visiblePet(before, id), b = visiblePet(after, id);
        return a != null && b != null && !a.optString("binding").isEmpty()
                && a.optString("binding").equals(b.optString("binding"))
                && a.optString("computer").equals(b.optString("computer"))
                && a.optBoolean("brief") == b.optBoolean("brief");
    }
}
