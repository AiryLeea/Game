/* Resident shell. A release is selected by the publisher, downloaded by
   each browser and committed by the coordinator only between matches. */
'use strict';
(function () {
  const boot=window.BC_RELEASE;
  if (!boot || !/^https?:$/.test(location.protocol) || !globalThis.crypto?.subtle) return;
  const control=roomNet.control;
  const interval=60000, retry=12000;
  let candidate=null, request=null, nextCheck=0, armed=null, offered='', reloading=false, world=boot.world;
  const hidden=()=>document.hidden || BC.flags.bossActive;
  const bound=()=>!!(net.mode || net.online || net.room || roomNet.role || BC.flags.solo31);
  const idle=()=>!bound() && !hidden() && !BC.flags.worldBusy && !BC.flags.hasPlayed &&
    ['home','online'].includes(BC.flags.menuScreen) && !touchState.editing &&
    !document.querySelector('dialog[open]') && !isInputEditable(document.activeElement);
  function congested(){
    if(hidden() || !navigator.onLine || BC.flags.worldBusy || net.configPending)return true;
    if(!net.mode)return false;
    if(!net.online || control.paused || !net.authorityReady)return true;
    for(const l of roomNet.links.values()){
      if(!l.open)continue;
      const queue=(l.pendingBytes||0)+(l.dc?.bufferedAmount||0)+(l.fast?.bufferedAmount||0);
      if(queue>8192 || l.sustainedLoss || l.loss>.03 || l.jitter>60 || l.rtt>220 || l.repairAt)return true;
    }
    return false;
  }
  const releaseOf=m=>({build:m.build,shell:m.shell,round:m.round});
  const same=(a,b)=>!!a && !!b && a.build===b.build && a.shell===b.shell && a.round===b.round;
  function valid(m){
    return m && typeof m.build==='string' && /^\d{8}-\d{1,8}$/.test(m.build) &&
      [m.shell,m.round,m.game,m.html].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)) &&
      Number.isSafeInteger(m.bytes) && m.bytes>0 && m.bytes<=2048*1024 &&
      Number.isSafeInteger(m.gameBytes) && m.gameBytes>0 && m.gameBytes<=16*1024*1024;
  }
  async function read(url,signal,limit,digest){
    const res=await fetch(url,{cache:'no-store',priority:'low',signal,redirect:'error',mode:'same-origin'});
    if(!res.ok || Number(res.headers.get('content-length'))>limit)throw Error('release size');
    const raw=await res.arrayBuffer();
    if(raw.byteLength>limit)throw Error('release size');
    if(digest){
      const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
      if(Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')!==digest)throw Error('release digest');
    }
    return raw;
  }
  function prepare(module){
    const {methods,brain,styles}=module;
    if(!methods || Object.keys(methods).length!==boot.names.length)throw Error('round exports');
    const writes=[],aliases=new Map();
    for(const name of boot.names){
      const old=window[name],next=methods[name];
      if(typeof old!=='function'||typeof next!=='function'||old.length!==next.length||
          !Object.getOwnPropertyDescriptor(window,name)?.writable)throw Error('round interface');
      writes.push([window,name,old,next]);
      aliases.set(old,next);
    }
    // Cached function references in the existing APIs must follow the same
    // transaction. Never run getters or recreate the surrounding objects.
    for(const object of [BC.api.modes,BC.api.physics,window.__blockcraft,STRUCT_KINDS]){
      if(!object)continue;
      for(const [key,d] of Object.entries(Object.getOwnPropertyDescriptors(object))){
        if(d.writable && aliases.has(d.value))writes.push([object,key,d.value,aliases.get(d.value)]);
      }
    }
    for(const id of boot.styles){
      const node=document.getElementById(id);
      if(node?.tagName!=='STYLE'||typeof styles?.[id]!=='string')throw Error('round styles');
      if(node.textContent!==styles[id])writes.push([node,'textContent',node.textContent,styles[id]]);
    }
    const bots=BC.api.bots.prepareRound(brain);
    function undo(){
      bots.undo();
      for(const [object,key,old] of writes)object[key]=old;
    }
    function apply(){
      try{
        for(const [object,key,,next] of writes)object[key]=next;
        bots.apply();
      }catch(e){undo();throw e}
    }
    return {apply,undo,world:module.world};
  }
  async function stage(m,signal){
    if(m.shell===boot.shell){
      const raw=await read(`./bundles/round.${m.build}.js`,signal,m.bytes,m.round);
      if(signal.aborted || raw.byteLength!==m.bytes)throw Error('incomplete module');
      const url=URL.createObjectURL(new Blob([raw],{type:'text/javascript'}));
      try{
        const module=await import(url);
        return {release:releaseOf(m),hot:prepare(module)};
      }finally{URL.revokeObjectURL(url)}
    }
    // An incompatible shell needs a fresh document. Prefetch the verified
    // bundle, but never navigate while a seat or an endless game is held.
    const path=`./bundles/game.${m.build}.js`;
    const raw=await read(path+'?bc-stage=1',signal,m.gameBytes,m.game);
    if(signal.aborted || raw.byteLength!==m.gameBytes)throw Error('incomplete bundle');
    try{
      const cache=await caches.open('bc-pvp-assets-' + m.build);
      await cache.put(path,new Response(raw,{headers:{'Content-Type':'text/javascript; charset=utf-8'}}));
    }catch{ /* Private mode can load the checked build directly. */ }
    return {release:releaseOf(m),html:m.html};
  }
  function activate(item){
    const rebuild=world!==item.hot.world;
    item.hot.apply();
    world=item.hot.world;
    window.BC_ASSET_VER=control.build=item.release.build;
    candidate=null;
    nextCheck=performance.now()+interval;
    BC.emit('roundUpdated',control.build);
    if(!net.mode && rebuild){
      // The room's ordinary next-generation packet already rebuilds a room.
      // Offline, rebuild only when the terrain generator itself has changed.
      MODES_regenerate(SEED).then(()=>{if(!net.mode && alive)doRespawn()}).catch(MODES_denyConfig);
      return true;
    }
    return false;
  }
  async function cold(item){
    if(reloading)return;
    reloading=true;
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),5500);
    try{
      await read('./index.html?bc-stage=1',abort.signal,1024*1024,item.html);
      if(!idle()||candidate!==item||congested())return;
      const key='blockcraft.shellAttempt';
      if(sessionStorage.getItem(key)===item.release.build){candidate=null;return}
      sessionStorage.setItem(key,item.release.build);
      location.reload();
    }catch{candidate=null;nextCheck=performance.now()+retry}
    finally{clearTimeout(timer);reloading=false}
  }
  function applyIdle(){
    if(!candidate || armed || !idle())return;
    if(!candidate.hot){
      if(!congested())cold(candidate);
      return;
    }
    activate(candidate);
  }
  async function check(){
    if(request || armed || reloading || !BC.flags.bootReady || congested())return;
    const job=request=new AbortController();
    const timeout=setTimeout(()=>job.abort(),20000);
    const guard=setInterval(()=>{if(congested())job.abort()},250);
    nextCheck=performance.now()+interval;
    try{
      const m=JSON.parse(new TextDecoder().decode(await read('./release.json',job.signal,4096)));
      if(!valid(m) || job.signal.aborted || armed)return;
      if(m.build===control.build){candidate=null;return}
      if(!same(candidate?.release,m)){
        candidate=null;
        const item=await stage(m,job.signal);
        if(job.signal.aborted || armed || congested())throw Error('deferred');
        candidate=item;
      }
      applyIdle();
    }catch{nextCheck=performance.now()+retry}
    finally{clearTimeout(timeout);clearInterval(guard);request=null}
  }
  function canVote(){
    return !!(candidate?.hot && control.managed && net.mode==='mqtt' && net.online &&
      control.uid===net.epoch && control.host===net.hostId && !control.paused &&
      net.authorityReady && !net.configPending && !BC.flags.worldBusy && !hidden() &&
      BC.flags.matchOver && matchEndState?.generation===net.generation &&
      matchEndState.endAt>performance.now()+800);
  }
  function settle(left){
    if(!candidate?.hot || BC.flags.solo31 || hidden() || armed)return;
    if(!net.mode){
      return left<=0 && activate(candidate);
    }
    if(net.id!==net.hostId || left>6000 || left<4000 || !canVote())return;
    const key=control.uid+':'+net.generation;
    if(offered===key)return;
    if(control.send('roundOffer',{uid:control.uid,generation:net.generation,release:candidate.release}))offered=key;
  }
  function message(m){
    if(m.uid!==control.uid || m.term!==control.term || !m.nonce)return;
    if(m.op==='roundPrepare'){
      if(armed)return;
      let ok=m.generation===net.generation && canVote() && same(candidate.release,m.release);
      if(ok){
        // Validate the entire reversible binding transaction in one JS turn.
        // No event, physics step or render runs between test and restoration.
        try{candidate.hot.apply();candidate.hot.undo()}catch{ok=false;candidate=null}
      }
      const ballot={uid:m.uid,generation:m.generation,nonce:m.nonce,release:m.release,ok};
      if(ok){
        request?.abort();
        armed={...ballot,item:candidate,term:m.term,held:[],bytes:0};
      }
      try{
        if(!control.send('roundVote',ballot))armed=null;
      }catch{armed=null}
    }else if(m.op==='roundDecision' && armed?.nonce===m.nonce &&
             (m.generation===undefined || armed.generation===m.generation)){
      finish(m.commit && armed.release.build===m.build);
    }
  }
  function defer(from,msg,text){
    // WebRTC and coordinator traffic travel independently. Do not start
    // generating the next map with old code if the game packet wins the race.
    if(!armed || from!==control.host || msg.generation<=armed.generation ||
        !['match','authority','moveBase'].includes(msg.t))return false;
    if(armed.held.length<64 && armed.bytes+text.length<=262144){
      armed.held.push([from,text]);armed.bytes+=text.length;
    }
    return true;
  }
  function finish(commit){
    const locked=armed;
    if(commit)activate(locked.item);
    armed=null;
    if(locked.held.length)queueMicrotask(()=>{
      if(locked.uid!==control.uid || locked.term!==control.term)return;
      for(const [from,text] of locked.held)roomInbound(from,text);
    });
  }
  function resolve(m){
    if(!armed || m.uid!==armed.uid)return;
    if(m.build===armed.release.build)finish(true);
    else if(m.op==='welcome' || m.term!==armed.term)finish(false);
  }
  function leave(){armed=null;offered=''}
  BC.api.updates={check,settle,message,leave,defer,state:resolve,welcome:resolve,
    resume:()=>armed?{nonce:armed.nonce,build:armed.release.build}:undefined,
    waiting:()=>!!armed && net.id===net.hostId,
    get staged(){return candidate?.release.build||''}};
  function poll(){
    if(hidden()){request?.abort();return}
    if(!BC.flags.bootReady || armed || reloading)return;
    if(performance.now()>=nextCheck && !congested()){
      window.BC_SW_REGISTRATION?.update().catch(()=>{});
      check();
    }else if(!request)applyIdle();
  }
  BC.whenReady(()=>{
    try{
      if(sessionStorage.getItem('blockcraft.shellAttempt')===boot.build)
        sessionStorage.removeItem('blockcraft.shellAttempt');
    }catch{}
    setInterval(poll,1000);
    document.addEventListener('visibilitychange',poll);
    window.addEventListener('online',poll);
    window.addEventListener('pagehide',()=>request?.abort());
  });
})();
