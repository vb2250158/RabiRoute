import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {transcriptTimeline} from '../../../../packages/assistant-runtime/src/chat-time.js';
import {speechControlClient} from '../../io.rabiroute.manager.speech/web/speech/speechControlClient';
import './background-transcript.css';

const h=React.createElement;
const labels={
  starting:'正在准备转写',
  active:'转写中',
  paused:'转写已暂停',
  error:'转写暂不可用',
};
export function BackgroundTranscript({resident,disconnected,liveListening}) {
  const [snapshot,setSnapshot]=useState(null);
  const sheet=useRef(null);
  const followsLatest=useRef(true);
  const rows=snapshot?.rows;
  useLayoutEffect(()=>{
    const panel=sheet.current;
    if(followsLatest.current&&panel)panel.scrollTop=panel.scrollHeight;
  },[rows]);
  const shouldRead=resident.phase==='recording'&&!disconnected;
  useEffect(()=>{
    if(!shouldRead)return;
    let timer, request;
    const poll=async()=>{
      if(document.hidden)return;
      request=new AbortController();
      const current=request;
      try {
        const status=await speechControlClient.microphoneStatus(AbortSignal.any([current.signal,AbortSignal.timeout(5000)]));
        if(current.signal.aborted)return;
        const outcome=status.events.find(item=>['microphone_started','transcription_succeeded','transcription_empty','transcription_failed'].includes(item.kind));
        const rows=status.history.filter(item=>item.assistantBackground&&item.text.trim()).slice(0,12);
        const phase=!status.running||status.streamActive===false?'paused':
          status.state==='error'||outcome?.kind==='transcription_failed'?'error':'active';
        setSnapshot({phase,rows});
      } catch {
        if(!current.signal.aborted)setSnapshot(previous=>({phase:'error',rows:previous?.rows??[]}));
      } finally {
        if(!current.signal.aborted&&!document.hidden)timer=setTimeout(poll,2000);
      }
    };
    const visibility=()=>{
      clearTimeout(timer);
      request?.abort();
      if(!document.hidden)void poll();
    };
    document.addEventListener('visibilitychange',visibility);
    void poll();
    return ()=>{
      document.removeEventListener('visibilitychange',visibility);
      clearTimeout(timer);
      request?.abort();
    };
  },[shouldRead]);

  const phase=disconnected||resident.phase==='error'?'error':
    resident.phase==='recording'?(snapshot?.phase==='error'?'error':liveListening?'paused':snapshot?.phase??'starting'):
    resident.phase==='starting'||resident.phase==='disabled'?'starting':'paused';
  const timeline=transcriptTimeline(rows??[],item=>item.time,undefined,document.documentElement.lang||'zh-CN');
  return h('details',{className:'va-background-transcript','data-phase':phase,onToggle:event=>{
    if(!event.currentTarget.open)return;
    followsLatest.current=true;
    const panel=sheet.current;
    if(panel)panel.scrollTop=panel.scrollHeight;
  }},
    h('summary',null,
      h('svg',{viewBox:'0 0 24 24',className:'va-writing-icon','aria-hidden':true},
        h('path',{d:'M4 5h9a2 2 0 0 1 2 2v13H6a2 2 0 0 1-2-2zm3 1v13m2-9h3m-3 4h3'}),
        h('path',{className:'va-writing-pen',d:'m16 13 4-5 2 2-4 5-3 1z'})),
      h('span',{role:'status'},labels[phase]),
      h('svg',{viewBox:'0 0 16 16',className:'va-transcript-arrow','aria-hidden':true},h('path',{d:'m4 10 4-4 4 4'}))),
    h('section',{'aria-label':'最近后台转写',className:'va-transcript-sheet',ref:sheet,onScroll:event=>{
      const panel=event.currentTarget;
      followsLatest.current=panel.scrollHeight-panel.scrollTop-panel.clientHeight<40;
    }},
      h('h2',null,'最近转写'),
      timeline.length?h('ol',null,timeline.map(({entry,divider},index)=>h('li',{key:entry.time+'-'+index},
        divider&&h('time',{dateTime:divider.dateTime},divider.label),
        h('span',null,entry.text)))):h('p',null,'暂无完成的转写'),
      phase==='error'&&h('p',null,'请检查后台转写模型和连接。'),
      phase==='paused'&&liveListening&&h('p',null,'实时语音正在使用麦克风。')));
}
