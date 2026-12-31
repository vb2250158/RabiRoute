<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useDisplay } from 'vuetify';
import type { HistoryQqRoute, QqConversation, QqDirectoryContact, QqGroupMember } from '@shared/qqConversationHistory';
import { NapcatState, type NapcatHealthSnapshot } from '@shared/napcatStateContract';
import { useMessageReadSource } from '../source';
import { useI18n } from '../../i18n/index';
import { userFacingError } from '../../userFacingError';
import MessageEndpointHistory from './MessageEndpointHistory.vue';
import QqAvatar from './QqAvatar.vue';
import QqGroupMembers from './QqGroupMembers.vue';
import QqReadNotice from './QqReadNotice.vue';
import HistoryConversationLayout from '../../agentSessions/components/HistoryConversationLayout.vue';
import { qqConversationTime } from '../../qqChatLayout';
import { waitForChatHistoryFrame } from '../../personaChatHistoryLayout';
import {qqNavigationRead} from '../../qqPreviewQueue';
import { messageServiceHistoryUrl, type MessageServiceHistoryScope } from '../model/messageServiceHistoryClient';
import { mergeQqConversations, qqConversationIdentity, qqConfiguredRoute, qqMessagePreview,qqPartsPreview,qqDisplayParts,type QqHistoryRecord } from '../../qqMessagePresentation';

const props = defineProps<{roleId:string;version:number;messageVersion?:number;active:boolean;routes:HistoryQqRoute[];
  gatewayConnectionChange?: { gatewayId: string }; historyScope?:MessageServiceHistoryScope}>();
