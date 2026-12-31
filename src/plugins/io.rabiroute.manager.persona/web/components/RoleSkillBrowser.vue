<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import RrEmptyState from '../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue';
import RrSkeleton from '../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue';
import { renderMarkdownPreview } from '../../../../../ribiwebgui/src/markdownPreview';
import { createRoleSkillBrowser, type RoleSkill, type RoleSkillState } from '../../../../../ribiwebgui/src/roleSkillClient';
import { usePersonaService } from '../../../../../ribiwebgui/src/roleClient/personaServiceClient';

const props = defineProps<{ roleId: string }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const state = reactive<RoleSkillState>({ roleId: '', items: [], detail: null, loading: false, detailLoading: false, error: false, detailError: false });
const listErrorMessage = computed(() => {
  if (state.listErrorStatus === 401) return label('请检查登录状态，重新登录后刷新技能目录。', 'Check your sign-in status. Sign in again, then refresh the skill list.');
  if (state.listErrorStatus === 403) return label('没有读取该角色技能的权限。请检查访问权限后重试。', 'You do not have permission to view this role’s skills. Check your access and try again.');
  if (state.listErrorStatus === 503) return state.items.length
    ? label('技能服务暂时不可用，正在显示上次读取的列表。请稍后刷新。', 'The skill service is temporarily unavailable. Showing the last loaded list. Refresh later.')
    : label('技能服务暂时不可用，请稍后刷新。', 'The skill service is temporarily unavailable. Refresh later.');
  return state.items.length
    ? label('技能目录未完整刷新，部分内容可能已过期。', 'Some skills could not be refreshed. The list may be out of date.')
    : label('技能读取失败，请刷新重试。', 'Could not load skills. Refresh to retry.');
});
const browser = createRoleSkillBrowser(state, usePersonaService().fetch);
const query = ref<string | null>('');
const detailOpen = ref(false);
const selected = ref<RoleSkill>();
const matches = computed(() => {
  const terms = (query.value ?? '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return state.items.filter(item => {
    const text = [item.title, item.id, item.summary, ...item.keywords].join(' ').toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  });
});
const countLabel = computed(() => {
  const total = state.items.length;
  const count = matches.value.length;
  return count === total ? label(`${total} 项`, `${total} skills`) : `${count} / ${total}`;
});
const detailTitle = computed(() => selected.value?.title || selected.value?.id || label('技能详情', 'Skill details'));
const detailHtml = computed(() => detailOpen.value && state.detail?.content ? renderMarkdownPreview(state.detail.content) : '');

function openDetail(item: RoleSkill) {
  selected.value = item;
  detailOpen.value = true;
  void browser.select(item.id);
}

watch(() => props.roleId, role => {
  query.value = '';
  detailOpen.value = false;
  selected.value = undefined;
  void browser.load(role);
}, { immediate: true });
watch(() => state.error && !state.items.length, unavailable => {
  if (unavailable) { detailOpen.value = false; selected.value = undefined; }
});
onBeforeUnmount(browser.dispose);
</script>

