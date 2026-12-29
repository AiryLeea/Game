'use strict';
// Independent tab clocks, no service, no browser input or real network.
const test=require('node:test'), assert=require('node:assert/strict');
const {readFileSync}=require('node:fs'), path=require('node:path');
const {webcrypto,createHash}=require('node:crypto');
const script=readFileSync(path.join(__dirname,'../src/97-updates.js'),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
function client(id='host'){
  let poll,guard,clock=100,downloads=0,bad=false,stall=false,ready;
  const sent=[],events=[],held=[],timers=new Map(),listeners=new Map();
  const body='export const methods={score:()=>2},world="same",styles={};export function brain(){}';
  const release={build:'20261216-86',shell:hash('shell'),round:hash(body),bytes:body.length,
    game:hash('full'),gameBytes:4,html:hash('index')};
  const control={managed:true,build:'20261216-85',host:'host',term:3,uid:'room',
    send(op,fields){sent.push({op,...fields});return true}};
  const net={id,mode:'mqtt',room:'test',epoch:'room',hostId:'host',generation:5,online:true,authorityReady:true};
  const link={open:true},roomNet={role:id==='host'?'host':'player',control,links:new Map([['peer',link]])};
  const window={BC_RELEASE:{build:control.build,shell:release.shell,names:['score'],styles:[],world:'same'},
    score:()=>1,addEventListener:(k,fn)=>listeners.set(k,fn)};
  const flags={bootReady:true,menuScreen:'game',hasPlayed:true};
  const BC={api:{bots:{prepareRound(){return {apply(){},undo(){}}}},modes:{score:window.score}},
    flags,whenReady:fn=>fn(),emit:(...e)=>events.push(e)};
  const matchEndState={endAt:clock+8000,generation:5};
  let onReload;
  const reload=new Promise(resolve=>{onReload=resolve});
  const location={protocol:'https:',reload(){events.push(['reload']);onReload()}};
  const document={hidden:false,addEventListener:(k,fn)=>listeners.set(k,fn),querySelector:()=>null};
  const sessionStorage={getItem:()=>null,setItem(){},removeItem(){}};
  const navigator={onLine:true,connection:{type:'cellular'}};
  async function fetch(url,opts){
    assert.equal(opts.priority,'low');
    if(url==='./release.json')return new Response(JSON.stringify(release));
    downloads++;
    if(stall){
      ready();
      return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('paused'))));
    }
    return new Response(url.startsWith('./index')?'index':url.includes('/game.')?'full':bad?'broken':body);
  }
  const env={window,BC,roomNet,net,document,location,navigator,sessionStorage,fetch,
    globalThis:{crypto:webcrypto},crypto:webcrypto,touchState:{editing:false},isInputEditable:()=>false,
    STRUCT_KINDS:[],matchEndState,performance:{now:()=>clock},
    roomInbound:(from,text)=>held.push([from,text,window.score()]),
    URL:{createObjectURL:()=>`data:text/javascript,${encodeURIComponent(body)}`,revokeObjectURL(){}},
    setInterval(fn,ms){if(ms===1000)poll=fn;else guard=fn;return fn},clearInterval(){},
    setTimeout(fn){timers.set(fn,true);return fn},clearTimeout(fn){timers.delete(fn)}};
  Function(...Object.keys(env),script)(...Object.values(env));
  const u=BC.api.updates;
  function prepare(){
    flags.matchOver=true;
    const msg={op:'roundPrepare',term:3,uid:'room',generation:5,nonce:'x',release};
    u.message(msg);
    return {...msg,op:'roundDecision',build:release.build,commit:true};
  }
  function home(){
    Object.assign(net,{mode:null,room:'',online:false});
    roomNet.role='';flags.hasPlayed=false;flags.menuScreen='home';
  }
  return {u,net,flags,control,document,window,link,events,held,sent,release,BC,home,prepare,poll,reload,
    get downloads(){return downloads}, corrupt(v){bad=v},
    stall(){stall=true;return new Promise(r=>{ready=r})},pause(){guard();stall=false},
    advance(ms){clock+=ms}};
}

test('cellular prefetch pauses for a backed-up peer, retries and does not switch when paused in a room',async()=>{
  const c=client(),started=c.stall();
  const request=c.u.check();await started;
  c.link.pendingBytes=20000;c.pause();await request;
  assert.equal(c.u.staged,'');
  await c.u.check();assert.equal(c.downloads,1);
  c.link.pendingBytes=0;c.corrupt(true);await c.u.check();
  assert.equal(c.u.staged,'');
  c.corrupt(false);await c.u.check();
  assert.equal(c.u.staged,c.release.build);
  c.flags.menuScreen='home';c.flags.hasPlayed=false;c.poll();
  assert.equal(c.window.score(),1);assert.deepEqual(c.events,[]);
  c.home();c.poll();
  assert.equal(c.window.score(),2);assert.equal(c.BC.api.modes.score(),2);
  assert.deepEqual(c.events,[['roundUpdated',c.release.build]]);
});

test('a guest never installs on its own, even if a new match arrives before the decision',async()=>{
  const c=client('guest');await c.u.check();
  const decision=c.prepare();
  assert.equal(c.sent.at(-1).ok,true);
  assert.equal(c.window.score(),1);
  assert.equal(c.u.defer('host',{t:'match',generation:6},'next'),true);
  assert.equal(c.u.defer('host',{t:'voice'},'audio'),false);
  c.u.message({...decision,nonce:'ignored'});
  c.u.message({...decision,term:4});
  assert.equal(c.window.score(),1);
  c.u.message(decision);c.u.message(decision);
  await Promise.resolve();
  assert.deepEqual(c.held,[['host','next',2]]);
  assert.equal(c.events.length,1);
});

test('a refused proposal waits for the next result, rejoin can recover a missed commit',async()=>{
  const c=client();await c.u.check();
  c.flags.matchOver=true;c.u.settle(5500);c.u.settle(4500);
  assert.equal(c.sent.length,1);
  const d=c.prepare();assert.ok(c.u.waiting());
  c.u.message({...d,commit:false});c.u.settle(4300);
  assert.equal(c.sent.filter(m=>m.op==='roundOffer').length,1);
  assert.equal(c.window.score(),1);assert.ok(!c.u.waiting());
  c.prepare();
  assert.equal(c.u.resume().build,c.release.build);
  c.u.welcome({op:'welcome',uid:'room',build:c.release.build});
  assert.equal(c.window.score(),2);assert.equal(c.u.resume(),undefined);
});

test('an incompatible shell waits through an endless game, settings and the boss key',async()=>{
  const c=client();c.home();
  c.release.shell=hash('different');
  c.flags.solo31=true;
  await c.u.check();c.u.settle(0);c.poll();
  c.flags.solo31=false;c.flags.menuScreen='settings';c.poll();
  c.flags.menuScreen='home';c.flags.bossActive=true;c.poll();
  assert.deepEqual(c.events,[]);
  c.flags.bossActive=false;c.poll();
  await c.reload;
  assert.deepEqual(c.events,[['reload']]);
});
