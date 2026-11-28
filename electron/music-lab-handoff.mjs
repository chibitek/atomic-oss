// Music Lab native handoff. macOS Engineering, 2026-11-27.
// Reuses Atomic's revocable connected-assistant grant, never shares Stiki tokens.
export function musicLabRequest(raw) {
  try {
    const url=new URL(raw);
    if(url.protocol!=='chibi:' || url.hostname!=='music-lab' || url.pathname!=='/connect' || url.username || url.password || url.port || url.hash)return null;
    if([...url.searchParams.keys()].sort().join(',')!=='nonce,port')return null;
    const port=Number(url.searchParams.get('port')),nonce=url.searchParams.get('nonce');
    if(!Number.isInteger(port)||port<1024||port>65535||!/^[a-f0-9]{64}$/.test(nonce??''))return null;
    return {port,nonce};
  }catch{return null;}
}
export function createMusicLabHandoff({ready,current,session,confirm,api,readToken,fetch}) {
  let busy=false;
  return function receive(raw){
    const request=musicLabRequest(raw);if(!request)return false;
    if(busy)return true;busy=true;
    void (async()=>{
      let issued,context;
      const reply=body=>fetch(`http://127.0.0.1:${request.port}/atomic-handoff`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'content-type':'application/json'},body:JSON.stringify({nonce:request.nonce,...body})});
      try {
        context=await ready();
        const signedInUser=await session();
        if(!signedInUser){await reply({error:'Sign in to Chibitek in Atomic, then reconnect Music Lab.'});return;}
        if(!await confirm()){await reply({error:'Connection was not approved.'});return;}
        if(await session()!==signedInUser||!current(context)){await reply({error:'Your Chibitek sign-in changed. Reconnect Music Lab.'});return;}
        // The owner approves this grant in Atomic. Its allowlist cannot answer cards,
        // read secrets, alter settings, create bots, or elevate the target conversation.
        issued=await api('/api/assistants',{label:'Music Lab',allowCreate:false},context);
        const token=await readToken(issued.tokenFile);
        if(!/^omb_asst_[A-Za-z0-9_-]{43}$/.test(token))throw Error('Invalid issued token');
        if(await session()!==signedInUser||!current(context))throw Error('Connection context changed');
        const result=await reply({token,atomicPort:issued.atomicPort});
        if(!result.ok)throw Error('Handoff refused');
      }catch{
        if(issued?.assistant?.id)await api(`/api/assistants/${issued.assistant.id}/revoke`,{},context).catch(()=>{});
        await reply({error:'Music Lab could not connect. Try again in Music Lab.'}).catch(()=>{});
      }finally{busy=false;}
    })();
    return true;
  };
}

export function musicLabDesktopHandoff({app,dialog,readFile,session,state,headers,fetch}) {
  return createMusicLabHandoff({
    ready:async()=>{await app.whenReady();for(let i=0;i<100&&!state().ready;i++)await new Promise(resolve=>setTimeout(resolve,200));const snapshot=state();if(!snapshot.ready)throw Error('Atomic is not ready');return {port:snapshot.port,headers:headers()};},
    current:context=>{const snapshot=state();return snapshot.ready&&snapshot.port===context.port;},
    session,
    confirm:async()=> (await dialog.showMessageBox({type:'question',title:'Connect Music Lab',message:'Allow Music Lab to access your Atomic team and conversations?',detail:'Music Lab can list your bots and routines, search and read conversations and their images, send messages and images to bots, message rooms, stop bot-thread replies, and use your configured AI models. This access is not limited to Chibi. It cannot approve requests, read secrets, change settings, or create bots or rooms. You can revoke this connection in Settings > Connected assistants.',buttons:['Cancel','Connect Music Lab'],defaultId:0,cancelId:0})).response===1,
    api:async(route,body,context)=>{const response=await fetch(`http://127.0.0.1:${context.port}${route}`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:context.headers,body:JSON.stringify(body)});if(!response.ok)throw Error('Music Lab grant failed');return {...await response.json(),atomicPort:context.port};},
    readToken:async file=>(await readFile(file,'utf8')).trim(),fetch,
  });
}
