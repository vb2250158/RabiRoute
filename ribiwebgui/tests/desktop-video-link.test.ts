import assert from "node:assert/strict";
import test from "node:test";
import { receivedVideoSample, selectedVideoLink } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopVideoLink";

const local = { id:"local", type:"local-candidate", candidateType:"host" };
const remote = { id:"remote", type:"remote-candidate", candidateType:"host", address:"192.168.1.4" };
const pair = { id:"selected", type:"candidate-pair", state:"succeeded", localCandidateId:"local", remoteCandidateId:"remote", currentRoundTripTime:0 };
const transport = { id:"ice", type:"transport", selectedCandidatePairId:"selected" };
function stats(...rows: {id:string}[]) {
  return new Map(rows.map(row => [row.id,{...row}])) as unknown as RTCStatsReport;
}

test("only the selected pair of the video transport describes the active route", () => {
  const audio = {...transport,id:"audio",selectedCandidatePairId:"unused"};
  const unused = {...pair,id:"unused",remoteCandidateId:"relayed",currentRoundTripTime:1};
  const video = {id:"video",type:"inbound-rtp",kind:"video",transportId:"ice"};
  const report = stats(audio,{...remote,id:"relayed",candidateType:"relay"} as typeof remote,unused,transport,pair,video,local,remote);
  assert.deepEqual(selectedVideoLink(report,"192.168.1.4:8888"), {route:"P2P 直连 · 私有网络",rttMs:0});
  report.get("ice").selectedCandidatePairId="unused";
  assert.deepEqual(selectedVideoLink(report,"192.168.1.4"), {route:"服务器中转",rttMs:1000});
  assert.deepEqual(selectedVideoLink(stats(pair,local,remote)), {route:"未知"});
  assert.deepEqual(selectedVideoLink(stats(transport, audio, pair,local,remote)), {route:"未知"});
});

test("media counters describe the sample interval and do not invent metrics after a restart", () => {
  const prior = {id:"video",type:"inbound-rtp",kind:"video",timestamp:1000,bytesReceived:10_000,
    packetsReceived:90,packetsLost:1,framesDecoded:5,totalDecodeTime:0.125};
  const current = {...prior,timestamp:2000,bytesReceived:30_000,packetsReceived:188,packetsLost:3,framesDecoded:15,totalDecodeTime:0.25};
  const { counters, metrics } = receivedVideoSample(stats(prior));
  assert.deepEqual(metrics, {});
  assert.deepEqual(receivedVideoSample(stats(current), counters).metrics, {bitrateKbps:160,decodeMs:12.5,lossPercent:2});
  assert.deepEqual(receivedVideoSample(stats({...current,id:"next-stream"}),counters).metrics,{});
  assert.deepEqual(receivedVideoSample(stats({...prior,timestamp:2000}),counters).metrics,{bitrateKbps:0});
  const udp = {...local,protocol:"udp"};
  assert.equal(selectedVideoLink(stats(transport,pair,udp,remote)).protocol,"UDP");
});

test("candidate type, target address and RTT must each have affirmative evidence", () => {
  const read = (candidate: Record<string,unknown>, target?: string, override: Record<string,unknown>={}) =>
    selectedVideoLink(stats(transport,{...pair,...override},local,{...remote,...candidate}),target);
  for (const address of ["10.1.1.1", "abc.local", "198.51.100.5"]) {
    assert.deepEqual(read({address},"192.168.1.4"), {route:"P2P 直连",rttMs:0});
  }
  assert.equal(read({address:"::ffff:192.168.1.4"},"192.168.1.4").route,"P2P 直连 · 私有网络");
  assert.equal(read({address:"fd00::1"},"[fd00::1]:1234").route,"P2P 直连 · 私有网络");
  assert.equal(read({},"192.168.1.40").route,"P2P 直连");
  assert.equal(read({networkType:"vpn"},"192.168.1.4").route,"P2P 直连 · VPN");
  assert.equal(read({candidateType:"srflx"},"192.168.1.4").route,"P2P 直连");
  assert.equal(read({candidateType:undefined},"192.168.1.4").route,"未知");
  for (const rtt of [null,undefined,NaN,-1]) assert.equal(read({},undefined,{currentRoundTripTime:rtt}).rttMs,undefined);
  assert.deepEqual(read({},undefined,{state:"failed"}),{route:"未知"});
});
