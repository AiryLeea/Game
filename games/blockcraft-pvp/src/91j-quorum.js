/* The coordination service admits seats and serializes membership changes.
   A running game renews its authority directly with those seats. All deadlines
   use the local clock. No wall-clock comparison between devices is needed. */
'use strict';

function roomVoteBox(self,clock,send,adopt,eligible) {
  const span=1800, guard=250, interval=400;
  let uid='',view=0,people=[],term=0,host='',until=0,lock=0,pledge='',promised=0;
  let next=0,deadline=0,attempt=0,serial=0,fenced='',requested='',nextCampaign=0;
  const rounds=new Map(),offers=new Map();
  let poll=null;
  const majority=n=>n*2>people.length;
  const active=()=>!!view && people.includes(self);
  function configure(m) {
    if (!m.uid || !Number.isSafeInteger(m.view) || m.view<1 || !Array.isArray(m.voters) ||
        !m.voters.length || m.voters.length>32 || new Set(m.voters).size!==m.voters.length ||
        m.voters.some(id=>!netValidId(id)||netIsBotId(id)) || !m.voters.includes(m.host) ||
        !Number.isSafeInteger(m.term) || m.term<1 || uid && m.uid!==uid ||
        m.view<view || m.term<term || (m.term===term && host && host!==m.host)) return false;
    if (m.view===view && people.join()!==m.voters.join()) return false;
    if (m.view!==view || m.term!==term) {
      const same=host===m.host && m.term===term;
      uid=m.uid;view=m.view;people=m.voters.slice();term=m.term;host=m.host;
      rounds.clear();offers.clear();poll=null;attempt=next=nextCampaign=0;requested=fenced='';
      if(!same) until=0;
      deadline=clock()+span;
      // Carry the prior promise across view changes. An in-flight majority
      // on the old view expires before another host can acquire these votes.
      if(!same && !pledge) {pledge=host;lock=clock()+span}
      promised=Math.max(promised,term);
    }
    if(m.change && active())fenced=m.change;
    return true;
  }
  function broadcast(to,kind,t,n,extra) {
    send(to,{t:'quorum',uid,view,kind,term:t,n,extra});
  }
  function accept(who,t,end) {
    const changed=t!==term || who!==host;
    const first=clock()>=until;
    host=who;term=t;until=Math.max(end,changed?0:until);
    deadline=until;attempt=0;requested='';poll=null;
    if (changed || first) adopt(host,term,changed);
  }
  function certify(round,at) {
    if (round.done || !majority(round.yes.size) || at>=round.end || round.term!==promised ||
        pledge!==self || fenced) return;
    round.done=true;
    // Place the decision before any game packets on the same ordered channel.
    for(const id of round.yes) if(id!==self)broadcast(id,'lead',round.term,round.n);
    accept(self,round.term,round.end);
  }
  function ask(t,at) {
    const n=++serial;
    const round={n,term:t,yes:new Set([self]),end:at+span-guard,done:false};
    rounds.set(n,round);
    promised=t;pledge=self;lock=at+span;
    next=at+interval;
    for(const id of people)if(id!==self)broadcast(id,'ask',t,n);
    certify(round,at);
  }
  function receive(from,m) {
    if (!active() || from===self || !people.includes(from) || m.uid!==uid || m.view!==view ||
        !Number.isSafeInteger(m.term) || m.term<term || m.term>0xffffffff ||
        !Number.isSafeInteger(m.n) || m.n<1 || fenced) return;
    const at=clock(),t=m.term;
    // A returning minority checks availability before advancing any terms.
    // It cannot strand itself by voting against an already healthy majority.
    if(m.kind==='probe') {
      if(at>=until && at>=lock && (!requested || at>=nextCampaign || requested===from))
        broadcast(from,'available',t,m.n);
      return;
    }
    if(m.kind==='available'){
      if(poll && m.n===poll.n && t===poll.term && at<poll.end && at>=until &&
          (at>=lock || pledge===self) && eligible()){
        poll.yes.add(from);
        if(majority(poll.yes.size)){poll=null;attempt=at;ask(t,at)}
      }
      return;
    }
    if(m.kind==='yield') {
      if (from!==host || t!==term || !people.includes(m.extra) || m.extra===from) return;
      requested=m.extra;lock=until=deadline=0;next=0;rounds.clear();
      nextCampaign=at+(self===requested?0:span);
      return;
    }
    if (m.kind==='ask') {
      if (t<promised && at<lock || t===term && from!==host ||
          at<lock && from!==pledge || requested && at<nextCampaign && from!==requested) return;
      if(t!==promised || pledge!==from){rounds.clear();offers.clear();poll=null;attempt=0}
      if(m.n<=(offers.get('last')||0))return;
      promised=t;pledge=from;lock=at+span;
      offers.set('last',m.n);offers.set(m.n,at+span-guard);
      broadcast(from,'yes',t,m.n);
    } else if (m.kind==='yes') {
      const round=rounds.get(m.n);
      if(!round || round.term!==t || t!==promised || at>=round.end || round.yes.has(from))return;
      round.yes.add(from);
      if(round.done)broadcast(from,'lead',t,m.n);
      else certify(round,at);
    } else if (m.kind==='lead' && from===pledge && t===promised && offers.get(m.n)>at) {
      const end=offers.get(m.n);offers.delete(m.n);
      accept(from,t,end);
    }
  }
  function tick(order=[]) {
    if (!active() || fenced) return;
    const at=clock();
    for(const [n,r] of rounds)if(at>=r.end)rounds.delete(n);
    for(const [n,end] of offers)if(n!=='last'&&at>=end)offers.delete(n);
    if (at<next || at<lock && pledge!==self) return;
    if (host===self && promised<=term && !requested && (at<until || at<deadline || people.length===1)) {
      ask(term,at);return;
    }
    if(at<until || at<deadline || at<nextCampaign || !eligible() || at<lock && pledge!==self)return;
    const priority=[...new Set([requested,...order,...people].filter(id=>people.includes(id)))];
    const rank=priority.indexOf(self);
    if (!attempt && at<Math.max(deadline,pledge===self?0:lock)+rank*160 && requested!==self)return;
    // Disjoint proposal numbers also break simultaneous elections after
    // different peers observed a disconnect on different ticks.
    if (!attempt || at>=attempt+span) {
      if(attempt) {
        attempt=0;nextCampaign=at+span+rank*115;lock=0;
        return;
      }
      if (poll && at<poll.end)return;
      const proposal=(Math.floor(Math.max(promised,term)/64)+1)*64+people.indexOf(self)+1;
      if(people.length>1){
        poll={n:++serial,term:proposal,end:at+600+rank*15,yes:new Set([self])};
        for(const id of people)if(id!==self)broadcast(id,'probe',proposal,serial);
        return;
      }
      attempt=at;promised=proposal;
    }
    ask(promised,at);
  }
  function yieldTo(id) {
    if (!active() || fenced || host!==self || clock()>=until || !people.includes(id) || id===self) return false;
    requested=id;until=lock=deadline=0;rounds.clear();attempt=next=0;
    nextCampaign=clock()+span;
    for(const i of people)if(i!==self)broadcast(i,'yield',term,++serial,id);
    return true;
  }
  return {configure,receive,tick,yieldTo,active,get voters(){return people},get view(){return view},
    get host(){return host},get term(){return term},get fence(){return fenced},
    get valid(){return !active() || clock()<until}};
}

