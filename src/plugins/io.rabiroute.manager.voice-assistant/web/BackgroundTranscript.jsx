import React, {useEffect, useState} from 'react';
import {speechControlClient} from '../../io.rabiroute.manager.speech/web/speech/speechControlClient';
import './background-transcript.css';

const h=React.createElement;
const labels={
  starting:'正在准备转写',
  active:'转写中',
  paused:'转写已暂停',
  error:'转写暂不可用',
};
const clock=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit'});

export function BackgroundTranscript({resident,disconnected,liveListening}) {
  const [snapshot,setSnapshot]=useState(null);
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
  const rows=snapshot?.rows??[];
  return h('details',{className:'va-background-transcript','data-phase':phase},
    h('summary',null,
      h('svg',{viewBox:'0 0 24 24',className:'va-writing-icon','aria-hidden':true},
        h('path',{d:'M4 5h9a2 2 0 0 1 2 2v13H6a2 2 0 0 1-2-2zm3 1v13m2-9h3m-3 4h3'}),
        h('path',{className:'va-writing-pen',d:'m16 13 4-5 2 2-4 5-3 1z'})),
      h('span',{role:'status'},labels[phase]),
      h('svg',{viewBox:'0 0 16 16',className:'va-transcript-arrow','aria-hidden':true},h('path',{d:'m4 10 4-4 4 4'}))),
    h('section',{'aria-label':'最近后台转写',className:'va-transcript-sheet'},
      h('h2',null,'最近转写'),
      rows.length?h('ol',null,rows.map((item,index)=>h('li',{key:item.time+'-'+index},
        h('time',{dateTime:new Date(item.time*1000).toISOString()},clock.format(item.time*1000)),
        h('span',null,item.text)))):h('p',null,'暂无完成的转写'),
      phase==='error'&&h('p',null,'请检查后台转写模型和连接。'),
      phase==='paused'&&liveListening&&h('p',null,'实时语音正在使用麦克风。')));
}