const {fetch,deviceId} = useMessageReadSource(), {t,locale} = useI18n();
const display = useDisplay();
const narrow = computed(()=>display.width.value<=760);
const conversations = ref<QqConversation[]>([]), selectedKey = ref('');
const directoryConversations = ref<QqConversation[]>([]);
// A live summary can replace the displayed preview of a saved conversation.
// Keep the original archive rows so revoking one account can undo just that overlay.
let archiveRows: QqConversation[] = [];
let requireSelection = false;
const deniedAccounts = new Set<string>();
const search = ref(''), cursor = ref<string|null>(null), loading = ref(false), error = ref(''), directoryWarning = ref(''), directoryDetail = ref('');
const signedOutRoutes = ref<HistoryQqRoute[]>([]);
const contacts = ref(new Map<string,QqDirectoryContact>()), members = ref<QqGroupMember[]>([]), membersLoading = ref(false), memberError = ref('');
const membersOpen=ref(false);
const accountIds=ref(new Map<string,string>());
const availableAccounts=ref(new Set<string>());
const memberSnapshots=new Map<string,QqGroupMember[]>();
let memberRequestKey='';
const detailOpen = ref(false);
let detailPosition:{key:string;y:number}|undefined, restorePosition:AbortController|undefined;
let request:AbortController|undefined, memberRequest:AbortController|undefined, directoryRequest:AbortController|undefined;
let pendingRefresh=false;
let pendingDirectoryRefresh = false;
let disposed = false;
function cancelReads() {
  pendingRefresh = pendingDirectoryRefresh = false;
  const previous = [restorePosition, request, memberRequest, directoryRequest];
  restorePosition = request = memberRequest = directoryRequest = undefined;
  loading.value = membersLoading.value = false;
  for (const controller of previous) controller?.abort();
}
const selected = computed(()=>conversations.value.find(item=>item.conversationKey===selectedKey.value));
const senderNames = computed(()=>Object.fromEntries(members.value.map(member=>[member.id,member.name]).concat(selected.value?.kind==='private'?[[selected.value.target,nameFor(selected.value)]]:[])));
const senderAvatars=computed(()=>{
  const names=new Map<string,string|null>();
  for(const member of members.value)names.set(member.name,names.has(member.name)?null:member.id);
  return Object.fromEntries([...[...names].filter((entry):entry is [string,string]=>entry[1]!==null),...members.value.map(member=>[member.id,member.id])]);
});
const accountKey = (routeId?:string, instanceId?:string) => JSON.stringify([routeId,instanceId??'']);
const ownerOf = (row:QqConversation) => accountKey(row.gatewayId,row.instanceId);
const ownQqId=computed(()=>selected.value?accountIds.value.get(ownerOf(selected.value)):undefined);
const qqLive=computed(()=>Boolean(selected.value&&availableAccounts.value.has(ownerOf(selected.value))));
const routeFor = (conversation:QqConversation) => qqConfiguredRoute(conversation,props.routes);
const contactKey = (routeId:string,instanceId:string|undefined,kind:string,target:string)=>JSON.stringify([routeId,instanceId??'',kind,target]);
const groupNames=computed(()=>new Map([...contacts.value.values()].filter(row=>row.kind==='group').map(row=>[row.target,row.name])));
const nameFor = (conversation:QqConversation) => contacts.value.get(contactKey(conversation.gatewayId??'',conversation.instanceId,conversation.kind,conversation.target))?.name || (conversation.kind==='group'?groupNames.value.get(conversation.target):undefined) || `${t(conversation.kind==='group'?'群聊':conversation.kind==='private'?'私聊':'历史会话')} ${conversation.target}`;
const visible = computed(()=>conversations.value.filter(item=>!(search.value||'').trim() || (nameFor(item)+' '+item.target).toLowerCase().includes((search.value||'').trim().toLowerCase())).sort((a,b)=>b.time-a.time));
const historyOpen=ref(false);
const conversationSections=computed(()=>[
  {id:'current',historical:false,rows:visible.value.filter(row=>routeFor(row))},
  {id:'historical',historical:true,rows:visible.value.filter(row=>!routeFor(row))}
]);
watch([search,()=>selectedKey.value,()=>Boolean(selected.value&&!routeFor(selected.value))],()=>{if(search.value?.trim()||(selected.value&&!routeFor(selected.value)))historyOpen.value=true;});
const firstConversation=()=>conversationSections.value.find(section=>section.rows.length)?.rows[0];
function latestMessage(record:QqHistoryRecord){
  const row=selected.value;if(!row||record.time<row.time)return;
  const prefix=row.kind==='group'?(record.qqSenderName||senderNames.value[record.sender??'']||record.sender||''):'';
  const preview=(prefix?prefix+': ':'')+qqPartsPreview(qqDisplayParts(record.text,record.qqParts,record.attachments)).slice(0,120);
  conversations.value[conversations.value.indexOf(row)]={...row,time:record.time,preview,previewFormat:'plain'};
}
function accessDenied(cause:unknown) {
  const status=(cause as {status?:unknown}|null)?.status;
  return status===401||status===403;
}
async function json(url:string,signal:AbortSignal) {
  const response=await (url.startsWith('/api/agent/qq/')?qqNavigationRead(signal,()=>fetch(url,{signal})):fetch(url,{signal}));
  if(accessDenied(response)) throw Object.assign(new Error(t('请检查登录状态和访问权限，然后重试。')),{status:response.status});
  const result=await response.json();
  if(!response.ok||result.code!==0)throw new Error(result.message||result.errorCode||t('消息记录读取失败'));
  return result.data;
}
function discardLiveAccounts(retired:Set<string>) {
  if(!retired.size)return;
  for(const key of memberSnapshots.keys()) {
    const [routeId,instanceId]=JSON.parse(key);
    if(retired.has(accountKey(routeId,instanceId)))memberSnapshots.delete(key);
  }
  if(selected.value&&retired.has(ownerOf(selected.value))) {
    // Do not immediately open the previous target using the replacement login.
    requireSelection=true;
    selectedKey.value='';
    membersOpen.value=detailOpen.value=false;
    detailPosition=undefined;
    restorePosition?.abort();
    memberRequest?.abort();
    memberRequest=undefined;
    memberRequestKey='';
    members.value=[];memberError.value='';membersLoading.value=false;
  }
  conversations.value=[
    ...conversations.value.filter(row=>!retired.has(ownerOf(row))),
    ...archiveRows.filter(row=>retired.has(ownerOf(row)))
  ];
}
async function isQqSignedOut(route:HistoryQqRoute, signal:AbortSignal):Promise<boolean> {
  if(!route.instanceId) return false;
  try {
    const response=await fetch('/api/message/napcat-health',{
      method:'POST', signal, headers:{'Content-Type':'application/json'},
      body:JSON.stringify({gatewayId:route.routeId,instanceId:route.instanceId,inspectProcesses:false})
    });
    if(!response.ok) return false;
    const health: NapcatHealthSnapshot=await response.json();
    const state=health.loginState ?? health.state;
    return state===NapcatState.Offline || state===NapcatState.LoginRequired || state===NapcatState.QuickLoginAvailable
      || state===NapcatState.QrLoginRequired || state===NapcatState.QuickLoginInvalid || state===NapcatState.ManualLogin;
  } catch { return false; }
}
async function loadContacts() {
  if (disposed || !props.active) return;
  if (directoryRequest && !directoryRequest.signal.aborted) {
    pendingDirectoryRefresh = true;
    return;
  }
  pendingDirectoryRefresh = false;
  const controller=new AbortController();directoryRequest=controller;
  const collected=new Map(contacts.value);let failed=false;const warnings=new Set<string>(),failures:string[]=[];
  const signedOut:HistoryQqRoute[]=[];
  const accounts=new Map(accountIds.value),available=new Set<string>();
  const retired=new Set<string>(),denied=new Set<string>();
  function forget(key:string) {
    retired.add(key);
    accounts.delete(key);
    const prefix=key.slice(0,-1)+',';
    for(const contact of collected.keys())if(contact.startsWith(prefix))collected.delete(contact);
  }
  try {
  // Keep account reads bounded while allowing an unavailable account to fail locally.
  for(let start=0;start<props.routes.length;start+=2) {
    const batch=props.routes.slice(start,start+2);
    const results=await Promise.allSettled(batch.map(async route=>{
      try {
        const directory=await json(`/api/agent/qq/contacts?${new URLSearchParams({routeId:route.routeId,...(props.historyScope && route.instanceId ? {instanceId:route.instanceId}:{})})}`,controller.signal);
        const directoryUnavailable=Array.isArray(directory.warnings)&&directory.warnings.includes('QQ_GROUP_LIST_UNAVAILABLE')
          && directory.warnings?.includes('QQ_FRIEND_LIST_UNAVAILABLE');
        if(directory.account?.userId && !directoryUnavailable) return directory;
        if(!await isQqSignedOut(route,controller.signal)) return directory;
      } catch(cause) {
        if(controller.signal.aborted||accessDenied(cause)||!await isQqSignedOut(route,controller.signal)) throw cause;
      }
      return null;
    }));
    if(controller.signal.aborted)return;
    for(const [index,result] of results.entries()) {
      const route=batch[index]!;
      if(result.status==='rejected'){
        if(accessDenied(result.reason)) {
          const keys=route.instanceId ? [accountKey(route.routeId,route.instanceId)]
            : [...accounts.keys()].filter(key=>JSON.parse(key)[0]===route.routeId);
          for(const key of keys){forget(key);denied.add(key);}
        }
        failed=true;failures.push(userFacingError(result.reason));continue;
      }
      if(!result.value){signedOut.push(route);continue;}
      try {
      const {instanceId:instance,account,entries,warnings:routeWarnings=[]}=result.value;
      const id=account?.userId;
      if((result.value.routeId!==undefined&&result.value.routeId!==route.routeId)||
        typeof instance!=='string'||!instance.trim()||(route.instanceId&&route.instanceId!==instance)||
        typeof id!=='string'||!id.trim())throw new Error(t('QQ 账号状态暂时无法更新。'));
      const key=accountKey(route.routeId,instance);
      // A confirmed owner change also retires the previous account if the new list is malformed.
      if(accounts.has(key)&&accounts.get(key)!==id)forget(key);
      if(!Array.isArray(entries)||!Array.isArray(routeWarnings)||routeWarnings.some((value:unknown)=>typeof value!=='string'))
        throw new Error(t('QQ 账号状态暂时无法更新。'));
      const incoming=entries.filter((contact:QqDirectoryContact|null):contact is QqDirectoryContact=>
        (contact?.kind==='group'||contact?.kind==='private')&&typeof contact.target==='string'&&contact.target.trim().length>0&&
        typeof contact.name==='string'&&(contact.preview===undefined||typeof contact.preview==='string')&&
        (contact.time===undefined||(typeof contact.time==='number'&&Number.isFinite(new Date(contact.time*1000).getTime()))));
      if(incoming.length!==entries.length){
        failed=true;failures.push(t('QQ 账号状态暂时无法更新。'));
        if(!incoming.length)continue;
      }
      accounts.set(key,id);available.add(key);
      for(const warning of routeWarnings)warnings.add(warning);
      for(const kind of ['group','private']) {
        if(incoming.length!==entries.length||routeWarnings.includes(kind==='group'?'QQ_GROUP_LIST_UNAVAILABLE':'QQ_FRIEND_LIST_UNAVAILABLE'))continue;
        const prefix=JSON.stringify([route.routeId,instance??'',kind]).slice(0,-1)+',';
        for(const key of collected.keys())if(key.startsWith(prefix))collected.delete(key);
      }
      for(const contact of incoming)collected.set(contactKey(route.routeId,instance,contact.kind,contact.target),contact);
      if(result.value.warnings?.length)failed=true;
      } catch(cause) { failed=true;failures.push(userFacingError(cause)); }
    }
  }
  if(!controller.signal.aborted&&directoryRequest===controller){
    discardLiveAccounts(retired);
    for(const key of denied)deniedAccounts.add(key);
    for(const key of available)deniedAccounts.delete(key);
    contacts.value=collected;accountIds.value=accounts;availableAccounts.value=available;signedOutRoutes.value=signedOut;
    directoryWarning.value=!failed?'':failures.length?t('部分 QQ 连接暂时无法更新，已有会话仍可查看。')
      :[...warnings].every(warning=>warning==='QQ_RECENT_CONTACT_UNAVAILABLE')?t('近期会话摘要暂未更新，群与好友仍可浏览。'):t('部分 QQ 资料暂未更新，已有会话仍可查看。');
    const labels:Record<string,string>={QQ_GROUP_LIST_UNAVAILABLE:t('群资料暂时不可用'),QQ_FRIEND_LIST_UNAVAILABLE:t('好友资料暂时不可用'),QQ_LOGIN_INFO_UNAVAILABLE:t('QQ 账号状态暂时无法更新。'),QQ_RECENT_CONTACT_UNAVAILABLE:t('近期会话摘要暂时不可用')};
    directoryDetail.value=[...failures,...[...warnings].map(warning=>labels[warning]||warning)].join('\n');
    directoryConversations.value=[...collected].map(([key,contact])=>{
      const [gatewayId,instanceId]=JSON.parse(key) as [string,string];
      return {conversationKey:`qq-live:${key}`,gatewayId,instanceId,kind:contact.kind,target:contact.target,time:contact.time??0,preview:contact.preview??'',previewFormat:'plain' as const};
    });
    const retained=selected.value;
    conversations.value=mergeQqConversations(directoryConversations.value,conversations.value);
    const same=retained&&conversations.value.find(row=>qqConversationIdentity(row)===qqConversationIdentity(retained));
    if(same)selectedKey.value=same.conversationKey;
    else if(!requireSelection&&!selected.value&&firstConversation())selectedKey.value=firstConversation()!.conversationKey;
  }
  } catch(cause) {
    if(!controller.signal.aborted&&directoryRequest===controller){directoryWarning.value=t('部分 QQ 连接暂时无法更新，已有会话仍可查看。');directoryDetail.value=userFacingError(cause);}
  } finally {
    if (directoryRequest === controller) {
      directoryRequest = undefined;
      if (pendingDirectoryRefresh && props.active && !controller.signal.aborted) void loadContacts();
    }
  }
}
async function load(older=false) {
  if (disposed || !props.active) return;
  if(request){if(!older)pendingRefresh=true;return;}
  const controller=new AbortController();request=controller;loading.value=true;error.value='';
  try {
    const query=new URLSearchParams();if(older&&cursor.value)query.set('cursor',cursor.value);
    const url=props.historyScope ? messageServiceHistoryUrl(props.historyScope,'conversations',query)
      : `/api/roles/${encodeURIComponent(props.roleId)}/message-history-conversations?${query}`;
    const data=await json(url,controller.signal);
    if(controller.signal.aborted)return;
    const retained=selected.value;
    const incoming=(data.conversations as QqConversation[]).map(row=>({...row,preview:row.previewFormat==='plain'?row.preview:qqMessagePreview(row.preview)}));
    const retainedArchive=older?archiveRows:retained?archiveRows.filter(row=>qqConversationIdentity(row)===qqConversationIdentity(retained)):[];
    archiveRows=mergeQqConversations(retainedArchive,incoming);
    conversations.value=older?mergeQqConversations(conversations.value,incoming):mergeQqConversations(retained?[retained]:[],mergeQqConversations(incoming,directoryConversations.value));
    cursor.value=data.nextConversationCursor;
    if(!requireSelection&&!selected.value&&firstConversation())selectedKey.value=firstConversation()!.conversationKey;
  }catch(cause){if(!controller.signal.aborted)error.value=userFacingError(cause);}
  finally {
    if (request === controller) {
      request = undefined;
      loading.value = false;
      if (pendingRefresh && props.active && !controller.signal.aborted) {
        pendingRefresh = false;
        void load();
      }
    }
  }
}
const conversationLayout=ref<{scrollElement?:HTMLElement;restoreScroll(top:number):void}>();
function showList(){restorePosition?.abort();detailPosition={key:selected.value?qqConversationIdentity(selected.value):selectedKey.value,y:conversationLayout.value?.scrollElement?.scrollTop??0};detailOpen.value=false;}
async function choose(conversation:QqConversation){
  restorePosition?.abort();
  const identity=qqConversationIdentity(conversation);
  const position=narrow.value&&!detailOpen.value&&selected.value&&qqConversationIdentity(selected.value)===identity&&detailPosition?.key===identity?detailPosition.y:undefined;
  requireSelection=false;
  selectedKey.value=conversation.conversationKey;detailOpen.value=true;
  if(position===undefined)return;
  const controller=new AbortController();restorePosition=controller;
  const interrupt=()=>controller.abort(),events=['wheel','touchstart','pointerdown','keydown'] as const;
  const scroller=conversationLayout.value?.scrollElement;
  for(const event of events)scroller?.addEventListener(event,interrupt,{passive:true});
  try{await nextTick();for(let frame=0;frame<8;frame++){if(!await waitForChatHistoryFrame(controller.signal))break;conversationLayout.value?.restoreScroll(position);}}
  finally{for(const event of events)scroller?.removeEventListener(event,interrupt);}
}
async function loadMembers() {
  if (disposed) return;
  const conversation=selected.value;
  const cacheKey=JSON.stringify([conversation?.gatewayId,conversation?.instanceId,ownQqId.value,conversation?.target]);
  if(memberRequest&&!memberRequest.signal.aborted&&memberRequestKey===cacheKey)return;
  memberRequest?.abort();memberRequest=undefined;memberRequestKey=cacheKey;
  members.value=memberSnapshots.get(cacheKey)??[];memberError.value='';membersLoading.value=false;
  if(!props.active||conversation?.kind!=='group')return;
  if(deniedAccounts.has(ownerOf(conversation))){memberError.value=t('请检查登录状态和访问权限，然后重试。');return;}
  const route=routeFor(conversation);
  if(!route){memberError.value=t('此会话的 QQ 连接不可用，仍可浏览已有记录。');return;}
  const controller=new AbortController();memberRequest=controller;membersLoading.value=true;
  try {
    const data=await json(`/api/agent/qq/group-members?${new URLSearchParams({routeId:route.routeId,kind:'group',target:conversation.target,...(props.historyScope && route.instanceId ? {instanceId:route.instanceId}:{})})}`,controller.signal);
    if(controller.signal.aborted||memberRequestKey!==cacheKey)return;
    if(!Array.isArray(data?.entries)||(data.routeId!==undefined&&data.routeId!==route.routeId)||
      (conversation.instanceId&&data.instanceId!==undefined&&data.instanceId!==conversation.instanceId)||
      (data.target!==undefined&&data.target!==conversation.target))throw new Error(t('QQ 账号状态暂时无法更新。'));
    const rows=data.entries.filter((member:QqGroupMember)=>typeof member?.id==='string'&&member.id.trim()&&typeof member.name==='string');
    if(rows.length!==data.entries.length) {
      if(rows.length)members.value=rows;
      throw new Error(t('QQ 账号状态暂时无法更新。'));
    }
    memberSnapshots.delete(cacheKey);memberSnapshots.set(cacheKey,rows);
    while(memberSnapshots.size>8)memberSnapshots.delete(memberSnapshots.keys().next().value!);
    members.value=rows;
  }catch(cause){
    if(!controller.signal.aborted&&memberRequestKey===cacheKey){
      if(accessDenied(cause)){memberSnapshots.delete(cacheKey);members.value=[];}
      memberError.value=userFacingError(cause);
    }
  }
  finally{if(memberRequest===controller){membersLoading.value=false;memberRequest=undefined;}}
}
watch([()=>selected.value?qqConversationIdentity(selected.value):'',ownQqId,()=>props.active],([identity,account,active],[previousIdentity,previousAccount])=>{
  if(!active||identity!==previousIdentity||account!==previousAccount)membersOpen.value=false;
  void loadMembers();
});
watch(()=>props.routes,()=>{directoryRequest?.abort();directoryRequest=undefined;signedOutRoutes.value=[];if(props.active){void loadContacts();void loadMembers();}});
watch([()=>props.active,()=>signedOutRoutes.value.length>0],([active,signedOut],_,cleanup)=>{
  if(!active||!signedOut||typeof window==='undefined')return;
  const refresh=()=>void loadContacts();
  window.addEventListener('focus',refresh);
  cleanup(()=>window.removeEventListener('focus',refresh));
});
watch(() => props.gatewayConnectionChange, change => {
  if (props.active && !deviceId && change && props.routes.some(route => route.routeId === change.gatewayId)) void loadContacts();
});
watch(() => props.active, active => {
  if (active) { void load(); void loadContacts(); }
  else cancelReads();
}, { immediate: true });
watch(()=>props.version,()=>{if(props.active)void load();});
watch(()=>props.messageVersion,()=>{if(props.active){void load();if(signedOutRoutes.value.length)void loadContacts();}});
onBeforeUnmount(() => {
  disposed = true;
  cancelReads();
});
</script>

