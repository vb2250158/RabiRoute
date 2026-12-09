<script setup lang="ts">
import {computed} from 'vue';
import catalog from '../../../../../packages/autodl-workflows/catalog.json';
import type {FlowNode, MediaLink} from './workbenchEditor';
const p=defineProps<{node:FlowNode; nodes:FlowNode[]; links:MediaLink[]}>();
const emit=defineEmits<{config:[FlowNode['config']];links:[MediaLink[]]}>();
const id=(n:FlowNode):string=>n.config.legacyCardId || n.id;
const kinds=['image','video','audio'];
const fields=computed(()=>Object.entries(catalog.find(w=>w.id===p.node.config.command?.workflowId)?.input_rules ?? {}).filter(([,r])=>r && kinds.includes(r.type)));
const sources = (kind: string) => p.nodes.filter(candidate => candidate.kind === 'asset' && candidate.config.mediaKind === kind
  && (candidate.config.assetId || candidate.config.providerUrl)).map(node => ({ id: id(node), title: node.title || id(node) }));
const hasDirect=(key:string)=>{const v=p.node.config.command?.parameters?.[key];return v!==undefined && v!=='';};
const issues=computed(()=>p.links.flatMap(link=>{
  if(link.to!==id(p.node) || !link.parameter)return [];
  const key=link.parameter,field=fields.value.find(([name])=>name===key),source=p.nodes.find(n=>id(n)===link.from);
  const reason=!field?'当前工作流没有此媒体字段':source?.config.mediaKind!==field[1].type?'来源素材类型不匹配':hasDirect(key)?'已同时手填和连接素材':'';
  return reason?[{key,reason}]:[];
}));
function bind(parameter:string,from:string){const to=id(p.node),next=p.links.filter(l=>l.to!==to || l.parameter!==parameter);if(from)next.push({from,to,parameter});emit('links',next);}
</script>
<template>
  <label v-if="node.kind === 'asset' && !node.config.assetId" class="media-field">
    素材网址（可选）
    <input type="url" placeholder="https://…" :value="node.config.providerUrl || ''"
      @input="emit('config', { ...node.config, providerUrl: ($event.target as HTMLInputElement).value })">
  </label>
  <fieldset v-else-if="node.kind === 'generate' && (fields.length || issues.length)" class="media-bindings">
    <legend>从素材节点填写参数</legend>
    <p v-for="issue in issues" :key="issue.key" role="alert">
      {{ issue.key }}：{{ issue.reason }}。
      <button type="button" @click="bind(issue.key, '')">解除连线</button>
    </p>
    <v-autocomplete v-for="[key, rule] in fields" :key="key" :label="key" :items="sources(rule.type)" item-title="title" item-value="id"
      :disabled="hasDirect(key)" :model-value="links.find(link => link.to === id(node) && link.parameter === key)?.from || null"
      :hint="hasDirect(key) ? '清空已填写的值后可连接素材' : undefined" persistent-hint clearable
      @update:model-value="value => bind(key, value || '')" />
  </fieldset>
</template>

<style scoped>
.media-field { display:grid; gap:6px; min-width:0; color:var(--wb-muted); font-size:12px; }
.media-field input { width:100%; min-width:0; padding:6px 9px; border:1px solid var(--wb-border); border-radius:6px; background:var(--wb-input); color:var(--wb-text); }
.media-bindings { display:grid; gap:8px; min-width:0; border:0; padding:8px 0 0; }
.media-bindings legend { color:var(--wb-muted); font-size:12px; }
.media-bindings p { margin:0; font-size:12px; overflow-wrap:anywhere; }
.media-bindings button { color:var(--wb-accent); }
</style>
