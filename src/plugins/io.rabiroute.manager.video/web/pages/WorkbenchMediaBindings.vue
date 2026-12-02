<script setup lang="ts">
import {computed} from 'vue';
import catalog from '../../../../../packages/autodl-workflows/catalog.json';
import type {FlowNode, MediaLink} from './workbenchEditor';
const p=defineProps<{node:FlowNode; nodes:FlowNode[]; links:MediaLink[]}>();
const emit=defineEmits<{config:[FlowNode['config']];links:[MediaLink[]]}>();
const id=(n:FlowNode):string=>n.config.legacyCardId || n.id;
const kinds=['image','video','audio'];
const fields=computed(()=>Object.entries(catalog.find(w=>w.id===p.node.config.command?.workflowId)?.input_rules ?? {}).filter(([,r])=>r && kinds.includes(r.type)));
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
<fieldset v-if="node.kind==='asset'"><legend>云端工作流素材</legend>
<label>媒体类型<select :value="node.config.mediaKind || ''" @change="emit('config',{...node.config,mediaKind:($event.target as HTMLSelectElement).value})"><option value="">选择类型</option><option value="image">图片</option><option value="video">视频</option><option value="audio">音频</option></select></label>
<label>服务商可访问的 HTTP(S) 地址<input type="url" placeholder="https://…" :value="node.config.providerUrl || ''" @input="emit('config',{...node.config,providerUrl:($event.target as HTMLInputElement).value})"></label><small>本地文件不会自动上传。</small></fieldset>
<fieldset v-else-if="node.kind==='generate' && (fields.length || issues.length)"><legend>从素材节点填写参数</legend>
<p v-for="issue in issues" :key="issue.key" role="alert">{{issue.key}}：{{issue.reason}}。<button type="button" @click="bind(issue.key,'')">解除连线</button></p>
<label v-for="[key,rule] in fields" :key="key">{{key}}<select :disabled="hasDirect(key)" :value="links.find(l=>l.to===id(node) && l.parameter===key)?.from || ''" @change="bind(key,($event.target as HTMLSelectElement).value)"><option value="">不连接素材</option><option v-for="src in nodes.filter(n=>n.kind==='asset' && n.config.mediaKind===rule.type && n.config.providerUrl)" :key="id(src)" :value="id(src)">{{src.title || id(src)}}</option></select></label><small>已直接填写的字段需先清空，才能连接素材。</small></fieldset>
</template>
