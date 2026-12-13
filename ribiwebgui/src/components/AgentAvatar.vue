<script setup lang="ts">
import {computed,onMounted,ref,watch} from 'vue';
import {pluginCatalogStore} from '../pluginCatalogStore';
import {agentAvatarPresentation} from '../agentAdapters/agentAvatarPresentation';
import {useI18n} from '../i18n';
const props=withDefaults(defineProps<{provider?:string;kind?:'agent'|'user';size?:number}>(),{kind:'agent',size:36});
const {t}=useI18n();
const failed=ref('');
const tiled=ref(false);
const imageElement=ref<HTMLImageElement>();
const presentation=computed(()=>agentAvatarPresentation(props.provider,pluginCatalogStore.agentAdapters.value));
const url=computed(()=>props.kind==='agent'?presentation.value.url:undefined);
const label=computed(()=>props.kind==='user'?t('用户'):presentation.value.label||t('Agent'));
// Without a plate the fallback glyph fills more of its box than a padded icon did.
const glyphSize=computed(()=>Math.round(props.size*.78));
function imageFailed(event:Event){
  if(event.currentTarget!==imageElement.value)return;
  const source=(event.currentTarget as HTMLImageElement).getAttribute('src');
  if(source&&source===url.value)failed.value=source;
}

/**
 * Dark artwork on a transparent field disappears on the dark theme. Instead of a plate, the
 * dark theme lifts the artwork's luminance (see the filter below). Artwork that is mostly opaque
 * and carries its own light figure already has a background of its own, so it is left untouched.
 */
const LIFT_FILTER_ID='rr-avatar-lift';
const tileProbes=new Map<string,Promise<boolean>>();
function readOwnTile(image:HTMLImageElement){
  try{
    const canvas=document.createElement('canvas');
    canvas.width=16;canvas.height=16;
    const context=canvas.getContext('2d',{willReadFrequently:true});
    if(!context)return false;
    context.drawImage(image,0,0,16,16);
    const {data}=context.getImageData(0,0,16,16);
    let opaque=0,light=0;
    for(let index=0;index<data.length;index+=4){
      if((data[index+3]??0)<200)continue;
      opaque++;
      const luminance=(0.2126*(data[index]??0)+0.7152*(data[index+1]??0)+0.0722*(data[index+2]??0))/255;
      if(luminance>.6)light++;
    }
    // Mostly opaque with light parts of its own: the image brings its own background and figure.
    return opaque>=data.length/4*.6&&light>=opaque*.05;
  }catch{return false;}
}
function ownTile(source:string){
  let probe=tileProbes.get(source);
  if(!probe){
    probe=new Promise<boolean>(resolve=>{
      const image=new Image();
      image.onload=()=>resolve(readOwnTile(image));
      image.onerror=()=>resolve(false);
      image.src=source;
    });
    tileProbes.set(source,probe);
  }
  return probe;
}
watch(url,source=>{
  tiled.value=false;
  if(!source)return;
  void ownTile(source).then(result=>{if(url.value===source)tiled.value=result;});
},{immediate:true});
/** One hidden filter definition per document; CSS references it by id. */
function ensureLiftFilter(){
  if(typeof document==='undefined'||!document.body||document.getElementById(LIFT_FILTER_ID))return;
  const namespace='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(namespace,'svg');
  svg.setAttribute('width','0');svg.setAttribute('height','0');
  svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
  svg.style.position='absolute';
  const filter=document.createElementNS(namespace,'filter');
  filter.setAttribute('id',LIFT_FILTER_ID);
  filter.setAttribute('color-interpolation-filters','sRGB');
  // Luminance -> lift dark values toward white, keep light values -> add the difference back.
  const curve='1 0.781 0.625 0.531 0.5 0.625 0.75 0.875 1';
  filter.innerHTML='<feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 1 0" result="lum"/>'
    +'<feComponentTransfer in="lum" result="lifted">'
    +'<feFuncR type="table" tableValues="'+curve+'"/><feFuncG type="table" tableValues="'+curve+'"/><feFuncB type="table" tableValues="'+curve+'"/>'
    +'</feComponentTransfer>'
    +'<feComposite in="lifted" in2="lum" operator="arithmetic" k1="0" k2="1" k3="-1" k4="0" result="delta"/>'
    +'<feComposite in="SourceGraphic" in2="delta" operator="arithmetic" k1="0" k2="1" k3="1" k4="0"/>';
  svg.appendChild(filter);
  document.body.appendChild(svg);
}
onMounted(ensureLiftFilter);
</script>
<template>
  <span class="agent-avatar" :class="{'agent-avatar-artwork':url&&failed!==url,'agent-avatar-tiled':tiled}" role="img" :aria-label="label" :title="label" :style="{width:`${size}px`,height:`${size}px`}">
    <img v-if="url&&failed!==url" ref="imageElement" :key="url" :src="url" alt="" loading="lazy" decoding="async" @error="imageFailed" />
    <v-icon v-else :icon="kind==='user'?'mdi-account-outline':presentation.icon" :size="glyphSize" />
  </span>
</template>
<style scoped>
.agent-avatar{display:inline-flex;align-items:center;justify-content:center;flex:none;box-sizing:border-box;color:rgb(var(--v-theme-on-surface));}
.agent-avatar img{display:block;width:100%;height:100%;object-fit:contain;}
/* Artwork with its own square background reads as an app icon instead of a hard tile. */
.agent-avatar-tiled img{border-radius:22%;}
html[data-rabiroute-theme="dark"] .agent-avatar-artwork img{filter:url(#rr-avatar-lift);}
html[data-rabiroute-theme="dark"] .agent-avatar-tiled img{filter:none;}
</style>
