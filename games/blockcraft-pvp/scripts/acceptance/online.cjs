'use strict';
const fs=require('node:fs'), path=require('node:path'), A=require('node:assert/strict');
// Opt-in only. Run arena/flight/late/items/shotgun.cjs from a scratch directory:
// <script> <build directory> staged|live [Playwright module] [headless shell]
// Both modes create a real temporary internet room. Staged substitutes static
// files only. No secrets, SDP or seat credentials are included in the output.
if(!['live','staged'].includes(process.argv[3]))throw Error('select staged or live explicitly');
const {chromium}=require(process.argv[4]||'playwright');
const executablePath=process.argv[5];
if (!process.env.BC_BASE) throw Error('Set BC_BASE to the test site origin');
const target = new URL(process.env.BC_BASE);
if (!/^https?:$/.test(target.protocol) || target.href !== target.origin + '/') throw Error('Expected HTTP(S) origin only');
const origin = target.origin;
const stage=path.resolve(process.argv[2]), live=process.argv[3]==='live';
const release=JSON.parse(fs.readFileSync(path.join(stage,'release.json')));
const out=fs.mkdtempSync(path.resolve('results-'));
const args=['--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding'];
const protect = require('../../tests/isolation.cjs');
const contexts=[],errors=[],pages=[];
const wait=(p,fn,arg,t=24000)=>p.waitForFunction(fn,arg,{timeout:t,polling:65});
const state=p=>p.evaluate(()=>({
  build:window.BC_ASSET_VER,guard:safeTest(),socket:roomNet.brokers.some(b=>b.kind==='ws-sig'&&b.ready&&b.ws.readyState===WebSocket.OPEN),managed:roomNet.control.managed,
  online:net.online,ready:net.authorityReady,role:roomNet.role,term:roomNet.control.term,
  votes:roomNet.control.voting?.box.voters.length,paused:roomNet.control.paused,
  n:net.authPlayers.size,bots:BC.api.bots.list.size,playing:BC.flags.playing,mode:net.matchMode,queued:!!BC.flags.queued,
  links:[...roomNet.links.values()].map(l=>[l.open,l.pc?.connectionState,l.dc?.readyState,l.fast?.readyState]),
  error:roomNet.failure,busy:netWorldBusy(),view:!!roomPlayback,drive:!!roomPrediction,
  weapon:currentWeapon().id,slot:gun.slot,hp:health,armor:player.armor,alive,ammo:gun.ammo[gun.index],reload:gun.reloading,coords:player.pos.toArray().map(x=>+x.toFixed(2)),
  auth:[...net.authPlayers.values()].map(r=>[r.id===net.id?'self':r.isBot?'bot':'peer',r.weapon,r.slot,r.hp,r.armor,r.kills,r.deaths,r.life,r.drive?.stream,Math.round(r.x),Math.round(r.y),Math.round(r.z)]),
  counts:window.proof&&[proof.shots.length,proof.bursts.length,proof.hits.length,proof.edits.length],
  latest:window.proof?.bursts.at(-1),time:Math.round(performance.now()),frame:window.lastAuditFrame,decision:window.auditShot,
  wire:[...roomNet.links.values()].map(l=>l.lastGameEvent),score:net.scoreSeq,top:roomNet.save.top
})).catch(()=>null);
async function open(browser,mobile,sw=live){
  const c=await browser.newContext({isMobile:mobile,hasTouch:mobile,serviceWorkers:sw?'allow':'block',viewport:mobile?{width:844,height:390}:{width:960,height:540}});
  contexts.push(c);
  await c.addInitScript(protect);
  const p=await c.newPage();
  pages.push(p);
  const err=s=>{errors.push(s);console.log('ERROR',s)};
  p.on('pageerror',e=>err(e.message.slice(0,140)));
  p.on('requestfailed',r=>{
    const u=new URL(r.url());
    if(u.origin===origin&&['document','script','fetch'].includes(r.resourceType()))
      console.log('request failed',u.pathname,r.failure()?.errorText);
  });
  p.on('console',m=>{if(m.type()==='error'&&m.text().includes('[BC]'))err(m.text().slice(0,160))});
  p.on('websocket',w=>{
    const u=new URL(w.url());
    if(u.pathname==='/sig')w.on('socketerror',s=>console.log('signal',u.searchParams.has('lane')?'store':'main',
      String(s).match(/ERR_[A-Z_]+|response code: \d+/i)?.[0]||'closed'));
  });
  A.ok(await p.evaluate(()=>safeTest()&&typeof RTCPeerConnection==='function'&&typeof WebSocket==='function'));
  if(!live)await c.route(origin+'/**',async route=>{
    const name=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(name.startsWith('sig'))return route.continue();
    if(!/^(?:index\.html|sw\.js|net-config\.js|manifest\.json|balance\.json|release\.json|bundles\/(?:game|round)\.\d+-\d+\.js|assets\/[\w./-]+)$/.test(name)||name.includes('..'))return route.abort();
    const file=path.join(stage,name);
    return fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
  // Retry only an initial connection failure, before any room exists.
  for(let n=1;n<=3;n++){
    try{
      await p.goto(origin+'/?seed=7&bots=0',{waitUntil:'domcontentloaded',timeout:45000});
      break;
    }catch(e){
      const why=e.message.match(/net::ERR_(?:CONNECTION_CLOSED|CONNECTION_RESET|TIMED_OUT|CONNECTION_TIMED_OUT)/);
      if(!why||n===3)throw e;
      console.log('initial navigation retry',n,why[0]);
    }
  }
  await boot(p,mobile);
  return p;
}
async function boot(p,mobile){
  await wait(p,()=>window.__blockcraft?.menus.state.ready&&window.BC?.flags.bootReady,null,65000);
  const ver=await p.evaluate(m=>{
    if(!safeTest())throw Error('capture');
    window.mobileTest=m;
    window.proof={shots:[],bursts:[],hits:[],edits:[],flight:0,kills:[],cells:[],paused:[]};
    BC.on('voxelChanged',e=>{if(e.b===AIR)proof.cells.push([e.x,e.y,e.z])});
    const inbound=roomNet.control.inbound;
    roomNet.control.inbound=(from,m,...rest)=>{
      if(roomNet.control.paused)proof.paused.push(m.packet?.t||m.t);
      if(m.t==='shot'&&m.weapon==='rpg'&&net.hostId===net.id){
        const r=net.authPlayers.get(from);
        if(r&&m.ray)window.auditShot={move:m.ray.move,latest:r.drive?.seq,
          historical:!!roomShotFeet(r,m.ray,performance.now()),currentStream:r.drive?.stream===m.ray.stream};
      }
      return inbound(from,m,...rest);
    };
    BC.on('frame',()=>window.lastAuditFrame=Math.round(performance.now()));
    BC.on('netPacket',p=>{
      if(p.t==='shot'&&p.weapon==='rpg')proof.shots.push(p.shotId);
      if(p.t==='hit')proof.hits.push({id:p.shotId,n:p.dmg,hp:p.health,armor:p.armor,kind:p.weapon,own:p.target===net.id});
      if(p.t==='edits')proof.edits.push(p.edits.map(e=>[e.x,e.y,e.z,e.b]));
      if(p.t==='died'||p.kill)proof.kills.push(p.killId||p.kill.killId);
    });
    BC.on('rocketBurst',pt=>proof.bursts.push([...pt]));
    BC.on('frame',()=>{if([...BC.api.rockets.flights.values()].some(f=>f.confirmed))proof.flight++},3);
    window.playInPage=()=>{
      if(!safeTest())throw Error('guard');
      BC.api.menus.notifyGameplayStarted();document.body.classList.add('started');hintEl.classList.add('hidden');
      inputWindowFocused=true;
      if(m){touchState.playing=true;document.body.classList.add('touch-playing');touchLayout()}
      else inputTouchPlaying=()=>BC.flags.menuScreen==='game';
      BC.flags.lastInputKind=m?'touch':'mouse';
    };
    window.triggerAt=([x,y,z])=>{
      if(!safeTest()||!isGameplayInputActive()||combatActionBlocked())throw Error('blocked fire');
      player.yaw=Math.atan2(player.pos.x-x,player.pos.z-z);
      player.pitch=Math.atan2(y-player.pos.y-playerEyeHeight(),Math.hypot(x-player.pos.x,z-player.pos.z));
      updateCamera(0);
      const before=gun.shots[gun.index];
      if(m){touchPrimary(true);touchPrimary(false)}else{combatPressTrigger();gun.trigger=false}
      if(before+1!==gun.shots[gun.index])throw Error('no shot');
    };
    return [BC_ASSET_VER,roomNet.control.build,BC_RELEASE.shell,BC_RELEASE.round];
  },mobile);
  A.deepEqual(ver,[release.build,release.build,release.shell,release.round]);
}
async function stats(p){
  const info=await p.evaluate(async()=>{
    const l=[...roomNet.links.values()].find(l=>l.open&&l.pc);
    if(!l)return null;
    const all=[...(await l.pc.getStats()).values()];
    const pair=all.find(s=>s.type==='candidate-pair'&&s.state==='succeeded'&&s.nominated);
    return {rtc:l.pc instanceof RTCPeerConnection,ordered:l.dc instanceof RTCDataChannel&&l.dc.ordered,fast:l.fast?.readyState,
      sent:pair?.bytesSent,received:pair?.bytesReceived,signal:roomNet.brokers.some(b=>b.kind==='ws-sig'&&b.ready&&b.ws instanceof WebSocket&&b.ws.readyState===1)};
  });
  console.log('transport',JSON.stringify(info));
  A.ok(info?.rtc&&info.ordered&&info.fast==='open'&&info.signal&&info.received>0&&info.sent>0);
  return info;
}
async function linked(h,g){
  await Promise.all([h,g].map(p=>wait(p,()=>net.online&&net.authorityReady&&!netWorldBusy()&&!roomNet.control.paused&&roomNet.control.voting?.box.voters.length===2&&roomPlayback&&!BC.flags.queued&&
    (net.id===net.hostId||roomPrediction)&&[...roomNet.links.values()].some(l=>l.open&&l.fast?.readyState==='open'),null,42000)));
  await Promise.all([h,g].map(p=>p.evaluate(()=>playInPage())));
  await Promise.all([h,g].map(p=>wait(p,()=>BC.flags.playing)));
  await Promise.all([h,g].map(stats));
}
async function pair(browser,character){
  const [h,g]=await Promise.all([open(browser,false),open(browser,true)]);
  if(character)await Promise.all([h,g].map(p=>p.evaluate(key=>{
    setCharacter(key);
    if(charKey!==key)throw Error('character not selected');
  },character)));
  const room=await h.evaluate(()=>{const c=randomRoom()+randomRoom();startOnline(c,true);return c});
  await wait(h,()=>net.online&&net.authorityReady&&net.id===net.hostId&&!netWorldBusy()&&roomNet.control.managed&&!roomNet.control.paused,null,45000);
  await g.evaluate(code=>startOnline(code,false),room);
  await linked(h,g);
  A.ok(await h.evaluate(()=>net.id===net.hostId&&netOwnerId()===net.id&&net.matchMode==='ffa'));
  return [h,g];
}
async function run(fn){
  console.log(release.build,live?'public':'staged',out);
  const browser=await chromium.launch({executablePath,headless:true,args});
  try{
    await fn(browser);A.deepEqual(errors,[]);
    for(const p of pages)if(!p.isClosed())A.ok(await p.evaluate(()=>safeTest()));
  }catch(e){
    for(const p of pages)console.log('state',JSON.stringify(await state(p)),await p.evaluate(()=>window.proof?.paused?.slice(-15)).catch(()=>null));
    throw e;
  }finally{
    for(const p of pages.slice().reverse())if(!p.isClosed())await p.evaluate(async()=>{
      if(!window.BC?.flags.bootReady||net.mode!=='mqtt')return;
      const ws=roomNet.brokers.find(b=>b.kind==='ws-sig')?.ws;
      const closed=ws&&ws.readyState<2?new Promise(done=>{
        ws.addEventListener('close',done,{once:true});setTimeout(done,3500);
      }):null;
      leaveOnline();
      await closed;
    }).catch(()=>{});
    await Promise.allSettled(contexts.map(c=>c.close()));
    await browser.close();
  }
}
module.exports={run,open,boot,wait,state,pair,linked,stats,out,release,protect,executablePath,args,origin};
if(require.main===module)run(async browser=>{
  const ps=await pair(browser);
  console.log(await Promise.all(ps.map(state)));
}).catch(e=>{console.error(e.message.slice(0,360));process.exitCode=1});
