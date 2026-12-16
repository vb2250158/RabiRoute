package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;

/** Resolve a single page, never attributing another session to the first computer. */
public final class GlassSessionRows {
    public final String title, pc, label, provider;

    private GlassSessionRows(String title, String pc, String label, String provider) {
        this.title=title;
        this.pc=pc;
        this.label=label;
        this.provider=provider;
    }

    private static String cell(JSONArray row, int index) {
        Object value=row==null?null:row.opt(index);
        return value instanceof String?((String)value).trim():"";
    }

    public static GlassSessionRows[] read(JSONObject command) {
        JSONArray titles=command.optJSONArray("titles"), refs=command.optJSONArray("refs");
        JSONArray sources=command.optJSONArray("srcs");
        int size=titles==null || titles.length()==0?1:titles.length();
        GlassSessionRows[] result=new GlassSessionRows[size];
        for(int n=0;n<size;n++) {
            String title=cell(titles,n);
            if(n==0 && title.isEmpty())title=command.optString("text");
            int ref=refs==null?-1:refs.optInt(n,-1);
            JSONArray row=ref<0 || sources==null?null:sources.optJSONArray(ref);
            String pc=cell(row,0), label=cell(row,1), provider=cell(row,2);
            if(n==0 && pc.isEmpty() && label.isEmpty())pc=command.optString("source");
            result[n]=new GlassSessionRows(title,pc,label,provider);
        }
        return result;
    }
}
