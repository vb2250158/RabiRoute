package com.rabi.link

import com.rabi.link.modules.rokid.GlassCardInstaller.MAX_BYTES
import org.json.JSONTokener

/** The PC renders PersonaAgentSessions with ChatContent. Keep the JSON out of URLs and the clipboard. */
internal object AgentGlassCardPreview {
    const val ACTION = "rabi-glass://preview/widget"
    private val session = Regex("/roles/(?:[^/]+/)?agent-sessions")

    fun isSession(fragment: String?) = session.matches(fragment.orEmpty().substringBefore('?'))

    fun decode(result: String?): String? {
        // evaluateJavascript returns a JSON-encoded string, with up to six characters per escape.
        if (result == null || result.length > 6 * MAX_BYTES + 2 || !result.startsWith('"')) return null
        val raw = runCatching { JSONTokener(result).nextValue() as? String }.getOrNull() ?: return null
        return raw.takeIf { it.isNotBlank() && it.toByteArray().size <= MAX_BYTES }
    }

    val script = """
        (() => {
            if (window.rabiTakeGlassCard) return;
            const assistant = '.session-messages .session-message[data-message-role="assistant"]';
            const block = '.rr-chat-content > .prose > pre > code.language-rabi-glass';
            const encoder = new TextEncoder();
            let selected;
            window.rabiTakeGlassCard = () => {
                const choice = selected;
                selected = null;
                if (choice && choice.code.isConnected && choice.code.matches(assistant + ' ' + block)
                    && choice.code.textContent.trim() === choice.raw) return choice.raw;
                return null;
            };
            function render(row) {
                if (!row.isConnected) return;
                const body = row.querySelector('.chat-message-body');
                if (!body) return;
                body.querySelectorAll(':scope > .rabi-glass-preview').forEach(el => el.remove());
                if (!row.matches(assistant)) return;
                const links = [];
                for (const code of body.querySelectorAll(block)) {
                    const raw = code.textContent.trim();
                    if (!raw.startsWith('{') || raw.length > $MAX_BYTES || encoder.encode(raw).length > $MAX_BYTES) continue;
                    try { JSON.parse(raw); } catch { continue; }
                    const link = document.createElement('a');
                    link.className = 'rabi-glass-preview';
                    link.href = '$ACTION';
                    link.style.cssText = 'display:block;padding:10px 12px;margin-bottom:6px;text-align:center;' +
                        'color:var(--rr-accent-text);background:var(--rr-accent-surface);border-radius:var(--rr-radius-m);' +
                        'font-weight:var(--rr-weight-strong);text-decoration:none;user-select:none';
                    link.onclick = event => {
                        if (!event.isTrusted) return false;
                        selected = {code, raw};
                    };
                    links.push(link);
                }
                links.forEach((link, i) => link.textContent = '预览眼镜小组件' + (links.length > 1 ? ' ' + (i+1) : ''));
                body.prepend(...links);
            }
            // Vue replaces the prose on updates. Revisit only changed messages, never the preview links themselves.
            new MutationObserver(changes => {
                const rows = new Set();
                for (const change of changes) {
                    const el = change.target.nodeType === 1 ? change.target : change.target.parentElement;
                    if (el && (change.type === 'attributes' || el.closest('.rr-chat-content'))) {
                        const row = el.closest('.session-message');
                        if (row) rows.add(row);
                    }
                    for (const node of change.addedNodes) {
                        if (node.nodeType !== 1) continue;
                        if (node.matches('.session-message')) rows.add(node);
                        node.querySelectorAll('.session-message').forEach(row => rows.add(row));
                    }
                }
                rows.forEach(render);
            }).observe(document.body, {subtree:true, childList:true, characterData:true, attributeFilter:['data-message-role']});
            document.querySelectorAll(assistant).forEach(render);
        })()
    """.trimIndent()
}
