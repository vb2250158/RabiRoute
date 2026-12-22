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
    // Sixteen rows including pet style codes fit in 855 ASCII bytes before the live envelope.
    public static final int MAX_ITEMS = 16;
    private static final int[] PET_SIZES = {36,48,64,80};
    public static final int[] ROWS = {80,132,184,408,460,512};
    // Built-ins have a default instance named after the key. Installed cards always need an explicit ID.
    public static final String[] KEYS = {"agent","question","reply","delivery","voice","record","clock","battery","pet","phoneBattery","completed"};
    public static final String[] NAMES = {"Agent 动态","Agent 待答","收到回复","发送状态","语音助手","记录状态","时间","眼镜电量","桌宠","手机电量","任务完成通知"};
    public static final String DEFAULT = "[{\"k\":\"agent\",\"row\":0},{\"k\":\"question\",\"x\":12,\"y\":448},{\"k\":\"reply\",\"x\":12,\"y\":520}]";

    // The native SDK has no color capability flag. Match known product names only.
    public static String profile(String name) {
        if (name == null) return "";
        String normalized = name.toLowerCase(java.util.Locale.ROOT).replaceAll("[ _-]", "");
        if (normalized.equals("rokidcolor") || normalized.equals("乐奇全彩眼镜")) return "color";
        if (normalized.matches("rokidglasses[12]?|glass3|乐奇眼镜[12]?")) return "mono";
        return "";
    }

    private static int boundedInt(JSONObject item, String key, int min, int max) throws org.json.JSONException {
        return boundedInt(item.get(key), key, min, max);
    }

    private static int boundedInt(Object value, String key, int min, int max) throws org.json.JSONException {
        if (value instanceof Number) {
            double n=((Number)value).doubleValue();
            if (n>=min && n<=max && n==Math.rint(n)) return (int)n;
        }
        throw new org.json.JSONException("Invalid widget "+key);
    }

    public static String id(JSONObject item) {
        String key=item.optString("k");
        return "pet".equals(key) || "card".equals(key) ? item.optString("id",key) : key;
    }

    // Match desktop widget_position nearest origin, including ties and intentional overscan.
    public static int anchor(int origin,int span,int viewport) {
        float space=viewport-span;
        float start=Math.abs(origin),middle=Math.abs(origin-space/2),end=Math.abs(origin-space);
        if(start<=middle && start<=end)return -1;
        return middle<=end?0:1;
    }

    public static boolean visible(JSONObject item) {
        int x=item.optInt("x"), y=item.optInt("y");
        return x<480 && y<640 && x+width(item)>0 && y+height(item)>0;
    }

    public static float scaleFactor(JSONObject item) {
        return item.optInt("scale",100)/100f;
    }

    public static int width(JSONObject item) {
        return Math.round(baseWidth(item)*scaleFactor(item));
    }

    public static int height(JSONObject item) {
        return Math.round(baseHeight(item)*scaleFactor(item));
    }

    // A compact view is temporary. Keep the saved detail choice for the larger sizes.
    public static boolean isBrief(JSONObject item) {
        return item.optBoolean("brief") || (item.optInt("scale",100)==75 && !"pet".equals(item.optString("k")));
    }

    public static boolean petBubble(JSONObject item) {
        return !isBrief(item) && item.optInt("scale",100)!=75;
    }

    private static boolean desktopBubble(JSONObject item) {
        return petBubble(item) && "desktop".equals(item.optString("bubble"));
    }

    public static int agentRows(JSONObject item) {
        if (isBrief(item)) return 0;
        int rows=item.optInt("rows",0);
        if (rows>=1 && rows<=5) return rows;
        int scale=item.optInt("scale",100);
        return scale==130?3:scale>=115?2:1;
    }

    public static int agentPitch(JSONObject item) {
        return item.optInt("size",24)+34;
    }

    public static int baseHeight(JSONObject item) {
        String key=item.optString("k");
        int scale=item.optInt("scale",100);
        switch (key) {
            case "card": return isBrief(item)?36:76;
            case "pet": return item.optInt("petSize",48)+(desktopBubble(item)?72:0);
            case "agent": return isBrief(item)?40:36+agentPitch(item)*agentRows(item);
            case "clock": return scale>=115?66:40;
            case "battery": case "phoneBattery": return scale==130?52:36;
            default:
                if(isBrief(item))return 40;
                if(scale<100)return 44;
                if("question".equals(key))return scale==130?120:scale==115?98:64;
                if("completed".equals(key))return scale==130?90:scale==115?64:44;
                return scale==130 && ("reply".equals(key)||"voice".equals(key))?90:64;
        }
    }

    // Rendering uses the original geometry under a single scale about the widget origin.
    public static int baseWidth(JSONObject item) {
        int size=item.optInt("size",24);
        String key=item.optString("k");
        if ("card".equals(key)) return 240;
        int scale=item.optInt("scale",100);
        if ("pet".equals(key)) {
            int petSize=item.optInt("petSize",48);
            if (!petBubble(item)) return petSize+8;
            return desktopBubble(item)?208:petSize+164;
        }
        if ("clock".equals(key)) return scale==75?78:Math.max(106,size*4+10);
        if ("battery".equals(key) || "phoneBattery".equals(key)) return Math.round(size*3.65f)+9;
        if (isBrief(item)) return "agent".equals(key)?size*3+20:Math.max(56,size+24);
        if ("agent".equals(key)) return scale==130?338:scale==115?292:300;
        if ("voice".equals(key)&&scale==100)return 230;
        if ("delivery".equals(key)||"record".equals(key))return 256;
        return scale==130?328:304;
    }

    // Compact live frames carry geometry only. A draft may contain an unbound pet.
    public static JSONArray preview(JSONArray rows) throws org.json.JSONException {
        if (rows.length()>MAX_ITEMS) throw new org.json.JSONException("Too many widgets");
        JSONArray result=new JSONArray();
        for(int i=0;i<rows.length();i++) {
            JSONArray row=rows.getJSONArray(i);
            if(row.length()<5 || row.length()>9) throw new org.json.JSONException("Invalid preview row");
            JSONObject item=new JSONObject().put("k",row.getString(0)).put("x",row.get(1)).put("y",row.get(2))
                .put("size",row.getInt(3)).put("brief",row.getBoolean(4));
            if(row.length()>=6) item.put("scale",row.get(5));
            if(row.length()>=7) item.put("rows",row.get(6));
            if(row.length()>=8) item.put("id",row.get(7));
            if(row.length()==9) {
                if (!"pet".equals(item.getString("k"))) throw new org.json.JSONException("Unexpected pet style");
                int style=boundedInt(row.get(8),"pet style",0,7);
                item.put("petSize", PET_SIZES[style%4]).put("bubble",style>=4?"desktop":"simple");
            }
            result.put(item);
        }
        return checked(result,true);
    }

    public static JSONArray layout(String raw) throws org.json.JSONException {
        return checked(new JSONArray(raw),false);
    }

    private static JSONArray checked(JSONArray list,boolean preview) throws org.json.JSONException {
        if (list.length()>MAX_ITEMS) throw new org.json.JSONException("Too many widgets");
        HashSet<String> ids = new HashSet<>();
        for (int i=0; i<list.length(); i++) {
            JSONObject item = list.getJSONObject(i);
            String key = item.getString("k");
            boolean card = "card".equals(key);
            if (card) {
                if (!GlassCard.isId(item.optString("id"))) throw new org.json.JSONException("Invalid card id");
            } else if (item.has("id")) {
                Object id=item.get("id");
                if (key.equals(id)) item.remove("id"); // Keep the original single-instance wire format.
                else if (!"pet".equals(key) || !(id instanceof String) || !((String)id).matches("pet-[0-9]{1,9}"))
                    throw new org.json.JSONException("Invalid widget id");
            }

            int size = item.optInt("size",24);
            int scale = item.has("scale")?boundedInt(item,"scale",75,130):100;
            if (scale!=75 && scale!=90 && scale!=100 && scale!=115 && scale!=130)
                throw new org.json.JSONException("Invalid widget scale");
            boolean fixed = card || key.equals("clock") || key.equals("battery") || key.equals("phoneBattery") || key.equals("pet");
            int time = fixed ? 0 : item.optInt("seconds",5);
            if ((!card && !Arrays.asList(KEYS).contains(key)) || !ids.add(id(item)) ||
                    (size != 20 && size != 24 && size != 28) ||
                    (time != 3 && time != 5 && time != 10 && !(fixed && time == 0)))
                throw new org.json.JSONException("Invalid widget layout");
            item.put("size",size).put("seconds",time).put("scale",scale)
                    .put("brief",item.optBoolean("brief",key.equals("delivery") || key.equals("record")));
            if ("agent".equals(key)) {
                item.put("rows",item.has("rows")?boundedInt(item,"rows",0,5):0);
                if (!preview) {
                    if (item.has("rotate") && !(item.get("rotate") instanceof Boolean))
                        throw new org.json.JSONException("Invalid agent rotation");
                    item.put("rotate",item.optBoolean("rotate",true));
                }
            } else if (item.has("rows")) {
                boundedInt(item,"rows",0,0);
                item.remove("rows");
            }
            if ("pet".equals(key)) {
                int petSize=item.has("petSize")?boundedInt(item,"petSize",36,80):48;
                Object bubble=item.has("bubble")?item.get("bubble"):"simple";
                if (Arrays.binarySearch(PET_SIZES,petSize)<0 ||
                        (!"simple".equals(bubble) && !"desktop".equals(bubble)))
                    throw new org.json.JSONException("Invalid pet style");
                item.put("petSize",petSize).put("bubble",bubble);
                if (!preview && (!item.optString("binding").matches("[0-9a-f]{64}") ||
                        (item.has("computer") && !item.optString("computer").matches("[0-9a-f]{64}"))))
                    throw new org.json.JSONException("Missing pet binding");
            }
            int w=width(item);
            if (!item.has("x") && !item.has("y")) {
                int row=item.getInt("row");
                if (row<0 || row>=ROWS.length) throw new org.json.JSONException("Unknown row");
                item.put("x",item.optBoolean("right")?468-w:12).put("y",ROWS[row]);
            }
            // Allow overscan on every side while bounding malformed coordinates.
            item.put("x",boundedInt(item,"x",-4096,4096)).put("y",boundedInt(item,"y",-4096,4096));
            item.remove("row");
            item.remove("right");
        }
        return list;
    }
}
