import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageEndpointCatalogEntry } from '../src/messageEndpoints/messageEndpointCatalog';
import {
  matchingPlatforms, platformPickerEntries, readSocialPlatforms, socialChoices
} from '../../src/plugins/io.rabiroute.manager.persona/web/persona/socialPlatforms';

function endpoint(type: string, title: string, group = 'social') {
  return { type, title, note: title, icon: 'icon', group: { id: group, title: '社媒平台', note: '', order: 15 } } as MessageEndpointCatalogEntry;
}
const catalog = [endpoint('douyin', '抖音企业号'), endpoint('douyin-personal', '抖音个人号'),
  endpoint('facebook-messenger', 'Facebook Page Messenger'), endpoint('napcat', 'QQ', 'chat')];
const rows = [
  { id: 'hupu', title: '虎扑', publishing: { kinds: ['video'] } },
  { id: 'zhihu', title: '知乎', publishing: { kinds: ['video', 'article'], accounts: ['writer', 'writer'] } },
  { id: 'youtube', title: 'YouTube', aliases: ['油管'], publishing: { kinds: ['video'] }, publicData: { methods: ['comments'] } },
  { id: 'douyin', title: '抖音', publishing: { kinds: ['video', 'note'] },
    messageEndpoints: [{ endpointType: 'douyin' }, { endpointType: 'douyin-personal' }] },
  { id: 'facebook-page', title: 'Facebook Page', messageEndpoints: [{ endpointType: 'facebook-messenger' }] },
  { id: 'bilibili', title: '哔哩哔哩', aliases: ['B站'], publishing: { kinds: ['video', 'article'], officialKinds: ['article'] } }
];

test('each platform has one entry, preserving the registered message cards and separate publishing choices', () => {
  const choices = socialChoices(readSocialPlatforms(rows), catalog, String);
  const entries = platformPickerEntries(catalog, choices);
  assert.equal(entries.length, 7);
  assert.equal(entries[0], catalog[3]);
  const douyin = matchingPlatforms(choices, '个人号')[0];
  assert.deepEqual(douyin.endpoints, catalog.slice(0, 2));
  assert.equal(matchingPlatforms(choices, '企业号')[0], douyin);
  assert.deepEqual(matchingPlatforms(choices, '油管')[0].platform.kinds, ['video']);
  assert.deepEqual(matchingPlatforms(choices, 'youTube')[0].platform.data, ['comments']);
  assert.equal(matchingPlatforms(choices, '评论')[0].platform.id, 'youtube');
  assert.deepEqual(matchingPlatforms(choices, '虎扑')[0].endpoints, []);
  assert.deepEqual(matchingPlatforms(choices, '知乎')[0].platform.kinds, ['video', 'article']);
  assert.deepEqual(matchingPlatforms(choices, 'writer')[0].platform.accounts, ['writer']);
  assert.deepEqual(matchingPlatforms(choices, '').map(row => row.title), ['知乎']);
  assert.deepEqual(matchingPlatforms(choices, 'B站')[0].platform.kinds, ['video']);
  assert.deepEqual(matchingPlatforms(choices, 'Facebook')[0].platform.kinds, []);
});

test('missing or incomplete publishing service keeps ordinary endpoints and ignores malformed items', () => {
  assert.deepEqual(platformPickerEntries(catalog, []), catalog);
  assert.throws(() => readSocialPlatforms(null));
  const partial = readSocialPlatforms([null, { id: '../bad' }, rows[0], rows[0],
    { id: 'bad', title: 'Bad', publishing: { accounts: 1, kinds: 'video' }, messageEndpoints: [null] },
    { id: 'chat', title: 'Other', messageEndpoints: [{ endpointType: 'napcat' }] }]);
  const choices = socialChoices(partial, catalog, String);
  assert.equal(choices.length, 1);
  assert.deepEqual(platformPickerEntries(catalog, choices).slice(0, 4), catalog);
  assert.equal(socialChoices(readSocialPlatforms(rows), [], String).some(row => row.platform.id === 'facebook-page'), false);
});
