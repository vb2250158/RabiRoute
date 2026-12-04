/** Continuous PC capture; bounded transcription runs beside ongoing VAD. */
export function createDesktopAsr({ createRecording, transcribe, settings, clock }) {
  const rounds = new WeakMap()
  const retire = state => {
    if (!state || state.closed) return state?.disposal
    state.closed = true;clock.clearTimeout(state.silenceTimer);clock.clearTimeout(state.deadline);state.abort.abort()
    state.disposal = Promise.resolve().then(() => state.recording.dispose())
    void state.disposal.catch(error => state.handlers.onError?.(error))
    return state.disposal
  }
  return {
    createRound(handlers) {
      const round = {}
      rounds.set(round, {handlers,recording:createRecording(),abort:new AbortController(),closed:false,
        speaking:false,silenceTimer:undefined,deadline:undefined,taking:false,pending:0,chain:Promise.resolve()})
      return round
    },
    async start(round) {
      const state=rounds.get(round),config=settings()
      if(!state||state.closed)throw Error('DESKTOP_ASR_ROUND_INVALID')
      if(!config||!Number.isFinite(config.threshold)||config.threshold<=0||config.threshold>1||
        !Number.isSafeInteger(config.silenceMs)||config.silenceMs<1||
        !Number.isSafeInteger(config.maxDurationMs)||config.maxDurationMs<config.silenceMs)throw Error('DESKTOP_ASR_SETTINGS_INVALID')
      const fail=error=>{if(!state.closed){state.handlers.onError?.(error);void retire(state)}}
      const segment=async()=>{
        if(state.closed||state.taking||!state.speaking)return
        state.taking=true;state.speaking=false;clock.clearTimeout(state.deadline)
        clock.clearTimeout(state.silenceTimer);state.silenceTimer=undefined
        state.handlers.onSpeechEnd?.()
        try{
          const audio=await state.recording.take()
          if(state.closed)return
          if(state.pending>=3)throw Error('DESKTOP_ASR_BACKLOG')
          state.pending++
          // Keep utterance order, bounded to three. No microphone shutdown or
          // recognizer restart while the service is returning an earlier result.
          const work=state.chain.then(async()=>{
            if(state.closed)return
            const result=await transcribe(audio,state.abort.signal)
            if(!state.closed&&typeof result?.text==='string'&&result.text.trim())state.handlers.onFinal?.(result)
          }).catch(fail).finally(()=>{state.pending--})
          state.chain=work
        }catch(error){fail(error)}finally{state.taking=false}
      }
      let started=false, startupPeak=0
      const observeLevel=level=>{
        if(state.closed||state.taking)return
        if(!started){startupPeak=Math.max(startupPeak,level);return}
        if(level>=config.threshold){
          clock.clearTimeout(state.silenceTimer);state.silenceTimer=undefined
          if(!state.speaking){
            state.speaking=true;state.recording.markSpeech?.();state.handlers.onSpeechStart?.()
            if(!state.closed)state.deadline=clock.setTimeout(()=>{void segment()},config.maxDurationMs)
          }
        }else if(state.speaking&&state.silenceTimer===undefined){
          state.silenceTimer=clock.setTimeout(()=>{void segment()},config.silenceMs)
        }
      }
      try{
        await state.recording.start(fail,{onLevel:observeLevel})
        if(state.closed)return
        state.handlers.onStart?.()
        started=true;observeLevel(startupPeak)
      }catch(error){await retire(state);throw error}
    },
    stop(round){return retire(rounds.get(round))},
  }
}
