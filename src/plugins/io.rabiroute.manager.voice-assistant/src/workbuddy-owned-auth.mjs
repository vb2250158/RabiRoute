import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { refreshWorkBuddyAuthorization } from './workbuddy-oauth.mjs';

const valid=account=>Boolean(account?.accessToken && (!account.expiresAt || account.expiresAt>Date.now()));
const hash=account=>createHash('sha256').update(JSON.stringify(account)).digest('hex');

/** Keeps the existing locally authorized account available to the model service. */
export function createOwnedWorkBuddyAuthorization({source,snapshotFile,protect,unprotect,assertWritable,lifecycleSignal,refresh=refreshWorkBuddyAuthorization}) {
  let flight, current, committed, retryAt=0;
  async function readOwned() {
    if(current || !snapshotFile)return current;
    try {
      const envelope=JSON.parse(await readFile(snapshotFile,'utf8'));
      if(envelope.version!==1||typeof envelope.encrypted!=='string')return;
      current=JSON.parse(unprotect(envelope.encrypted));
      committed=hash(current);
    } catch { /* A live authorized import can recover a missing or unreadable snapshot. */ }
    return current;
  }
  async function persist(account) {
    if(!snapshotFile||!assertWritable())return;
    const digest=hash(account);
    if(digest===committed)return;
    const pending=snapshotFile+'.'+randomUUID()+'.tmp';
    try {
      await mkdir(dirname(snapshotFile),{recursive:true});
      await writeFile(pending,JSON.stringify({version:1,encrypted:protect(JSON.stringify(account))}),{mode:0o600,flag:'wx'});
      if(!assertWritable())return;
      await rename(pending,snapshotFile);
      committed=digest;
    } finally {await rm(pending,{force:true});}
  }
  async function load(rejected) {
    const saved=await readOwned();
    const desktop=await source().catch(()=>undefined);
    if(desktop && (!saved||desktop.id!==saved.id||desktop.updatedAt>saved.updatedAt||
      (desktop.updatedAt===saved.updatedAt && desktop.expiresAt>saved.expiresAt))){
      await persist(desktop);
      current=desktop;
    }
    const denied = rejected && rejected.id === current?.id && rejected.accessToken === current?.accessToken &&
      rejected.domain === current?.domain && rejected.enterpriseId === current?.enterpriseId;
    if((denied || (current?.expiresAt && current.expiresAt<=Date.now()+60000)) && current.refreshToken &&
      (!current.refreshExpiresAt||current.refreshExpiresAt>Date.now()) && snapshotFile && assertWritable() && retryAt<=Date.now()){
      const signal=AbortSignal.any([AbortSignal.timeout(15000),lifecycleSignal].filter(Boolean));
      if(!signal.aborted){
        let renewed;
        try{renewed=await refresh(current,signal);}catch{retryAt=Date.now()+60000;}
        if(renewed){await persist(renewed);current=renewed;retryAt=denied?Date.now()+60000:0;}
      }
    }
    return valid(current)?current:undefined;
  }
  return async rejected => {
    // A read may already be resolving the desktop login when a 401 arrives.
    if (rejected && flight) await flight;
    flight??=load(rejected).finally(()=>{flight=undefined;});
    const account=await flight;
    if(!account)return;
    if(rejected && (account.id!==rejected.id || account.enterpriseId!==rejected.enterpriseId ||
      account.domain!==rejected.domain || account.accessToken===rejected.accessToken))return;
    const {id, accessToken, domain, enterpriseId} = account;
    return {id, accessToken, domain, enterpriseId};
  };
}
