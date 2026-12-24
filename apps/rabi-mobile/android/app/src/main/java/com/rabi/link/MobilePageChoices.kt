package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ListView
import com.rabi.link.RabiMobileUi as Ui

internal fun EditText.onChange(action: (String) -> Unit) {
    addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) = action(s?.toString().orEmpty())
    })
}

internal fun <T> mobilePageChoice(host: Activity, title: String, entries: List<Pair<T, String>>, accept: (T) -> Unit): AlertDialog {
    fun dp(value: Int) = Ui.dp(host, value)
    val search = Ui.input(host, "搜索" + title)
    val list = ListView(host)
    val empty = Ui.note(host, "没有匹配项")
    val container = LinearLayout(host).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(12), dp(16), 0)
        addView(search)
        addView(list, LinearLayout.LayoutParams(-1, minOf(dp(52) * entries.size.coerceIn(1, 7),
            host.resources.displayMetrics.heightPixels / 3)))
        addView(empty)
    }
    val dialog = AlertDialog.Builder(host).setTitle(title).setView(container).setNegativeButton("取消", null).create()
    fun filter(query: String) {
        val filtered = entries.filter { it.second.contains(query.trim(), ignoreCase = true) }
        list.adapter = ArrayAdapter(host, android.R.layout.simple_list_item_1, filtered.map { it.second })
        empty.visibility = if (filtered.isEmpty()) View.VISIBLE else View.GONE
        list.setOnItemClickListener { _, _, position, _ -> dialog.dismiss(); accept(filtered[position].first) }
    }
    search.onChange(::filter)
    filter("")
    dialog.show()
    return dialog
}
