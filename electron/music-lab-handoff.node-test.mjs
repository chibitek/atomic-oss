import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {createMusicLabHandoff,musicLabRequest} from './music-lab-handoff.mjs';
// Disposable HTTP receiver: no live Atomic workspace, account, or credentials.
function receiveAtomicConnection(open){return new Promise((resolve,reject)=>{
 const server=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const data=JSON.parse(body);res.end('{}');server.close();if(data.error)reject(Error(data.error));else resolve({token:data.token,port:data.atomicPort});});});
 server.listen(0,'127.0.0.1',()=>open(`chibi://music-lab/connect?port=${server.address().port}&nonce=${'a'.repeat(64)}`));
});}
const nonce='a'.repeat(64);
test('accepts only bounded Music Lab loopback handoff parameters',()=>{
 assert.deepEqual(musicLabRequest(`chibi://music-lab/connect?port=12345&nonce=${nonce}`),{port:12345,nonce});
 for(const link of [`https://evil/connect?port=12345&nonce=${nonce}`,`chibi://music-lab/connect?port=80&nonce=${nonce}`,`chibi://music-lab/connect?port=12345&nonce=${nonce}&next=https://evil`, `chibi://music-lab/connect?port=12345&nonce=${nonce}&nonce=${nonce}`])assert.equal(musicLabRequest(link),null);
});
test('native receiver completes one owner-approved grant over real loopback HTTP',async()=>{
 let confirms=0,issued=0;
 const receive=createMusicLabHandoff({current:()=>true,ready:async()=>{},session:async()=>true,confirm:async()=>{confirms++;return true;},api:async(path,body)=>{assert.equal(path,'/api/assistants');assert.deepEqual(body,{label:'Music Lab',allowCreate:false});issued++;return {assistant:{id:'asst_test'},tokenFile:'fixture-only',atomicPort:12345};},readToken:async()=>`omb_asst_${'a'.repeat(43)}`,fetch});
 const result=await receiveAtomicConnection(async url=>{assert.equal(receive(url),true);});
 assert.equal(result.port,12345);assert.equal(result.token,`omb_asst_${'a'.repeat(43)}`);assert.equal(confirms,1);assert.equal(issued,1);
});
test('signed-out and denied requests never issue grants',async()=>{
 for(const signedIn of [false,true]){
  let granted=false;
  const receive=createMusicLabHandoff({current:()=>true,ready:async()=>{},session:async()=>signedIn,confirm:async()=>false,api:async()=>{granted=true;throw Error('Must not issue');},readToken:async()=>'',fetch});
  await assert.rejects(receiveAtomicConnection(async url=>receive(url)),signedIn?/not approved/:/Sign in/);
  assert.equal(granted,false);
 }
});
test('unacknowledged handoff revokes its new grant',async()=>{
 let revoked=false;let finish;const done=new Promise(resolve=>finish=resolve);
 const receive=createMusicLabHandoff({current:()=>true,ready:async()=>{},session:async()=>true,confirm:async()=>true,api:async path=>{if(path.endsWith('/revoke')){revoked=true;finish();return {};}return {assistant:{id:'asst_test'},tokenFile:'fixture-only',atomicPort:12345};},readToken:async()=>`omb_asst_${'a'.repeat(43)}`,fetch:async()=>{throw Error('Receiver gone');}});
 receive(`chibi://music-lab/connect?port=12345&nonce=${nonce}`);await done;assert.equal(revoked,true);
});

test('an account change during confirmation cannot mint a grant',async()=>{
 let calls=0,issued=false;
 const receive=createMusicLabHandoff({current:()=>true,ready:async()=>{},session:async()=>++calls===1?'first-user':'second-user',confirm:async()=>true,api:async()=>{issued=true;},readToken:async()=>'',fetch});
 await assert.rejects(receiveAtomicConnection(async url=>receive(url)),/sign-in changed/);assert.equal(issued,false);
});

test('workspace change during consent prevents issuance',async()=>{
 let local=true,issued=false;
 const receive=createMusicLabHandoff({ready:async()=>({port:12345}),current:()=>local,session:async()=>'owner',confirm:async()=>{local=false;return true;},api:async()=>{issued=true;},readToken:async()=>'',fetch});
 await assert.rejects(receiveAtomicConnection(url=>receive(url)),/sign-in changed/);assert.equal(issued,false);
});

test('identity or workspace changes during token reading revoke on the pinned context',async()=>{
 for(const change of ['identity','workspace']){
  let owner='owner',local=true,revoked=false;const context={port:12345};
  const receive=createMusicLabHandoff({ready:async()=>context,current:()=>local,session:async()=>owner,confirm:async()=>true,api:async(route,_body,pinned)=>{assert.equal(pinned,context);if(route.endsWith('/revoke')){revoked=true;return {};}return {assistant:{id:'asst_test'},tokenFile:'fixture-only',atomicPort:12345};},readToken:async()=>{if(change==='identity')owner=null;else local=false;return `omb_asst_${'a'.repeat(43)}`;},fetch});
  await assert.rejects(receiveAtomicConnection(url=>receive(url)),/could not connect/);assert.equal(revoked,true);
 }
});

test('desktop revocation keeps the issuing server and owner headers after workspace switch',async()=>{
 const {musicLabDesktopHandoff}=await import('./music-lab-handoff.mjs');
 let active={ready:true,port:12345},revoked=false,detail='';
 const receive=musicLabDesktopHandoff({app:{whenReady:async()=>{}},dialog:{showMessageBox:async options=>{detail=options.detail;return {response:1};}},session:async()=>'owner',state:()=>active,headers:()=>({'X-Owner':'fixture-only'}),readFile:async()=>{active={ready:false,port:54321};return `omb_asst_${'a'.repeat(43)}`;},fetch:async(url,options)=>{
  if(url.endsWith('/atomic-handoff'))return fetch(url,options);
  assert(url.startsWith('http://127.0.0.1:12345/'));assert.equal(options.headers['X-Owner'],'fixture-only');
  if(url.endsWith('/revoke'))revoked=true;
  return {ok:true,json:async()=>({assistant:{id:'asst_test'},tokenFile:'fixture-only'})};
 }});
 await assert.rejects(receiveAtomicConnection(url=>receive(url)),/could not connect/);
 assert(revoked);assert(detail.includes('not limited to Chibi'));assert(detail.includes('search and read conversations'));assert(detail.includes('configured AI models'));
});