<template>
  <section :aria-label="label('角色技能', 'Role skills')" class="skill-catalog">
    <div class="skill-toolbar">
      <div class="skill-title">
        <h2>{{ label('角色技能', 'Role skills') }}</h2>
        <span v-if="!state.loading && !state.error" class="skill-count" aria-live="polite">{{ countLabel }}</span>
      </div>
      <div class="skill-actions">
        <v-text-field
          v-model="query" clearable density="compact" variant="outlined" hide-details
          prepend-inner-icon="mdi-magnify" :label="label('搜索技能', 'Search skills')" class="skill-search"
        />
        <v-btn icon="mdi-refresh" variant="text" :aria-label="label('刷新技能', 'Refresh skills')" :title="label('刷新技能', 'Refresh skills')"
          :disabled="!roleId" :loading="state.loading" @click="browser.load(roleId)" />
      </div>
    </div>
    <v-alert v-if="state.error" :type="state.items.length ? 'warning' : 'error'" variant="tonal" role="alert">{{ listErrorMessage }}</v-alert>
    <v-alert v-if="!roleId" type="warning" variant="tonal">{{ label('请先选择角色。', 'Select a role first.') }}</v-alert>
    <div v-else-if="state.loading && !state.items.length" role="status" :aria-label="label('正在读取技能目录', 'Loading skills')">
      <RrSkeleton variant="cards" :lines="3" />
    </div>
    <RrEmptyState v-else-if="!state.items.length && !state.error" compact icon="mdi-school-outline" :title="label('这个角色还没有保存技能。', 'This role has no saved skills.')" />
    <RrEmptyState v-else-if="state.items.length && !matches.length" compact icon="mdi-magnify" :title="label('没有找到匹配的技能。', 'No matching skills.')" />
    <TransitionGroup v-else-if="matches.length" name="rr-list" tag="ul" class="skill-grid">
      <li v-for="item in matches" :key="item.id">
        <button type="button" :data-status="item.status" class="skill-card" @click="openDetail(item)">
          <span class="skill-card-heading">
            <span class="skill-card-title">{{ item.title || item.id }}</span>
            <span v-if="item.status === 'draft'" class="skill-tag skill-tag-status">{{ label('草稿', 'Draft') }}</span>
            <span v-else-if="item.status === 'archived'" class="skill-tag skill-tag-status">{{ label('已归档', 'Archived') }}</span>
            <v-icon icon="mdi-chevron-right" size="18" aria-hidden="true" />
          </span>
          <span v-if="item.summary" class="skill-card-summary">{{ item.summary }}</span>
          <span v-if="item.keywords.length" class="skill-tags">
            <span v-for="(tag, index) in item.keywords.slice(0, 3)" :key="index" class="skill-tag">{{ tag }}</span>
          </span>
        </button>
      </li>
    </TransitionGroup>

    <v-dialog v-model="detailOpen" scrollable max-width="900" :aria-label="detailTitle">
      <v-card v-if="selected">
        <v-card-title class="skill-dialog-heading">
          <h2>{{ detailTitle }}</h2>
          <v-btn icon="mdi-close" variant="text" :aria-label="label('关闭技能详情', 'Close skill details')" @click="detailOpen = false" />
        </v-card-title>
        <v-divider />
        <v-card-text class="skill-dialog-content">
          <div v-if="state.detailLoading" role="status" :aria-label="label('正在读取技能正文', 'Loading skill details')">
            <RrSkeleton variant="text" :lines="4" />
          </div>
          <v-alert v-else-if="state.detailError" type="error" variant="tonal">
            {{ label('技能正文读取失败。', 'Could not load the skill details.') }}
            <v-btn size="small" variant="text" @click="browser.select(selected.id)">{{ label('重试', 'Retry') }}</v-btn>
          </v-alert>
          <template v-else-if="state.detail">
            <div v-if="state.detail.keywords.length" class="skill-tags skill-detail-tags">
              <span v-for="(tag, index) in state.detail.keywords" :key="index" class="skill-tag">{{ tag }}</span>
            </div>
            <article v-if="detailHtml" class="knowledge-plan-markdown-document skill-markdown" data-no-i18n v-html="detailHtml" />
            <p v-else>{{ label('这项技能没有正文。', 'This skill has no body text.') }}</p>
          </template>
        </v-card-text>
      </v-card>
    </v-dialog>
  </section>
</template>

<style scoped>
.skill-toolbar,
.skill-dialog-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
}
.skill-toolbar {
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.skill-title,
.skill-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.skill-title h2,
.skill-dialog-heading h2 {
  font-size: 1.15rem;
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
  white-space: normal;
}
.skill-count {
  color: rgba(var(--v-theme-on-surface), 0.72);
  font-size: 0.875rem;
  white-space: nowrap;
}
.skill-actions {
  flex: 0 1 330px;
  min-width: 0;
}
.skill-search { min-width: 0; }
.skill-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  gap: 12px;
  padding: 0;
  list-style: none;
}
.skill-grid li { min-width: 0; }
.skill-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  width: 100%;
  min-height: 132px;
  height: 100%;
  padding: 16px 18px;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  background: var(--rr-surface);
  color: var(--rr-heading);
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out);
  text-align: start;
}
.skill-card:hover,
.skill-card:focus-visible {
  border-color: var(--rr-accent-border);
}
.skill-card:focus-visible {
  outline: 2px solid var(--rr-accent-text);
  outline-offset: 2px;
}
.skill-card-heading {
  display: flex;
  width:100%;
  align-items:center;
  gap: 8px;
}
.skill-card-heading .v-icon { margin-inline-start:auto; color:var(--rr-muted); }
.skill-card-title {
  min-width:0;
  font-size:16px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.skill-card-summary {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  color: var(--rr-muted);
  font-size: 0.875rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.skill-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: auto;
  min-width: 0;
}
.skill-tag {
  max-width: 100%;
  padding: 2px 7px;
  border-radius: var(--rr-radius-s);
  color: var(--rr-muted);
  background: var(--rr-subtle);
  font-size: 0.75rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.skill-tag-status { flex:none; max-width:40%; font-weight:600; }
.skill-card[data-status="draft"] .skill-tag-status {
  color:var(--rr-warning-text);
  background:var(--rr-warning-surface);
}
.skill-card[data-status="archived"] { background:var(--rr-subtle); }
.skill-card[data-status="archived"] .skill-tag-status { background:var(--rr-surface); }
.skill-empty {
  padding: 24px 0;
  color: rgba(var(--v-theme-on-surface), 0.72);
}
.skill-dialog-content { min-height: 5rem; }
.skill-detail-tags {
  margin: 0 0 16px;
}
.skill-detail-tags .skill-tag {
  overflow-wrap: anywhere;
  white-space: normal;
}
.skill-markdown {
  min-width: 0;
  overflow-wrap: anywhere;
}
.skill-markdown :deep(pre),
.skill-markdown :deep(table) { overflow-x: auto; }
@media (max-width: 600px) {
  .skill-actions { flex-basis: 100%; }
}
</style>
