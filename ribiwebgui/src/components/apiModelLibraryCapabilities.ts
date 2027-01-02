import openAiSpeech from "../../../packages/desktop-voice-service/src/openai-speech-catalog.json";
import { volcanoVoices } from "../../../packages/desktop-voice-service/src/volcano-voices.mjs";
import type { AutoDlWorkflow } from "./apiModelCatalog";
import type { ModelLibraryCapability } from "./modelLibraryPresentation";

type Copy = readonly [zh: string, en: string];
type Service = { kind: string; provider: string; model: string; endpoint: string; voice?: string; recognitionMode?: string; workflow?: AutoDlWorkflow; catalogReference?: boolean; arkOperation?: string };
const kinds: Record<string, readonly [Copy, Copy, string]> = {
  llm: [["文字对话", "Text conversation"], ["接收文字和对话上下文，生成回复。", "Generate replies from text and conversation history."], "mdi-chat-processing-outline"],
  search: [["联网搜索", "Web search"], ["搜索网页并返回相关来源。", "Find relevant pages and return sources."], "mdi-web"],
  asr: [["语音识别", "Speech recognition"], ["将传入的语音转成文字。", "Transcribe speech to text."], "mdi-waveform"],
  tts: [["语音合成", "Text to speech"], ["将输入文字合成为语音。", "Synthesize speech from text."], "mdi-account-voice"],
  speaker: [["说话人识别", "Speaker recognition"], ["此连接配置用于说话人识别。", "This connection is configured for speaker recognition."], "mdi-account-search-outline"],
  image: [["图片生成", "Image generation"], ["此连接配置用于生成图片。", "This connection is configured for image generation."], "mdi-image-outline"],
  video: [["视频生成", "Video generation"], ["此连接配置用于生成视频。", "This connection is configured for video generation."], "mdi-video-outline"],
};
const volcanoTts = "https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-text-to-speech-websocket?lang=zh";
const volcanoAsr = "https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-automatic-speech-recognition-websocket?lang=zh";
const ttsModels = new Set(volcanoVoices.map(voice => voice.model).concat(["seed-icl-1.0", "seed-icl-2.0"]));
const arkKinds: Record<string, Copy> = {
  llm: ["文本模型", "Text models"], embedding: ["向量模型", "Embeddings"], "3d": ["三维模型", "3D models"],
  audio: ["音频模型", "Audio models"], translation: ["文本翻译", "Translation"], other: ["其他模型", "Other models"]
};
const arkOperations: Record<string, readonly [Copy, Copy, string]> = {
  image: [kinds.image[0], ["通过方舟生成图片。", "Generate images through Ark."], kinds.image[2]],
  video: [kinds.video[0], ["通过方舟生成视频。", "Generate videos through Ark."], kinds.video[2]],
  audio: [["音频生成", "Audio generation"], ["通过方舟生成音频。", "Generate audio through Ark."], "mdi-waveform"],
  "3d": [["三维生成", "3D generation"], ["通过方舟生成三维模型。", "Generate 3D models through Ark."], "mdi-cube-outline"],
  embedding: [arkKinds.embedding, ["将文本转换为向量。", "Convert text into embeddings."], "mdi-vector-polyline"],
  "multimodal-embedding": [["多模态向量", "Multimodal embeddings"], ["将多模态输入转换为向量。", "Convert multimodal inputs into embeddings."], "mdi-vector-polyline"],
  translation: [arkKinds.translation, ["将文本翻译成目标语言。", "Translate text into a target language."], "mdi-translate"]
};

