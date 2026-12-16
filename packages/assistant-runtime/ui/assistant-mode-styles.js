export const assistantModeStyles = `
.va-panel[data-modes],.rabi-host-setting{
  --mode-layer:var(--rr-surface,var(--va-surface));
  --mode-subtle:var(--rr-subtle,var(--dsw-alias-background-secondary,var(--va-control)));
  --mode-stroke:var(--rr-border,var(--va-line));
  --mode-accent:var(--rr-accent-text,var(--va-accent));
  --mode-wash:var(--rr-accent-surface,var(--va-accent-surface));
  --mode-muted:var(--rr-muted,var(--va-muted));
  --mode-text:var(--rr-text,var(--dsw-alias-text-primary));
  --mode-card-radius:var(--rr-radius-l,12px);
  --mode-radius:var(--rr-control-radius,8px);
}
.va-panel[data-modes]{
  --va-line:var(--rr-border,var(--dsw-alias-border));--va-accent:var(--rr-accent-text,var(--dsw-alias-accent));
  --va-muted:var(--rr-muted,var(--dsw-alias-text-secondary));--va-surface:var(--rr-surface,var(--dsw-alias-background-primary));
  --va-control:var(--rr-input,var(--dsw-alias-background-control));--va-accent-surface:var(--rr-accent-surface,var(--dsw-alias-accent-surface));
  --va-accent-border:var(--rr-accent-border,var(--dsw-alias-accent-border));
  --va-hover:var(--rr-subtle,var(--dsw-alias-background-hover));
  box-sizing:border-box;overflow:auto;container-type:inline-size;color:var(--mode-text)!important;
}
.va-panel[data-modes] button,.va-mode-picker summary,.va-mode-dialog input{
  font:inherit;cursor:pointer;color:inherit;background:var(--mode-layer);border:1px solid var(--mode-stroke);
  border-radius:var(--mode-radius);display:inline-flex;gap:8px;align-items:center;justify-content:center;
  min-height:40px;line-height:1.4;padding:8px 12px;transition:background-color var(--va-duration-fast) var(--va-ease-out);
}
.va-panel[data-modes] button:disabled,.va-mode-picker summary[aria-disabled=true]{opacity:.54;cursor:not-allowed}
.va-panel[data-modes] button:not(:disabled):hover,.va-mode-picker summary:not([aria-disabled=true]):hover{background:var(--mode-subtle)}
.va-panel[data-modes] :is(button,input,summary):focus-visible{outline:2px solid var(--mode-accent);outline-offset:2px}
.va-panel[data-modes] .va-primary{
  box-shadow:none;border-color:transparent!important;background:var(--rr-accent-strong,var(--dsw-alias-accent))!important;
  color:var(--rr-on-accent-strong,var(--dsw-alias-accent-ink))!important;font-weight:600;
}
.va-panel[data-modes] .va-primary:not(:disabled):hover{filter:brightness(.94)}
.va-panel[data-modes] .va-live-header>div{gap:8px;min-width:0;align-items:center;flex-direction:row}
.va-panel[data-modes] .va-live-header>div:last-child{flex-wrap:nowrap!important;flex-shrink:0}
.va-panel[data-modes] .va-live-header button{min-height:36px;padding:8px;border-color:transparent;background:transparent}
.va-panel[data-modes] .va-live-header .va-voice-switch{padding-inline:4px}
.va-panel[data-modes] .va-live-header strong{max-width:20ch;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.va-panel[data-modes] .va-conversation{scrollbar-gutter:stable both-edges;padding-inline:0;min-height:108px}
.va-panel[data-modes] .va-actions{justify-content:center;gap:8px}
.va-panel[data-modes] .va-actions button{min-height:42px}
.va-panel[data-modes] .va-actions .va-primary{padding-inline:20px}
.va-panel[data-modes] .va-compose{padding:4px 0}
.va-panel[data-modes] .va-compose input{border-color:var(--mode-stroke);background:var(--mode-layer)}
.va-panel[data-modes] .va-compose button{padding-inline:20px}
.va-panel[data-modes]>p{margin:0;font-size:13px;color:var(--mode-muted)}
.va-panel[data-modes] p[role=alert]{color:var(--rr-error-text,var(--va-error-text))}
.va-modes{display:grid;gap:8px;flex:none}
.va-mode-bar,.va-mode-summary{display:flex;align-items:center;gap:8px;min-width:0}
.va-mode-bar svg,.va-mode-summary svg,.va-mode-dialog svg,.va-mode-picker svg{flex-shrink:0;display:block}
.va-mode-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));padding:4px;gap:4px;background:var(--mode-subtle);border-radius:var(--mode-card-radius);flex:1}
.va-panel[data-modes] .va-mode-tabs button{font-weight:550;color:var(--mode-muted);background:transparent;border-color:transparent;min-height:38px;padding:6px 8px}
.va-panel[data-modes] .va-mode-tabs button:not(:disabled):hover{color:var(--mode-accent);background:var(--mode-wash)}
.va-panel[data-modes] .va-mode-tabs button[aria-pressed=true]{
  color:var(--mode-accent);background:var(--mode-layer);box-shadow:0 1px 4px #12222e0d;border-color:var(--mode-stroke);font-weight:650
}
.va-panel[data-modes] .va-mode-adjust{min-height:44px}
.va-mode-summary{font-size:13px;color:var(--mode-muted);border-bottom:1px solid var(--mode-stroke);padding-bottom:6px}
.va-panel[data-modes] .va-mode-summary :is(button,summary){background:transparent;padding:6px 8px;border-color:transparent;min-height:34px;gap:6px;white-space:nowrap}
.va-mode-summary>.va-mode-picker:first-child summary{color:var(--mode-text);font-weight:600}
.va-panel[data-modes] .va-mode-summary>button:last-child{margin-left:auto;color:var(--mode-accent)}
.va-mode-summary>span{padding-inline-start:12px;border-inline-start:1px solid var(--mode-stroke);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.va-mode-notice,.va-mode-failure{font-size:13px;color:var(--mode-muted);margin:0}
.va-mode-picker{position:relative;min-width:0;display:block}
.va-mode-picker summary{display:flex;list-style:none;font-size:inherit;justify-content:space-between}
.va-mode-picker summary::-webkit-details-marker{display:none}
.va-mode-picker summary span{flex:1;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.va-mode-picker[open] summary svg:last-child{transform:rotate(180deg)}
.va-mode-options{position:absolute;top:calc(100% + 4px);left:0;z-index:6;min-width:min(248px,calc(100vw - 64px));width:100%;
  background:var(--mode-layer);color:var(--mode-text);border:1px solid var(--mode-stroke);border-radius:var(--mode-card-radius);
  padding:8px;box-shadow:0 12px 32px #112a401f;font-size:14px}
.va-mode-options>div{display:flex;align-items:center;gap:8px;padding:0 10px;color:var(--mode-muted);background:var(--mode-subtle);border-radius:var(--mode-radius)}
.va-panel .va-mode-options>div input{background:transparent;padding:0;width:100%;min-height:36px;border:0;color:var(--mode-text);font:inherit;outline:none;cursor:text}
.va-mode-options>div:focus-within{box-shadow:inset 0 0 0 1px var(--mode-accent)}
.va-mode-options section{display:grid;max-height:min(30dvh,240px);overflow:auto;gap:2px;padding:6px 0 0}
.va-panel .va-mode-options section button,.va-panel[data-modes] .va-mode-options section button{
  background:transparent;border:0;text-align:left;padding:8px;justify-content:space-between;white-space:normal;
  font-weight:400;width:100%;min-height:38px;overflow-wrap:anywhere
}
.va-panel .va-mode-options section button[aria-pressed=true],.va-panel[data-modes] .va-mode-options section button[aria-pressed=true]{background:var(--mode-wash);color:var(--mode-accent)}
.va-mode-options p{margin:12px;text-align:center;color:var(--mode-muted)}
.va-mode-welcome{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100%;text-align:center;gap:8px;padding:12px}
.va-mode-welcome>div{
  width:76px;height:76px;display:grid;place-items:center;border-radius:50%;background:var(--mode-wash);color:var(--mode-accent);
  margin:16px 0 24px;box-shadow:0 0 0 8px var(--mode-layer),0 0 0 9px var(--va-accent-border),0 0 0 17px color-mix(in srgb,var(--mode-wash),transparent 50%)
}
.va-mode-welcome strong{font-size:21px;font-weight:650;line-height:1.4;overflow-wrap:anywhere}
.va-mode-welcome p{font-size:14px;color:var(--mode-muted);margin:0;overflow-wrap:anywhere}
.va-mode-dialog{color:var(--mode-text);background:var(--mode-layer);border:1px solid var(--mode-stroke);box-shadow:0 20px 64px #0b1f3533;
  margin:auto;border-radius:var(--mode-card-radius);width:min(calc(100vw - 32px),540px);padding:0;font-size:14px;line-height:1.5;max-width:none;max-height:none}
.va-mode-dialog::backdrop{background:#0a192f61}
.va-mode-dialog form{display:flex;flex-direction:column;max-height:calc(100dvh - 40px)}
.va-mode-dialog header,.va-mode-dialog footer{display:flex;align-items:center;gap:10px;padding:14px 20px}
.va-mode-dialog header{border-bottom:1px solid var(--mode-stroke);color:var(--mode-accent)}
.va-mode-dialog h2{font-size:18px;line-height:1.4;margin:0;color:var(--mode-text);font-weight:650;flex:1}
.va-panel[data-modes] .va-mode-dialog header button{min-height:32px;padding:6px;color:var(--mode-muted);border:0}
.va-mode-dialog footer{border-top:1px solid var(--mode-stroke);justify-content:flex-end}
.va-mode-fields{overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:16px;padding:20px}
.va-mode-fields>*{flex-shrink:0}
.va-mode-intro{overflow-wrap:anywhere}
.va-mode-intro strong{font-size:15px}
.va-mode-intro p,.va-mode-url{color:var(--mode-muted);font-size:13px;margin:4px 0 0;overflow-wrap:anywhere}
.va-mode-url{margin-top:-12px}
.va-mode-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.va-mode-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.va-mode-field>span,.va-mode-toggle>span{font-weight:550}
.va-mode-dialog .va-mode-field>input{display:block;width:100%;min-width:0;cursor:text}
.va-mode-toggle,.va-mode-forget{display:flex;gap:8px;align-items:center;cursor:pointer}
.va-mode-toggle{justify-content:space-between}
.va-mode-forget{font-size:13px;color:var(--mode-muted);margin-top:-8px}
.va-mode-dialog small,.va-mode-options small{display:block;font-size:12px;font-weight:400;color:var(--mode-muted);margin-top:3px}
.va-mode-dialog input[type=checkbox]{min-height:0;min-width:0;width:16px;height:16px;accent-color:var(--mode-accent);margin:0}
.va-mode-dialog input[role=switch]{appearance:none;flex:none;width:36px;height:22px;background:var(--mode-muted);padding:3px;border:0;border-radius:12px;justify-content:start}
.va-mode-dialog input[role=switch]:checked{background:var(--mode-accent)}
.va-mode-dialog input[role=switch]::before{content:'';display:block;width:16px;height:16px;border-radius:50%;background:var(--mode-layer)}
.va-mode-dialog input[role=switch]:checked::before{transform:translateX(14px)}
.va-mode-links{display:grid;gap:4px}
.va-panel[data-modes] .va-mode-links button{justify-content:flex-start;padding:12px;min-width:0}
.va-mode-links button span{flex-shrink:0}
.va-mode-links button small{margin:0 0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@container (max-width:600px){
  .va-panel[data-modes] .va-mode-adjust{width:44px;padding:8px}
  .va-mode-adjust span,.va-panel[data-modes] .va-live-header .va-voice-state{display:none}
  .va-panel[data-modes] .va-mode-tabs button{padding-inline:4px;gap:4px;font-size:13px}
  .va-mode-summary{gap:4px;flex-wrap:wrap;position:relative}
  .va-mode-summary>.va-mode-picker{max-width:calc(50% - 4px);position:static}
  .va-mode-summary>.va-mode-picker:nth-child(2){flex:1}
  .va-panel[data-modes] .va-mode-summary>.va-mode-picker:first-child{max-width:40%}
  .va-mode-summary .va-mode-options{width:min(100%,300px)}
  .va-panel[data-modes] .va-mode-summary :is(button,summary){padding-inline:4px;gap:4px}
  .va-panel[data-modes] .va-live-header>div{gap:4px!important}
  .va-panel[data-modes] .va-live-header strong{font-size:15px}
  .va-panel[data-modes] .va-live-header .va-status{font-size:12px}
  .va-panel[data-modes] .va-actions{gap:4px}
  .va-panel[data-modes] .va-actions button{font-size:13px;padding-inline:10px}
}
@container (max-width:420px){
  .va-mode-tabs svg,.va-mode-summary>.va-mode-picker:nth-child(2) summary svg:first-child{display:none}
  .va-panel[data-modes] .va-live-header{gap:4px;font-size:13px}
  .va-panel[data-modes] .va-live-header button{padding-inline:6px}
  .va-panel[data-modes] .va-mode-summary button{font-size:12px}
  .va-mode-welcome>div{width:58px;height:58px;margin-block:12px 20px}
  .va-mode-welcome strong{font-size:17px}
  .va-panel[data-modes] .va-mode-tabs button{padding-inline:2px;font-size:12px;white-space:nowrap}
}
@media(max-width:480px){
  .va-mode-pair{grid-template-columns:minmax(0,1fr);gap:14px}
  .va-mode-fields{padding:16px;gap:14px}
  .va-mode-dialog header,.va-mode-dialog footer{padding:12px 16px}
}
@media(max-height:680px){
  .va-mode-welcome>div{display:none}
  .va-panel[data-modes] .va-live-header .va-voice-state,.va-panel[data-modes] .va-duplex-status{display:none}
}
`
