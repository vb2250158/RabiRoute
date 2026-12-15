// DSH publishes assistant text before it knows whether the turn will continue.
// Only a later step in the same session and turn proves it was progress.
export function createDshTurnTracker() {
  const active = new WeakMap()
  return (session, event) => {
    const { type, data } = event
    if (type === 'turn/start') {
      active.set(session, { turn: data.turn, sent: new Set() })
      return
    }
    const state = active.get(session)
    if (!state || state.turn !== data?.turn) return
    if (type === 'turn/end') {
      active.delete(session)
      return
    }
    if (type === 'assistant/message' && event.surfaceOp === 'append' && !data.interrupted) {
      const { message, step } = data
      if (message?.role !== 'assistant' || !Number.isSafeInteger(step) || typeof message.id !== 'string' || !message.id.trim()) return
      const text = (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (text.trim()) state.message = { step, messageId: message.id, lastAssistantMessage: text }
      return
    }
    const message = state.message
    if (type !== 'step/start' || !message || !Number.isSafeInteger(data.step) || data.step <= message.step) return
    state.message = null
    if (state.sent.has(message.messageId)) return
    state.sent.add(message.messageId)
    return { messageId: message.messageId, lastAssistantMessage: message.lastAssistantMessage, observedAt: Date.now() }
  }
}
