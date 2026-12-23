import type { MessageEndpointCatalogEntry } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';

type Translate = (text: string) => string;
export type Platform = {
  id: string;
  title: string;
  aliases: string[];
  accounts: string[];
  kinds: string[];
  endpointTypes: string[];
  data: string[];
};
export type SocialChoice = {
  platform: Platform;
  endpoints: MessageEndpointCatalogEntry[];
  type: string;
  title: string;
  note: string;
  icon: string;
  brand: string;
  keywords: string[];
  group: { id: string; title: string; note: string; order: number };
};

const strings = (values: unknown) => Array.isArray(values)
  ? [...new Set(values.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))] : [];

// Keep platform actions separate from routable adapters. A posting account never supplies message credentials.
export function readSocialPlatforms(rows: unknown): Platform[] {
  if (!Array.isArray(rows)) throw new Error('Invalid platform directory');
  const result = new Map<string, Platform>();
  for (const item of rows) {
    if (typeof item?.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(item.id) || typeof item.title !== 'string' ||
        !item.title.trim() || result.has(item.id)) continue;
    const publishing = item.publishing;
    const official = strings(publishing?.officialKinds);
    result.set(item.id, {
      id: item.id, title: item.title, aliases: strings(item.aliases),
      accounts: strings(publishing?.accounts),
      kinds: strings(publishing?.kinds).filter(kind => !official.includes(kind)),
      endpointTypes: strings(Array.isArray(item.messageEndpoints)
        ? item.messageEndpoints.map((ep: { endpointType?: unknown } | null) => ep?.endpointType) : []),
      data: strings(item.publicData?.methods)
    });
  }
  return [...result.values()];
}

const formatNames: Record<string, string> = { video: '视频', article: '文章', note: '图文' };
const dataNames: Record<string, string> = {
  'public-link': '公开链接', 'authorized-video-metrics': '作品统计', 'authorized-video-comments': '作品评论',
  'authorized-account': '授权账号资料', video: '视频', channel: '频道', comments: '评论',
  profile: '账号资料', videos: '视频列表', posts: '帖子'
};

export function dataLabels(platform: Platform, t: Translate) {
  return platform.data.map(method => t(dataNames[method] ?? method)).join(' · ');
}

export function publishingLabel(item: Platform, t: Translate) {
  return item.kinds.map(kind => t(kind === 'note' && item.id === 'x' ? '帖子' : formatNames[kind] ?? kind)).join(' / ');
}

export function socialChoices(platforms: readonly Platform[], catalog: readonly MessageEndpointCatalogEntry[], t: Translate) {
  const registered = catalog.filter(item => item.group.id === 'social');
  const group = registered[0]?.group ?? { id: 'social', title: '社媒平台', note: '', order: 15 };
  const result: SocialChoice[] = [];
  for (const platform of platforms) {
    const endpoints = registered.filter(endpoint => platform.endpointTypes.includes(endpoint.type));
    const canPost = platform.kinds.length > 0;
    if (!canPost && !endpoints.length) continue;
    const formats = publishingLabel(platform, t);
    const messageLabel = platform.id === 'bilibili' ? t('私信与直播') : t('私信');
    const note = [endpoints.length ? messageLabel : '', canPost ? t('投稿') + ' ' + formats : '',
      platform.data.length ? t('数据查询') : ''].filter(Boolean).join(' · ');
    const icon = platform.id === 'youtube' ? 'mdi-youtube' : platform.kinds.includes('video')
      ? 'mdi-video-outline' : 'mdi-text-box-outline';
    result.push({ platform, endpoints, group, type: 'social:' + platform.id,
      title: platform.title, note, icon: endpoints[0]?.icon ?? icon, brand: endpoints[0]?.type ?? platform.id,
      keywords: [platform.id, ...platform.aliases, ...platform.accounts, dataLabels(platform, t),
        ...endpoints.flatMap(e => [e.type, e.title, e.note, t(e.title), t(e.note)])]
    });
  }
  return result;
}

export function platformPickerEntries(catalog: readonly MessageEndpointCatalogEntry[], choices: readonly SocialChoice[]) {
  const included = new Set(choices.flatMap(choice => choice.endpoints.map(endpoint => endpoint.type)));
  // An independently updated endpoint can predate its mapping. Keep it usable in the picker.
  return [...catalog.filter(endpoint => !included.has(endpoint.type)), ...choices];
}

export function matchingPlatforms(choices: readonly SocialChoice[], query: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/);
  if (!query.trim()) return choices.filter(choice => choice.platform.accounts.length && choice.platform.kinds.length);
  return choices.filter(choice => {
    const text = [choice.group.title, choice.title, choice.note, ...choice.keywords].join(' ').toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
}
