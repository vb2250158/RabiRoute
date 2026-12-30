// The saved connection and its credential always belong to the Chat endpoint.
// Responses is a wire format on the same origin, never a user-supplied URL.
export const ARK_CHAT_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
const responsesEndpoint = 'https://ark.cn-beijing.volces.com/api/v3/responses';

export function arkReasoningLevels(protocol = 'chat') {
  const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  if (protocol !== 'responses') levels.push('ultra');
  return levels;
}

function responseInput({ role, content }) {
  if (typeof content === 'string') return { role, content };
  if (!Array.isArray(content)) throw Error('ASSISTANT_MODEL_CONTEXT_INVALID');
  return { role, content: content.map(part => {
    if (part?.type === 'text' && typeof part.text === 'string') return { type: 'input_text', text: part.text };
    if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') return { type: 'input_image', image_url: part.image_url.url };
    if (part?.type === 'video_url' && typeof part.video_url?.url === 'string') return { type: 'input_video', video_url: part.video_url.url };
    if (part?.type === 'input_audio' && part.input_audio?.format === 'wav' && typeof part.input_audio.data === 'string') {
      return { type: 'input_audio', audio_url: 'data:audio/wav;base64,' + part.input_audio.data };
    }
    throw Error('ASSISTANT_MODEL_CONTEXT_INVALID');
  }) };
}

export function arkTransport(endpoint, protocol, effort) {
  if (endpoint !== ARK_CHAT_ENDPOINT) throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID');
  if (effort != null && effort !== '' && !arkReasoningLevels(protocol).includes(effort)) {
    throw Error('ASSISTANT_MODEL_REASONING_EFFORT_INVALID');
  }
  const responses = protocol === 'responses';
  return {
    endpoint: responses ? responsesEndpoint : ARK_CHAT_ENDPOINT,
    historyInput(input) {
      return input.map(({ role, content }) => ({ role, content: Array.isArray(content)
        ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : content }));
    },
    body(model, messages, includeUsage) {
      if (responses) return {
        model, stream: true, store: false, input: messages.map(responseInput),
        ...(effort && { reasoning: { effort } }),
      };
      return {
        model, stream: true, messages,
        ...(includeUsage && { stream_options: { include_usage: true } }),
        ...(effort && { reasoning_effort: effort }),
      };
    },
    stream: () => createArkStream(responses),
  };
}

// Only final answer text enters the assistant loop. Reasoning, tool arguments,
// content-part snapshots and repeated usage snapshots are not output deltas.
function createArkStream(responses) {
  let stopped = false;
  return {
    complete: false, usage: undefined,
    done() {
      // [DONE] is only a transport marker. Responses must have completed already.
      if (!stopped) throw Error('ASSISTANT_MODEL_STREAM_INCOMPLETE');
      this.complete = true;
    },
    accept(value, event, text) {
      const response = value.response;
      const usage = responses ? response?.usage : value.usage;
      if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
        this.usage = responses ? {
          prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens,
          prompt_tokens_details: usage.input_tokens_details,
        } : usage;
      }
      const type = value.type ?? event;
      if (value.error || response?.error || event === 'error' || type === 'error' ||
          type === 'response.failed' || response?.status === 'failed') {
        throw Error('ASSISTANT_MODEL_PROVIDER_ERROR');
      }
      if (!responses) {
        if (value.choices == null && usage) return;
        if (!Array.isArray(value.choices)) throw Error('ASSISTANT_MODEL_RESPONSE_INVALID');
        const choice = value.choices.find(item => item && (item.index ?? 0) === 0);
        if (choice?.delta?.content != null && typeof choice.delta.content !== 'string') throw Error('ASSISTANT_MODEL_RESPONSE_INVALID');
        if (choice?.finish_reason != null) {
          if (choice.finish_reason !== 'stop') throw Error('ASSISTANT_MODEL_STREAM_INCOMPLETE');
          stopped = true;
        }
        return choice?.delta?.content;
      }
      if (type === 'response.incomplete' || response?.status === 'incomplete' || type === 'response.cancelled') {
        throw Error('ASSISTANT_MODEL_STREAM_INCOMPLETE');
      }
      if (type === 'response.output_text.delta') {
        if (typeof value.delta !== 'string') throw Error('ASSISTANT_MODEL_RESPONSE_INVALID');
        return value.delta;
      }
      if (type !== 'response.completed') return;
      if (response?.status !== 'completed') throw Error('ASSISTANT_MODEL_STREAM_INCOMPLETE');
      this.complete = true;
      // Recover only a missing suffix from the confirmed final answer.
      if (Array.isArray(response.output)) {
        const answer = response.output.filter(item => item?.type === 'message' && item.role === 'assistant')
          .flatMap(item => item.content ?? []).filter(part => part?.type === 'output_text' && typeof part.text === 'string')
          .map(part => part.text).join('');
        if (answer && !answer.startsWith(text)) throw Error('ASSISTANT_MODEL_RESPONSE_INVALID');
        return answer.slice(text.length);
      }
    },
  };
}