// Standby paths are ordinary authenticated peer connections. The lowest ID
// dials each pair once. Keep the extra graph sparse in large rooms.
function roomReservePair(ids,a,b,hubs) {
  const i=ids.indexOf(a),j=ids.indexOf(b);
  if(i<0 || j<0 || i===j)return false;
  const d=Math.abs(i-j);
  return ids.length<=7 || hubs.includes(a) || hubs.includes(b) || Math.min(d,ids.length-d)<=2;
}

function roomPeerVoting(control,adopt) {
  const spare=roomNet.reserve,backoff=new Map();
  let next=0,hubs=[],people=[];
  const clock=()=>performance.now();
  function channel(id) {
    for(const links of [roomNet.links,spare,roomNet.standby]){
      const l=links.get(id);
      if(l?.open && (l.virtual || l.dc?.readyState==='open'))return l;
    }
    // A measured peer link already has an authenticated ordered channel.
    // Avoid paying for another ICE connection to the same person.
    const aux=roomNet.routes.parallel.get(id);
    if(aux?.trial?.startsWith('aux_') && aux.open && aux.dc?.readyState==='open')return aux;
  }
  function send(id,m) {
    const l=channel(id);
    if(!l || l.pendingBytes>8192 || l.dc?.bufferedAmount>16384)return;
    if(m.kind==='probe'){
      m.extra=[net.generation,net.scoreSeq??-1,roomNet.save.top||0];
    }
    roomLinkSend(l,JSON.stringify(m),false);
  }
  function receive(from,m){
    // A candidate missing a newer round, score or terrain revision cannot
    // acquire this player's vote. Ordinary renewals have no map cost.
    if(m.kind==='probe'){
      const state=m.extra;
      if(!Array.isArray(state) || state.length!==3 || !state.every(Number.isSafeInteger) ||
          state[0]<net.generation || state[0]===net.generation &&
          (state[1]<(net.scoreSeq??-1) || state[2]<(roomNet.save.top||0)))return;
    }
    box.receive(from,m);
  }
  const box=roomVoteBox(net.id,clock,send,adopt,()=>net.online && !document.hidden && !netIsQueued() &&
    !netWorldBusy() && !net.configError && !net.pendingEdits.size && net.authPlayers.has(net.id) &&
    people.filter(id=>id===net.id || channel(id)).length*2>people.length);
  function configure(m){
    const prev=box.view;
    if(!box.configure(m))return false;
    if(prev!==box.view){
      people=box.voters;
      for(const id of backoff.keys())if(!people.includes(id))backoff.delete(id);
      hubs=[...new Set([...m.order,...people])].filter(id=>id!==m.host&&people.includes(id)).slice(0,people.length>12?3:2);
      next=0;
    }
    return true;
  }
  function allowed(m){
    if(typeof m.trial!=='string'||!m.trial.startsWith('warm_')||!box.active()||
        !people.includes(m.from)||m.from===net.id)return false;
    if(spare.get(m.from)?.trial===m.trial)return true;
    return m.from<net.id && m.from!==control.host && net.id!==control.host &&
      roomReservePair(people,net.id,m.from,hubs);
  }
  function tick(at) {
    box.tick(control.order.length?control.order:hubs);
    if(at<next || !box.active())return;
    next=at+300;
    for(const [id,l] of spare){
      if (!people.includes(id) || box.valid && !roomReservePair(people,net.id,id,hubs) ||
          !l.open && at-l.startedAt>8000 ||
          l.open && at-l.rxAt>8000) {roomLinkClose(l);backoff.set(id,at+5000);continue}
      if(l.open && at-(l.parkTxAt||0)>=1500){roomStandbySend(l,roomCombat.pulse(l));l.parkTxAt=at}
    }
    if(!roomSignalReady() || document.hidden || net.id===control.host)return;
    for(const id of people){
      if(net.id>=id || id===control.host || spare.has(id) || channel(id) || at<backoff.get(id) ||
          !roomReservePair(people,net.id,id,hubs))continue;
      backoff.set(id,at+8000);
      roomConnect(id,'warm_'+mqttNewEpoch());
      break;
    }
  }
  return {box,configure,allowed,tick,channel,receive,yieldTo:box.yieldTo};
}