<template>
  <HistoryConversationLayout ref="conversationLayout" :items="[]" :conversation-count="visible.length" :selected="selectedKey" v-model:search="search" :loading="loading" :has-details="selected?.kind==='group'" details-title="群成员" v-model:detail-open="detailOpen" v-model:info-open="membersOpen" @back="showList">
    <template #list-actions><v-btn icon="mdi-refresh" size="small" variant="text" :aria-label="t('刷新会话')" @click="load();loadContacts()" /></template>
    <template #list-notice>
      <QqReadNotice v-if="error" summary="会话暂时无法更新，已有记录仍可查看。" :detail="error" @retry="load()" />
      <QqReadNotice v-for="route in signedOutRoutes" :key="route.routeId" summary="QQ 未登录"
        :detail="routes.length>1?route.name:undefined" :retryable="false">
        <slot v-if="!deviceId" name="login" />
      </QqReadNotice>
      <QqReadNotice v-if="directoryWarning" :summary="directoryWarning" :detail="directoryDetail" @retry="loadContacts();loadMembers()" />
    </template>
    <template #list>
        <component :is="section.historical?'details':'div'" v-for="section in conversationSections" v-show="section.rows.length" :key="section.id" class="qq-conversation-list rr-panel-enter" :class="{'qq-historical-conversations':section.historical}" :open="section.historical?historyOpen:undefined" @toggle="section.historical&&(historyOpen=($event.target as HTMLDetailsElement).open)">
          <summary v-if="section.historical&&section.rows.length" class="qq-history-summary">{{ t('历史记录') }} · {{ section.rows.length }}</summary>
        <v-list-item v-for="conversation in section.rows" :key="conversation.conversationKey" class="qq-conversation-row" :active="selectedKey===conversation.conversationKey" @click="choose(conversation)">
          <template #prepend><QqAvatar :id="conversation.kind==='unknown'?undefined:conversation.target" :kind="conversation.kind==='group'?'group':'private'" :name="nameFor(conversation)" /></template>
          <v-list-item-title class="qq-conversation-title" data-no-i18n><span :title="nameFor(conversation)">{{ nameFor(conversation) }}</span><small v-if="!routeFor(conversation)" class="qq-source-badge" :title="`${conversation.gatewayId??''} ${conversation.instanceId??''}`">{{ t('历史记录') }}</small><small v-else-if="routes.length>1" class="qq-source-badge" :title="routeFor(conversation)?.name">{{ routeFor(conversation)?.name }}</small><time v-if="conversation.time" :title="new Date(conversation.time*1000).toLocaleString(locale)">{{ qqConversationTime(conversation.time,undefined,locale) }}</time></v-list-item-title>
          <v-list-item-subtitle data-no-i18n>{{ conversation.preview }}</v-list-item-subtitle>
        </v-list-item>
        </component>
      <div v-if="!visible.length&&!loading" class="text-body-2 text-medium-emphasis pa-3">{{ t('暂无匹配会话。') }}</div>
      <v-btn v-if="cursor" :disabled="loading" variant="text" @click="load(true)">{{ t('更多会话') }}</v-btn>
    </template>
    <div class="qq-conversation-detail">
      <MessageEndpointHistory v-if="selected" :key="qqConversationIdentity(selected)" :role-id="roleId" :history-scope="historyScope" adapter="napcat" :title="nameFor(selected)" :conversation-key="selected.storedConversationKey??selected.conversationKey" :qq-selection="routeFor(selected)&&selected.kind!=='unknown'?{routeId:routeFor(selected)!.routeId,...(historyScope?.instanceId?{instanceId:historyScope.instanceId}:{}),kind:selected.kind,target:selected.target}:undefined" :qq-live="qqLive" :sender-names="senderNames" :sender-avatars="senderAvatars" :own-qq-id="ownQqId" :member-count="selected.kind==='group'&&!membersLoading&&!memberError?members.length:undefined" :version="version" :message-version="messageVersion" :active="active&&(!narrow||detailOpen)" @latest="latestMessage" bubble>
      </MessageEndpointHistory>
      <v-alert v-else type="info" variant="tonal">{{ t('选择群聊或私聊查看消息记录。') }}</v-alert>
    </div>
    <template #details><QqGroupMembers v-if="selected?.kind==='group'" :key="selectedKey" :members="members" :loading="membersLoading" :error="memberError" @refresh="loadMembers" /></template>
  </HistoryConversationLayout>
</template>

<style scoped>
.qq-conversation-list .qq-conversation-row.v-list-item {
  min-height:56px;
  padding:8px 10px;
}
.qq-conversation-row :deep(.v-list-item__prepend) {
  margin-inline-end:10px;
}
.qq-conversation-title{display:flex;align-items:baseline;gap:8px;min-width:0;font-size:14px;line-height:20px;}
.qq-conversation-title>span{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.qq-conversation-title>time{flex:none;font-size:10px;opacity:.6;max-width:64px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.qq-source-badge{flex:none;font-size:10px;opacity:.6;max-width:48px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.qq-historical-conversations{margin-top:8px;border-top:1px solid rgba(var(--v-theme-on-surface),.08);}
.qq-history-summary{cursor:pointer;padding:10px 14px;font-size:12px;opacity:.65;}
.qq-conversation-detail{min-width:0;}
</style>
