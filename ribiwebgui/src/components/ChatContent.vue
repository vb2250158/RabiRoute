<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from '../i18n';
import { chatMarkdown, chatImageData, webAddress, type ChatAttachment } from '../chatMarkdown';

const props = defineProps<{ text?: string; attachments?: readonly ChatAttachment[]; inline?: boolean }>();
const { t } = useI18n();
const markup = computed(() => chatMarkdown(props.text || ''));
const media = computed(() => props.attachments?.map(file => {
  const url = typeof file.url === "string" ? file.url : '';
  const image = file.kind === 'image' || String(file.mimeType || '').startsWith('image/') || /\.(gif|webp|png|jpe?g|avif)$/i.test(file.name || '');
  const allowed = webAddress(url) || /^\/(?![\\/])/.test(url) || (image && chatImageData(url));
  return { ...file, image, href: allowed ? url : '', label: file.name || file.kind || t('附件') };
}));
</script>

<template>
  <div class="rr-chat-content" :class="{ inline }" data-no-i18n>
    <div v-if="text" class="prose" v-html="markup" />
    <template v-for="(file, index) in media" :key="index">
      <a v-if="file.href" class="file" :href="file.href" :download="file.label" target="_blank" rel="noopener noreferrer">
        <img v-if="file.image" loading="lazy" :src="file.href" :alt="file.label" referrerpolicy="no-referrer">
        <span><v-icon icon="mdi-download-outline" size="16" /> {{ file.label }}</span>
      </a>
      <span v-else class="file"><v-icon icon="mdi-paperclip" size="16" /> {{ file.label }}</span>
    </template>
  </div>
</template>

<style scoped>
.rr-chat-content { min-width:0; overflow-wrap:anywhere; white-space:normal; }
.inline, .inline .prose, .inline :deep(p:only-child) { display:inline; }
.prose :deep(> *) { margin:0; }
.prose :deep(> * + *) { margin-top:.65em; }
.prose :deep(:is(ul,ol)) { padding-inline-start:1.5em; }
.prose :deep(:is(h1,h2,h3,h4,h5,h6)) { font-size:1.12em; line-height:1.45; }
.prose :deep(h1) { font-size:1.3em; }
.prose :deep(blockquote) { border-inline-start:3px solid var(--rr-border); padding-inline-start:.8em; color:var(--rr-muted); }
.prose :deep(:not(pre)>code), .prose :deep(pre) { background:rgba(var(--v-theme-on-surface),.07); border-radius:5px; padding:.1em .3em; font-size:.92em; }
.prose :deep(pre), .prose :deep(table) { display:block; overflow-x:auto; max-width:100%; border-collapse:collapse; }
.prose :deep(pre) { padding:.7em; white-space:pre; }
.prose :deep(:is(td,th)) { border:1px solid var(--rr-border); padding:.3em .6em; }
.rr-chat-content :deep(a) { color:rgb(var(--v-theme-secondary)); text-underline-offset:3px; }
.rr-chat-content :deep(img) { display:block; max-width:min(100%,32rem); max-height: min(48vh,360px); object-fit:contain; border-radius:8px; margin:.25em 0; }
.file { display:block; width:fit-content; max-width:100%; margin-top:5px; padding:5px 8px; border-radius:8px; background:rgba(var(--v-theme-on-surface),.055); font-size:.9em; }
</style>
