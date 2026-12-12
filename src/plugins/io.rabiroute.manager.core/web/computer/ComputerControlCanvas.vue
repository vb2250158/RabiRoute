<script setup lang="ts">
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { computed, ref, watch } from "vue";
import { computerAnnotationShapeSchema } from "@shared/agentInteractiveProtocol";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { drawingObject, drawingPoint, trackingTarget, windowPreviewPointers, type DrawingAnimation, type DrawingObject, type DrawingPoint } from "./computerControlDrawing";
const { t } = useI18n();
const props=defineProps<{ image:Record<string,unknown>; windowPoints?:unknown; disabled?:boolean; dynamicEnabled:boolean; trackingSupported?:boolean; durationMs?:unknown; backend?:unknown; rateHz?:unknown; busy?:boolean }>();
const emit=defineEmits<{show:[Record<string,unknown>];track:[Record<string,unknown>];}>();
const shapeSchema=computerAnnotationShapeSchema as {properties:{type:{enum:string[]};style:{properties:Record<string,{minimum?:number;maximum?:number}>}}};
const shape=ref(shapeSchema.properties.type.enum[0] || "");const objects=ref<DrawingObject[]>([]);const text=ref("");const drawing=ref(false);const style=ref<Record<string,unknown>>({});const expiry=ref("");const taskId=ref("");const layerId=ref(browserUuid());
const width=computed(()=>Number(props.image.width));const height=computed(()=>Number(props.image.height));const url=computed(()=>`data:${props.image.mimeType};base64,${props.image.data}`);
const minimizedPreview = computed(() => (props.image.source as Record<string, unknown> | undefined)?.minimized === true);
const isStroke = computed(() => ["rect","ellipse","arrow","path"].includes(shape.value));
const drawDurationMs = ref("");
const delayMs = ref("");
const holdMs = ref("");
const fadeOutMs = ref("");
const presets = {
  glow:{radius:5,opacity:.28},
  outline:{width:2,opacity:.7},
  shadow:{offsetX:2,offsetY:3,blur:3,opacity:.45},
};
const effectOptions = [{name:"glow",label:"柔光"},{name:"outline",label:"外描边"},{name:"shadow",label:"阴影"}] as const;
function effectEnabled(name:keyof typeof presets) {
  const effect = style.value[name] as {opacity?:number}|undefined;
  return Number(effect?.opacity)>0;
}
function setEffect(name:keyof typeof presets, enabled:boolean) {
  style.value[name] = enabled ? presets[name] : {opacity:0};
}
function milliseconds(value:string|number|null) {
  if(value==null || (typeof value==="string"&&!value.trim()))return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number>=0 ? number : undefined;
}
const animation = computed<DrawingAnimation|undefined>(() => {
  const durationMs = milliseconds(drawDurationMs.value);
  if(!isStroke.value || !durationMs)return undefined;
  const value:DrawingAnimation = {type:"draw",durationMs};
  const delay = milliseconds(delayMs.value), hold = milliseconds(holdMs.value), fade = milliseconds(fadeOutMs.value);
  if(delay!==undefined)value.delayMs=delay;
  if(hold!==undefined)value.holdMs=hold;
  if(fade!==undefined)value.fadeOutMs=fade;
  return value;
});
const targets = computed(() => objects.value.map(object => trackingTarget(object, width.value, height.value)).filter(Boolean));
const previewPointers = computed(() => windowPreviewPointers(props.image, props.windowPoints));
const labels:Record<string,string>={rect:"框",ellipse:"圈",arrow:"箭头",path:"路径",text:"文字",highlight:"高亮"};
let pointerId:number|undefined;let points:DrawingPoint[]=[];const preview=ref<DrawingObject>();
function point(event:PointerEvent){return drawingPoint(event.clientX,event.clientY,(event.currentTarget as SVGElement).getBoundingClientRect(),width.value,height.value);}
function start(event:PointerEvent){if(!drawing.value || props.disabled || !props.image.source)return;pointerId=event.pointerId;points=[point(event)];(event.currentTarget as Element).setPointerCapture(pointerId);preview.value=drawingObject(browserUuid(),shape.value,points,text.value,style.value,animation.value);}
function move(event:PointerEvent){if(pointerId!==event.pointerId)return;points.push(point(event));preview.value=drawingObject(preview.value!.id,shape.value,points,text.value,style.value,animation.value);}
function finish(event:PointerEvent){if(pointerId!==event.pointerId)return;move(event);if(preview.value)objects.value.push(preview.value);preview.value=undefined;pointerId=undefined;const element=event.currentTarget as Element;if(element.hasPointerCapture(event.pointerId))element.releasePointerCapture(event.pointerId);}
function cancel(){pointerId=undefined;preview.value=undefined;points=[];}
function show(){emit("show",{action:"annotation.show",layerId:layerId.value,source:props.image.source,objects:objects.value,durationMs:props.durationMs});}
function track(){emit("track",{action:"annotation.track.start",layerId:layerId.value,source:props.image.source,targets:targets.value,backend:props.backend,rateHz:props.rateHz,taskId:taskId.value,expiresAt:expiry.value?new Date(expiry.value).toISOString():null});}
watch(()=>props.image.source,()=>{objects.value=[];cancel();layerId.value=browserUuid();});
</script>
<template><section class="computer-canvas"><div v-if="!minimizedPreview" class="canvas-toolbar"><v-switch v-model="drawing" :label="t('在画面上准备标注')" :disabled="disabled || !image.source" hide-details density="compact" /><v-autocomplete v-model="shape" :items="shapeSchema.properties.type.enum.map(value=>({title:t(labels[value] || value),value}))" :label="t('图形')" density="compact" hide-details /><v-text-field v-if="shape === 'text'" v-model="text" :label="t('文字')" density="compact" hide-details /><v-text-field :model-value="style.color" :label="t('颜色（可选）')" density="compact" hide-details @update:model-value="style.color=$event" /><v-text-field :model-value="style.lineWidth" :label="t('线宽（可选）')" type="number" :min="shapeSchema.properties.style.properties.lineWidth.minimum" density="compact" hide-details @update:model-value="style.lineWidth=Number($event)" /><v-text-field :model-value="style.fontSize" :label="t('字号（可选）')" type="number" density="compact" hide-details @update:model-value="style.fontSize=Number($event)" /><v-text-field :model-value="style.opacity" :label="t('透明度（可选）')" type="number" :min="shapeSchema.properties.style.properties.opacity.minimum" :max="shapeSchema.properties.style.properties.opacity.maximum" density="compact" hide-details @update:model-value="style.opacity=Number($event)" /></div>
<div v-if="!minimizedPreview && isStroke" class="canvas-toolbar">
  <v-switch v-for="{name,label} in effectOptions" :key="name" :model-value="effectEnabled(name)" :label="t(label)" density="compact" hide-details @update:model-value="setEffect(name, Boolean($event))" />
  <v-text-field v-model="drawDurationMs" :label="t('描边时长（毫秒，可选）')" type="number" min="1" step="1" density="compact" hide-details />
  <template v-if="animation">
    <v-text-field v-model="delayMs" :label="t('延迟（毫秒，可选）')" type="number" min="0" step="1" density="compact" hide-details />
    <v-text-field v-model="holdMs" :label="t('停留（毫秒，可选）')" type="number" min="0" step="1" density="compact" hide-details />
    <v-text-field v-model="fadeOutMs" :label="t('淡出（毫秒，可选）')" type="number" min="0" step="1" density="compact" hide-details />
  </template>
