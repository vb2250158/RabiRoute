import { rabiLinkModelCategories, type RabiLinkModelCategory } from "@shared/rabiLinkModelServices";

export type ModelLibraryCategory = RabiLinkModelCategory;

const categoryPresentation = {
  llm: { zh: "大语言模型", en: "Language models", icon: "mdi-chat-processing-outline" },
  tts: { zh: "语音合成", en: "Text to speech", icon: "mdi-account-voice" },
  asr: { zh: "语音识别", en: "Speech recognition", icon: "mdi-waveform" },
  speaker: { zh: "说话人识别", en: "Speaker recognition", icon: "mdi-account-search-outline" },
  image: { zh: "图片生成模型", en: "Image generation", icon: "mdi-image-outline" },
  video: { zh: "视频生成模型", en: "Video generation", icon: "mdi-video-outline" },
  search: { zh: "联网搜索", en: "Web search", icon: "mdi-web" }
} satisfies Record<ModelLibraryCategory, { zh: string; en: string; icon: string }>;

export const modelLibraryCategories = rabiLinkModelCategories.map(value => ({ value, ...categoryPresentation[value] }));
export const modelLibraryTabs = modelLibraryCategories.filter(item => item.value !== "search");
