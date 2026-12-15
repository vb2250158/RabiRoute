package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.HashSet;
import java.util.Arrays;

/** Shared between phone and Glass3. Both renderers use logical 480 × 640 coordinates. ROWS imports earlier layouts. */
public final class GlassWidgets {
    private GlassWidgets() {}
    public static final String CHANNEL = "rabi_widgets_v1", REPLY = "rabi_widgets_reply_v1";
    public static final String PREFIX = "RABI_WIDGETS:";
    public static final int[] ROWS = {80,132,184,408,460,512};
    public static final String[] KEYS = {"agent","question","reply","delivery","voice","record","clock","battery","pet","phoneBattery"};
    public static final String[] NAMES = {"Agent 动态","待我回答","收到回复","发送状态","语音转写","记录状态","时间","眼镜电量","桌宠","手机电量"};
    public static final String DEFAULT = "[{\"k\":\"agent\",\"row\":0},{\"k\":\"question\",\"row\":4},{\"k\":\"reply\",\"row\":5}]";

    // The native SDK has no color capability flag. Match known product names only.
    public static String profile(String name) {
        if (name == null) return "";
        String normalized = name.toLowerCase(java.util.Locale.ROOT).replaceAll("[ _-]", "");
        if (normalized.equals("rokidcolor") || normalized.equals("乐奇全彩眼镜")) return "color";
        if (normalized.matches("rokidglasses[12]?|glass3|乐奇眼镜[12]?")) return "mono";
        return "";
    }

    // Allow overscan on every side. Bound only malformed or unreasonably large coordinates.
    private static int coordinate(JSONObject item, String key) throws org.json.JSONException {
        Object value=item.get(key);
        if (value instanceof Number) {
            double n=((Number)value).doubleValue();
            if (n>=-4096 && n<=4096 && n==Math.rint(n)) return (int)n;
        }
        throw new org.json.JSONException("Invalid widget coordinate");
    }

    public static boolean visible(JSONObject item) {
        int x=item.optInt("x"), y=item.optInt("y");
        return x<480 && y<640 && x+width(item)>0 && y+48>0;
    }

    public static int width(JSONObject item) {
        int size=item.optInt("size",24);
        String key=item.optString("k");
        if ("pet".equals(key)) return item.optBoolean("brief")?56:256;
        if ("clock".equals(key)) return size*4+32;
        if ("battery".equals(key) || "phoneBattery".equals(key)) return size*4+24;
        if (item.optBoolean("brief")) return "agent".equals(key)?size*3+20:Math.max(56,size+24);
        return Math.min(456,size*11+32);
    }

    // Compact live frames carry geometry only. A draft may contain an unbound pet.
    public static JSONArray preview(JSONArray rows) throws org.json.JSONException {
        if (rows.length()>KEYS.length) throw new org.json.JSONException("Too many widgets");
        JSONArray result=new JSONArray();
        for(int i=0;i<rows.length();i++) {
            JSONArray row=rows.getJSONArray(i);
            if(row.length()!=5) throw new org.json.JSONException("Invalid preview row");
            result.put(new JSONObject().put("k",row.getString(0)).put("x",row.get(1)).put("y",row.get(2))
                .put("size",row.getInt(3)).put("brief",row.getBoolean(4)));
        }
        return checked(result,true);
    }

    public static JSONArray layout(String raw) throws org.json.JSONException {
        return checked(new JSONArray(raw),false);
    }

    private static JSONArray checked(JSONArray list,boolean preview) throws org.json.JSONException {
        HashSet<String> keys = new HashSet<>();
        for (int i=0; i<list.length(); i++) {
            JSONObject item = list.getJSONObject(i);
            String key = item.getString("k");

            int size = item.optInt("size",24);
            boolean fixed = key.equals("clock") || key.equals("battery") || key.equals("phoneBattery") || key.equals("pet");
            int time = fixed ? 0 : item.optInt("seconds",5);
            if (!Arrays.asList(KEYS).contains(key) || !keys.add(key) ||
                    (size != 20 && size != 24 && size != 28) ||
                    (time != 3 && time != 5 && time != 10 && !(fixed && time == 0)))
                throw new org.json.JSONException("Invalid widget layout");
            item.put("size",size).put("seconds",time)
                    .put("brief",item.optBoolean("brief",key.equals("delivery") || key.equals("record") || key.equals("agent")));
            if (!preview && "pet".equals(key)) {
                if (!item.optString("binding").matches("[0-9a-f]{64}") ||
                        (item.has("computer") && !item.optString("computer").matches("[0-9a-f]{64}")))
                    throw new org.json.JSONException("Missing pet binding");
            }
            int w=width(item);
            if (!item.has("x") && !item.has("y")) {
                int row=item.getInt("row");
                if (row<0 || row>=ROWS.length) throw new org.json.JSONException("Unknown row");
                item.put("x",item.optBoolean("right")?468-w:12).put("y",ROWS[row]);
            }
            item.put("x",coordinate(item,"x")).put("y",coordinate(item,"y"));
            item.remove("row");
            item.remove("right");
        }
        return list;
    }
}