</div>
<div class="canvas-image"><img :src="url" :alt="t('当前电脑画面')" draggable="false" />
<div v-if="previewPointers.length" class="window-pointer-layer" aria-hidden="true">
  <span v-for="pointer in previewPointers" :key="pointer.id" class="window-pointer"
    :class="{ 'near-right': pointer.x >= 76, 'near-bottom': pointer.y >= 82 }"
    :style="{ left: pointer.x + '%', top: pointer.y + '%', '--pointer-color': pointer.color, '--pointer-row': pointer.labelOffset }">
    <span class="window-pointer-name">{{ pointer.label }}</span>
  </span>
</div>
<svg v-if="!minimizedPreview" :viewBox="`0 0 ${width} ${height}`" :class="{drawing}" role="img" :aria-label="t('标注预览，不向电脑注入输入')" @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="cancel" @lostpointercapture="cancel"><defs><marker :id="`arrow-${layerId}`" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs><g v-for="object in [...objects,...(preview?[preview]:[])]" :key="object.id" :stroke="String(object.style?.color || 'currentColor')" :stroke-width="object.style?.lineWidth as number|undefined" :opacity="object.style?.opacity as number|undefined" fill="none"><ellipse v-if="object.type === 'ellipse' && object.bounds" :cx="object.bounds.x+object.bounds.width/2" :cy="object.bounds.y+object.bounds.height/2" :rx="object.bounds.width/2" :ry="object.bounds.height/2" /><polyline v-else-if="object.type === 'arrow' || object.type === 'path'" :points="object.points?.map(point=>`${point.x},${point.y}`).join(' ')" :marker-end="object.type === 'arrow' ? `url(#arrow-${layerId})` : undefined" /><text v-else-if="object.type === 'text' && object.bounds" :x="object.bounds.x" :y="object.bounds.y" :font-size="object.style?.fontSize as number|undefined" :fill="String(object.style?.color || 'currentColor')" stroke="none">{{ object.text }}</text><rect v-else-if="object.bounds" :x="object.bounds.x" :y="object.bounds.y" :width="object.bounds.width" :height="object.bounds.height" :fill="object.type === 'highlight' ? String(object.style?.color || 'currentColor') : 'none'" /></g></svg></div><p v-if="!minimizedPreview" class="canvas-note">{{ t('当前为待提交预览；只有目标电脑返回显示回执才表示原生标注已显示。') }}{{ objects.length }}{{ t(' 个图形。') }}</p>
<div v-if="!minimizedPreview" class="canvas-actions"><v-btn :disabled="!objects.length || disabled" :loading="busy" variant="tonal" @click="show">{{ t('在电脑显示静态标注') }}</v-btn><v-btn :disabled="!objects.length" variant="text" @click="objects=[]">{{ t('清空本次草稿') }}</v-btn></div><details v-if="!minimizedPreview"><summary>{{ t('持续跟踪这些目标') }}</summary><p class="canvas-note">{{ t('动态标注') }}{{ dynamicEnabled ? t('已开启') : t('未开启；请在设置中开启') }}{{ t('。使用已保存的跟踪方法和预算，持续处理会增加 CPU 占用。') }}</p><div class="canvas-toolbar"><v-text-field v-model="taskId" :label="t('所属任务标识')" :hint="t('跟随原任务生命周期，不因收起页面结束')" persistent-hint density="compact" /><v-text-field v-model="expiry" :label="t('到期时间（可选）')" type="datetime-local" density="compact" /><v-btn :disabled="disabled || !dynamicEnabled || !trackingSupported || !targets.length || !taskId" :loading="busy" variant="tonal" @click="track">{{ t('开始跟踪') }}</v-btn></div></details></section></template>
<style scoped>.computer-canvas{min-width:0;display:grid;gap:12px;}.canvas-toolbar{display:flex;align-items:start;flex-wrap:wrap;gap:10px;}.canvas-toolbar>*{min-width:140px;flex:1;}.canvas-image{position:relative;line-height:0;width:fit-content;max-width:100%;}.canvas-image img{display:block;max-width:100%;height:auto;}.canvas-image svg{position:absolute;inset:0;width:100%;height:100%;color:var(--rr-accent-strong);pointer-events:none;}.canvas-image svg.drawing{pointer-events:auto;touch-action:none;cursor:crosshair;}.canvas-note{color:var(--rr-muted);font-size:.8rem;line-height:1.6;}.canvas-actions{display:flex;gap:8px;flex-wrap:wrap;}summary{cursor:pointer;padding:8px 0;}
.window-pointer-layer { position: absolute; inset: 0; pointer-events: none; }
.window-pointer { position: absolute; width: calc(14px + var(--pointer-row) * 5px); height: calc(14px + var(--pointer-row) * 5px);
  transform: translate(-50%, -50%); border: 2px solid var(--pointer-color); border-radius: 50%; box-shadow: 0 0 0 1px #17212e; }
.window-pointer-name { position: absolute; left: 14px; top: calc(var(--pointer-row) * 19px - 4px); padding: 3px 5px; border-radius: 4px;
  background: #101923; color: #fff; font: 600 12px/1.2 system-ui, sans-serif; white-space: nowrap; }
.window-pointer.near-right .window-pointer-name { left: auto; right: 14px; }
.window-pointer.near-bottom .window-pointer-name { top: auto; bottom: calc(var(--pointer-row) * 19px - 4px); }
</style>