function autoDlCapabilities(workflow: AutoDlWorkflow, english: boolean): ModelLibraryCapability[] {
  const rules = workflow.input_rules;
  const inputs = Object.entries(rules);
  const abilities: ModelLibraryCapability[] = [];
  const lang = english ? 1 : 0;
  const add = (id: string, title: Copy, description: Copy, detail?: string) =>
    abilities.push({ id, label: title[lang], description: description[lang], detail });
  const options = (key: string) => rules[key]?.options?.map(option => option.label).join(english ? ", " : "、");

  if (workflow.outputType === "video" && rules.prompt &&
    !inputs.some(([, rule]) => rule.required && ["image", "audio", "video"].includes(rule.type))) {
    add("text-to-video", ["文生视频", "Text to video"], ["只用提示词即可生成视频。", "Generate video from a text prompt alone."]);
  }
  if (rules.first_frame && rules.last_frame) {
    add("keyframes", ["首尾帧", "First and last frames"], ["提供首帧和尾帧，生成中间的动作与画面。", "Supply the first and last frames to guide the motion between them."]);
  }
  for (const [type, title, description] of [
    ["image", ["参考图", "Image references"], ["用图片作为生成参考。", "Use images as generation references."]],
    ["audio", ["参考音频", "Audio references"], ["用音频作为生成参考。", "Use audio as a generation reference."]],
    ["video", ["参考视频", "Video references"], ["用视频作为生成参考。", "Use video as a generation reference."]]
  ] as const) {
    const references = inputs.filter(([key, rule]) => key.startsWith("ref_") && rule.type === type);
    if (!references.length) continue;
    const required = references.filter(([, rule]) => rule.required).length;
    const count = required === references.length ? String(required) : `${required}–${references.length}`;
    const formats = [...new Set(references.flatMap(([, rule]) => rule.accept_types ?? []))].join(", ");
    add(`reference-${type}`, title, description, [english ? `Inputs: ${count}` : `可传入 ${count} 个`, formats].filter(Boolean).join(" · "));
  }
  if (workflow.id === "wan2.2animate-v4-motion_retargeting") {
    add("motion-transfer", ["动作迁移", "Motion transfer"], ["将参考视频中的动作迁移到参考图中的角色。", "Transfer motion from a reference video to the subject in a reference image."]);
  }
  if (workflow.id === "minimax_h3_image_audio_to_video") {
    add("lip-sync", ["音频对口型", "Lip sync"], ["上传角色图片和音频，生成与音频同步的角色视频。", "Animate a character image in sync with the supplied audio."]);
  }
  if (rules.video_subject_to_replace) {
    add("subject-replacement", ["视频主体替换", "Video subject replacement"], ["指定要替换的视频主体，并提供替换对象的参考图。", "Specify the video subject to replace and provide reference images of the replacement."]);
  }
  const duration = rules.duration ?? rules.audio_duration;
  if (duration?.min !== undefined && duration.max !== undefined) {
    add("duration", ["时长可调", "Adjustable duration"], ["可设置生成时长。", "Set the generation length."],
      english ? `${duration.min}–${duration.max}s` : `${duration.min}–${duration.max} 秒`);
  }
  if (rules.resolution) add("resolution", ["分辨率与画幅", "Resolution and aspect ratio"], ["从工作流提供的分辨率档位选择。", "Choose from the workflow’s available resolutions."], options("resolution"));
  if (rules.seed) add("seed", ["可设种子", "Seed control"], ["可指定生成所用的随机种子。", "Specify the random seed for generation."]);
  if (rules.mode) add("mode", ["生成模式", "Generation modes"], ["可切换工作流提供的生成模式。", "Switch between the workflow’s generation modes."], options("mode"));
  if (rules.style_preset) add("style", ["风格预设", "Style presets"], ["可选择工作流提供的画面风格。", "Choose from the workflow’s visual style presets."], options("style_preset"));
  if (rules.prompt_simple?.type === "audio") add("voice-clone", ["音色复刻", "Voice cloning"], ["使用参考音频的音色朗读输入文字。", "Read the input text in the voice of a reference recording."], rules.prompt_simple.accept_types?.join(", "));
  if (rules.emo_control_method) add("emotion", ["情感控制", "Emotion control"], ["可沿用音色参考的情感，或用情感参考音频或向量控制。", "Follow the voice reference’s emotion or control it with a separate reference or emotion vector."]);
  return abilities;
}

function isOfficialOpenAi(service: Service) {
  try { return new URL(service.endpoint).origin === "https://api.openai.com"; }
  catch { return false; }
}

