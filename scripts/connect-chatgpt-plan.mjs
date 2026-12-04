import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { transformWindowsSecret } from '../packages/desktop-voice-service/src/windows-secrets.mjs';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const directScope = 'chatgpt.tokens.use.direct';

export async function connectChatGPTPlan(directory, onReady) {
  await mkdir(directory, {recursive:true, mode:0o700});
  const hostFile = path.join(directory,'host-id');
  try { await writeFile(hostFile,'urn:uuid:'+randomUUID(),{flag:'wx',mode:0o600}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const host = (await readFile(hostFile,'utf8')).trim();
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  let callback, rejectCallback, received = false;
  const codeReceived = new Promise((resolve,reject) => {callback=resolve; rejectCallback=reject;});
  const server = createServer((req,res) => {
    const expected = '127.0.0.1:'+server.address().port;
    const url = new URL(req.url,'http://'+expected);
    res.setHeader('Cache-Control','no-store');
    if (req.method !== 'GET' || req.headers.host !== expected || url.pathname !== '/auth/callback' ||
        received || url.searchParams.get('state') !== state) {res.writeHead(400).end();return;}
    received = true;
    if (url.searchParams.has('error')) {
      res.end('Authorization declined. You may close this window.');
      rejectCallback(Error('Authorization declined.'));
      return;
    }
    res.end('Authorization received. Return to RabiRoute.');
    callback(url.searchParams);
  });
  await new Promise((resolve,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const timer=setTimeout(()=>rejectCallback(Error('Authorization window expired.')),10*60_000);
  try {
    const redirect='http://127.0.0.1:'+server.address().port+'/auth/callback';
    const auth = new URL('/api/accounts/authorize',issuer);
    auth.search = new URLSearchParams({client_id:'dynamic_agent_client',agent_name_hint:'RabiRoute',
      ext_agent_host_id:host,response_type:'code',redirect_uri:redirect,scope:'openid profile email offline_access resource.invoke '+directScope,
      resource,state,nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}).toString();
    onReady(auth.href);
    const params=await codeReceived;
    const client=params.get('client_id'),code=params.get('code');
    if (!client || !code) throw Error('Incomplete application grant.');
    const response=await fetch(issuer+'/api/accounts/oauth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
      body:new URLSearchParams({grant_type:'authorization_code',code,client_id:client,redirect_uri:redirect,code_verifier:verifier,resource})});
    if (!response.ok) throw Error('Token exchange returned HTTP '+response.status);
    const grant=await response.json();
    const {payload}=await jwtVerify(grant.id_token,createRemoteJWKSet(new URL('/.well-known/jwks.json',issuer)),{issuer,audience:client,requiredClaims:['exp','sub','nonce']});
    if (payload.nonce !== nonce || !grant.scope?.split(' ').includes(directScope) ||
        !grant.access_token || !grant.refresh_token || !(grant.expires_in>0)) throw Error('ChatGPT plan permission was not granted.');
    const record={clientId:client,subject:payload.sub,host,scope:grant.scope,expiresAt:Date.now()+grant.expires_in*1000,
      accessToken:grant.access_token,refreshToken:grant.refresh_token,idToken:grant.id_token};
    const account=createHash('sha256').update(JSON.stringify([client,payload.sub])).digest('hex');
    const file=path.join(directory,account+'.dpapi'),temp=file+'.'+randomUUID()+'.tmp';
    await writeFile(temp,transformWindowsSecret(JSON.stringify(record)),{mode:0o600,flag:'wx'});
    await rename(temp,file);
    return account;
  } finally {clearTimeout(timer);server.closeAllConnections();server.close();}
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.platform!=='win32' || !process.env.LOCALAPPDATA) throw Error('Windows user credential storage required.');
  const directory=path.join(process.env.LOCALAPPDATA,'RabiRoute','model-accounts','chatgpt');
  await connectChatGPTPlan(directory,url=>console.log(url));
  console.log('RabiRoute ChatGPT plan authorization saved.');
}
