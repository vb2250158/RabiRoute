import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedNodeAgents, nodeLauncherPresent } from '../lib/instance-agents.mjs';
const owner = { type: 'codex', identity: { activationId: 'active' } };
const rows = [{agentId:'a',provider:'codex'}, {agentId:'b',provider:'codex-desktop'}, {agentId:'other',provider:'amp'}];
const signal = new AbortController().signal;
test('same provider checked once; no inferred agent IDs',async()=>{
 let calls=0;
 assert.deepEqual(await verifiedNodeAgents(rows,()=>[owner],signal,async()=>{calls++;return true;}),rows.slice(0,2));
 assert.equal(calls,1);
 assert.deepEqual(await verifiedNodeAgents(rows,()=>[],signal,async()=>true),[]);
 assert.deepEqual(await verifiedNodeAgents(rows,()=>[owner],signal,async()=>false),[]);
 assert.equal(await nodeLauncherPresent('codex',signal,{PATH:'relative'}),false);
});
test('retired owner, duplicates and aborted checks never count', async()=>{
 let active=owner;
 assert.deepEqual(await verifiedNodeAgents(rows,()=>[active],signal,async()=>{active={...owner};return true;}),[]);
 assert.deepEqual(await verifiedNodeAgents([rows[0],rows[0]],()=>[owner],signal,async()=>true),[]);
 await assert.rejects(verifiedNodeAgents(rows,()=>[owner],AbortSignal.abort(),async()=>true));
});