export function apiModelLibraryCapabilities(service: Service, english: boolean): { abilities: ModelLibraryCapability[]; sourceUrl?: string } {
  const abilities: ModelLibraryCapability[] = [];
  const lang = english ? 1 : 0;
  const add = (id: string, title: Copy, description: Copy, detail?: Copy) =>
    abilities.push({ id, label: title[lang], description: description[lang], ...(detail && { detail: detail[lang] }) });
  const kind = Object.hasOwn(kinds, service.kind) ? kinds[service.kind] : undefined;
  if (service.provider === "volcengine") {
    const operation = service.arkOperation;
    const known = operation && Object.hasOwn(arkOperations, operation) ? arkOperations[operation] : undefined;
    if (service.catalogReference) {
      // Older catalogs put translation under llm without a dedicated operation.
      const type = /^doubao-seed-translation(?:-|$)/i.test(service.model) ? "translation" : service.kind;
      const title = known?.[0] ?? (Object.hasOwn(arkKinds, type) ? arkKinds[type] : kind?.[0] ?? arkKinds.other);
      add("ark-reference:" + type, title, ["方舟目录中的模型，当前仅可查看。", "Listed by Ark. This model is currently for reference only."]);
      abilities[0]!.icon = "mdi-book-open-outline";
      return { abilities };
    }
    if (operation && known) {
      add(operation, known[0], known[1]);
      abilities[0]!.icon = known[2];
      return { abilities };
    }
  }
  if (service.catalogReference) {
    add("reference:" + service.kind, kind?.[0] ?? ["仅供查看", "Reference only"],
      ["仅供查看。当前连接未提供此模型。", "Reference only. This connection does not offer the model."]);
    abilities[0]!.icon = "mdi-book-open-outline";
    return { abilities };
  }
  if (kind) {
    add(service.kind, kind[0], kind[1]);
    abilities[0]!.icon = kind[2];
  }
  let sourceUrl: string | undefined;
  if (service.provider === "autodl-comfyui") {
    const workflow = service.workflow;
    if (workflow) {
      sourceUrl = `https://autodl.art/large-model/comfyui/${encodeURIComponent(workflow.id)}`;
      abilities.push(...autoDlCapabilities(workflow, english));
    }
  } else if (service.provider === "volcengine" && service.kind === "tts" && ttsModels.has(service.model)) {
    sourceUrl = volcanoTts;
    const voice = volcanoVoices.find(item => item.id === service.voice && item.model === service.model && item.bidirectional);
    const currentVoice = voice?.languages && voice.languages !== "---"
      ? [`当前音色目录：${voice.languages}`, `Catalog entry for the selected voice: ${voice.languages}`] as const : undefined;
    const cloning = service.model.startsWith("seed-icl-");
    const v2 = service.model.endsWith("-2.0");
    add("streaming", ["双向流式", "Bidirectional streaming"], ["可以边输入文字边接收并播放 PCM 音频。", "Send incremental text while receiving and playing PCM audio."]);
    if (cloning) {
      add("clone", ["复刻音色", "Cloned voices"], ["使用已在火山引擎完成复刻的专属音色 ID 合成。", "Synthesize with a custom voice already cloned on Volcengine."]);
    } else {
      add("voices", ["公共音色", "Preset voices"], ["使用该版本的公共音色。需选支持双向流式的音色。", "Select a preset voice for this version that supports bidirectional streaming."]);
    }
    add("languages", ["多语种与方言", "Languages and dialects"], ["可自动识别语种或指定语种和方言，实际覆盖取决于所选音色。", "Detect the language or specify a language and dialect. Coverage depends on the selected voice."], currentVoice);
    if (v2) {
      add("instructions", ["风格指令", "Style instructions"], ["用文字描述语气、情绪或节奏，需使用支持指令的音色。复刻 2.0 还需表现力增强版。", "Describe tone, emotion or rhythm in text. A compatible voice is required, and Voice Cloning 2.0 requires the expressive variant."],
        voice && !voice.instruction ? ["当前音色未声明支持风格指令。", "The selected voice does not declare support for style instructions."] : undefined);
    }
    add("emotions", ["情绪标签（按音色）", "Emotion tags (voice dependent)"], ["部分音色支持指定情绪标签及强度。", "Some voices support explicit emotion tags and intensity."],
      voice ? voice.emotions.length ? [`当前音色：${voice.emotions.map(item => item.label).join("、")}`, `Selected voice: ${voice.emotions.map(item => item.id).join(", ")}`]
        : ["当前音色未声明情绪标签。", "The selected voice has no declared emotion tags."] : undefined);
    add("delivery", ["语速／音量／音调", "Rate, volume and pitch"], ["可调节播报速度、音量和音调。混音音色不支持音量调整。", "Adjust speaking rate, volume and pitch. Mixed voices do not support volume adjustment."]);
    add("captions", v2 ? ["逐字字幕", "Timed subtitles"] : ["时间戳", "Timestamps"], ["中英文音色支持返回与播放同步的文字时间信息。", "Chinese and English voices can return text timing for synchronized playback."]);
    add("formatting", ["文本处理", "Text processing"], ["可处理 Markdown 标记、括号内容和 Emoji；公式朗读须满足音色和过滤设置。", "Controls are available for Markdown, parentheses, and emoji. Formula reading depends on the voice and filter settings."]);
    add("cache", ["合成缓存", "Synthesis cache"], ["可选择复用相同文本或分句的音频缓存。", "Optionally reuse cached audio for identical text or sentences."]);
    add("audio", ["PCM 输出", "PCM output"], ["当前流式播放接入使用 PCM，可选择 8–48 kHz 采样率。", "The stream plays PCM at selectable sample rates from 8 to 48 kHz."]);
    if (service.model === "seed-tts-1.0") {
      add("mix", ["多音色混合", "Voice mixing"], ["最多混合三个支持混音的音色，权重之和为 1。", "Mix up to three supported voices with weights summing to 1."]);
    }
  } else if (service.provider === "volcengine" && service.kind === "asr" && ["bigmodel", "bigmodel-1.0"].includes(service.model)) {
    sourceUrl = volcanoAsr;
    const mode = service.recognitionMode;
    const modeTag: [Copy, Copy] = mode === "utterance"
      ? [["整句出字", "Final utterances"], ["持续上传音频，在句末返回完整结果。", "Stream audio and return text at the end of the utterance."]]
      : mode === "realtime" ? [["实时出字", "Live transcript"], ["边说边返回临时转写。", "Receive partial results while speaking."]]
      : [["实时＋二遍纠正", "Live + second pass"], ["先实时出字，句末进行第二遍识别。", "Return live text, then refine it with a second pass at the end."]];
    add("recognition-mode", ...modeTag);
    add("language", ["语种与方言", "Languages and dialects"], ["可返回语种与方言识别结果，覆盖范围见官方说明。", "Return detected languages and dialects within the documented coverage."]);
    add("speaker", ["区分说话人", "Speaker separation"], ["返回分句的说话人编号，用于区分声音。", "Return speaker numbers on recognized segments."]);
    add("speech-info", ["语音信息", "Speech metadata"], ["可返回语速、音量、情绪、性别或年龄估计。", "Return speaking rate, volume, emotion, or estimated gender and age."]);
    add("normalization", ["标点与文字整理", "Punctuation and cleanup"], ["可添加标点、规范数字日期，并去除语气词或重复内容。", "Add punctuation, normalize numbers and dates, and optionally remove fillers and repetition."]);
    add("dictionary", ["热词与上下文", "Vocabulary and context"], ["热词、替换词表与上下文可辅助识别专有名词。", "Use vocabulary lists, corrections and context to improve recognition of specialized terms."]);
    add("end-of-speech", ["静音判停", "Silence endpointing"], ["按句尾静音判停，等待时长可调整。", "Detect the end of an utterance using a configurable silence threshold."]);
  } else if (service.provider === "compatible" && (service.kind === "tts" || service.kind === "asr") &&
    isOfficialOpenAi(service) && openAiSpeech[service.kind].models.some(model => model.id === service.model && model.supported)) {
    sourceUrl = openAiSpeech[service.kind].docs;
    if (service.kind === "tts") {
      add("streaming", ["流式播放", "Streaming playback"], ["按句提交文本，流式播放 24 kHz PCM 音频。", "Submit text by sentence and stream 24 kHz PCM audio."]);
      add("rate", ["语速调节", "Adjustable rate"], ["支持 0.25–4 倍语速。", "Supports rates from 0.25× to 4×."]);
      if (service.model.startsWith("gpt-4o-mini-tts")) {
        add("instructions", ["风格指令", "Style instructions"], ["可以用自然语言引导语气和表达方式。", "Guide tone and expression using natural language."]);
      }
    } else if (service.model === "whisper-1") {
      add("timestamps", ["字词／分句时间戳", "Word and segment timestamps"], ["可在识别结果里返回词或分句的时间位置。", "Return word or segment timing in the transcript."]);
    } else if (service.model === "gpt-4o-transcribe-diarize") {
      add("speaker", ["区分说话人", "Speaker separation"], ["识别结果包含按说话人区分的分段。", "The transcript contains segments attributed to speakers."]);
    } else {
      add("context", ["识别提示词", "Transcription prompt"], ["可输入提示词辅助识别术语，识别结果可返回词元置信度信息。", "Provide hints for recognition and optionally return token log probabilities."]);
    }
  } else if (service.kind === "llm" && service.provider === "workbuddy-cli") {
    sourceUrl = "https://www.codebuddy.cn/docs/cli/quickstart";
    add("login", ["官方账号登录", "Official account sign-in"], ["使用模型服务电脑上的 CodeBuddy 国内账号登录与额度。", "Uses the CodeBuddy China account and quota on the model service computer."]);
  } else if (service.kind === "search" && service.provider === "tavily") {
    sourceUrl = "https://docs.tavily.com/documentation/api-reference/endpoint/search";
    add("sources", ["来源链接与摘要", "Source links and snippets"], ["返回搜索结果的网页链接、标题和摘要。", "Return links, titles and snippets for search results."]);
  } else if (service.kind === "search" && service.provider === "model-native") {
    add("follow", ["跟随对话模型", "Follow chat model"], ["使用当前对话模型的原生搜索，需所选连接支持该功能。", "Uses native search when supported by the selected chat connection."]);
  }
  return { abilities, ...(sourceUrl && { sourceUrl }) };
}
