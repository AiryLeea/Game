/* Scope feedback, local sounds and pooled golden voxel trails for 裁决. */
'use strict';
(function(){
  const skill=BC.api.verdict, drop=BC.api.airdrop;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  BC.style('bc-verdict',`
    #verdictHud {
      position:absolute;inset:0;pointer-events:none;--gold:#ffdf87;
      font:600 13px/1.35 var(--mc-font);font-variant-numeric:tabular-nums
    }
    #verdictHud [hidden],#verdictHud[hidden]{display:none}
    #verdictState,#verdictWarn{
      position:absolute;left:50%;transform:translate(-50%,-50%);white-space:nowrap;z-index:31;
      color:var(--gold);background:rgba(18,16,12,.89);border:1px solid #ffde852e;
      border-radius:7px; padding:5px 10px
    }
    #verdictState {top:calc(50% + var(--scope-size)*.2)}
    #verdictState.ready {background:#ffe095;color:#211b10}
    #verdictWarn {top:max(calc(var(--bc-safe-top,0px) + 85px),23%);background:#381913;color:#ffdfbf}
    #verdictWarn.danger {background:#802719;color:white}
    #verdictMeter {
      position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
      appearance:none;width:var(--scope-size);height:var(--scope-size);z-index:3;
      border-radius:50%;border:4px solid transparent;background-origin:border-box;
      background-image:conic-gradient(var(--gold) var(--arc,0%),#17151373 0);
      background-clip:border-area
    }
    #verdictMeter::-webkit-progress-bar,#verdictMeter::-webkit-progress-value {display:none;background:none}
    #verdictMeter::-moz-progress-bar {display:none;background:none}
    /* The top and bottom arcs pass behind the score and the phone's swap key. */
    #scopeOverlay.on[data-weapon="tianfa"] ~ #touchControls .tc-swap {background:rgba(14,16,20,.88)}
    @supports not (background-clip:border-area) {
      #verdictMeter {border:0;mask-image:radial-gradient(closest-side,transparent calc(100% - 4px),black calc(100% - 3.5px))}
    }
    @media(forced-colors:active){#verdictMeter{forced-color-adjust:none;--gold:CanvasText;background-color:Canvas}}
    #verdictMark {position:absolute;left:0;top:0;width:38px;height:38px;color:var(--gold);z-index:31}
    #verdictMark path {fill:none;stroke:currentColor;stroke-width:2.5;stroke-linejoin:round}
    #verdictMark path:first-child {stroke:#201600;stroke-width:4}
    /* Swap ink and fill together: crossfading them hides the release cue. */
    #touchControls .tc-btn.tc-verdict {color:#ffe096;border-color:#ffe096;background:#231b10db;transition-property:transform}
    @media(prefers-reduced-motion:reduce){#touchControls .tc-btn.tc-verdict{transition:none}}
    #touchControls .tc-btn.tc-verdict.on {background:#ffe096;color:#271d08}
    #touchControls .tc-verdict[aria-disabled="true"] {color:#e4e2d9;background:#15171bc9;border-color:#ffffff70}
    #touchControls .tc-verdict span {font-size:11px;opacity:1}
    body.touch-playing :is(#verdictState,#verdictWarn){font-size:12px;padding:4px 8px}
    @media(max-height:350px){#verdictWarn{top:25%}}
  `);
  const label=BC.el('div',{id:'verdictState',role:'status'});
  const warning=BC.el('div',{id:'verdictWarn',role:'alert'});
  const ring=BC.el('progress',{id:'verdictMeter',max:100,value:0,'aria-label':'裁决锁定进度'});
  const corners='M2 12V2h10m14 0h10v10m0 14v10H26m-14 0H2V26';
  const mark=BC.el('div',{id:'verdictMark','aria-hidden':'true',
    html:`<svg viewBox="0 0 38 38"><path d="${corners}"/><path d="${corners}"/></svg>`});
  const hud=BC.el('div',{id:'verdictHud'},[label,warning,ring,mark]);
  hud.hidden=true;
  document.body.appendChild(hud);
  const text=(el,s)=>{if(el.textContent!==s)el.textContent=s};
  const project=new THREE.Vector3();
  let lastNote='',lastAt=-Infinity,heldUid='',beat=0,buttonState='';
  const tones={seeking:[560],tracking:[730],almost:[880],ready:[990,1480],
    warning:[425,325],danger:[620,460,330],incoming:[340,440,340],launch:[840,490,290]};
  function tone(kind) {
    const at=performance.now();
    if(document.hidden || BC.flags.bossActive || !BC.flags.playing || !tones[kind] ||
      (kind===lastNote && at-lastAt<180))return;
    const ctx=audio();
    if(!ctx)return;
    lastNote=kind;lastAt=at;
    tones[kind].forEach((hz,i)=>{
      const t=ctx.currentTime+i*.078, osc=ctx.createOscillator(), gain=ctx.createGain();
      osc.type='sine';osc.frequency.value=hz;
      gain.gain.setValueAtTime(0,t);
      gain.gain.linearRampToValueAtTime(.09*(BC.settings.volume??.8),t+.007);
      gain.gain.exponentialRampToValueAtTime(.0001,t+.115);
      osc.connect(gain).connect(gameSoundOutput(ctx));osc.start(t);osc.stop(t+.12);
    });
  }
  BC.on('verdictTone',tone);
  BC.on('verdictLaunch',m=>{
    if(m.owner===drop.here())tone('launch');
    if(m.target===drop.here() && m.targetLife===drop.person(drop.here())?.life)tone('incoming');
    BC.emit('sfx',{kind:'shot',weapon:'tianfa',position:new THREE.Vector3(...m.from),volume:.9});
  });
  BC.on('verdictContact',at=>{
    const p=new THREE.Vector3(...at);
    vfxPuff(p,.85,.26,.3,0xffdb68);
    addImpact(p,'#ffda68',{silent:true});
  });

  const facet=new THREE.IcosahedronGeometry(.5,0);
  const material=new THREE.MeshBasicMaterial({toneMapped:false,fog:false});
  const dummy=new THREE.Object3D(), tint=new THREE.Color(), tail=new THREE.Vector3();
  const meshes=new Map(), spare=[];
  function makeOrb() {
    const obj=new THREE.InstancedMesh(facet,material,13);
    obj.name='verdict-orb';obj.frustumCulled=false;obj.userData.noShadow=true;
    obj.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for(let i=0;i<13;i++)obj.setColorAt(i,tint.set(i===0?0xffdf5a:i<4?0xffcc30:i<8?0xffa51b:0xe78017));
    return {obj,path:Array.from({length:13},()=>new THREE.Vector3())};
  }
  BC.on('renderWarmup',group=>{
    const orb=makeOrb();spare.push(orb);group.add(orb.obj);
  });
  function trails(at) {
    for(const [uid,orb] of meshes)if(!skill.flights.has(uid)) {
      scene.remove(orb.obj);meshes.delete(uid);spare.push(orb);
    }
    for(const [uid,f] of skill.flights) {
      let orb=meshes.get(uid);
      if(!orb) {
        orb=spare.pop()||makeOrb();
        for(const p of orb.path)p.copy(f.p);
        scene.add(orb.obj);meshes.set(uid,orb);
      }
      const {obj,path}=orb;
      const d=tail.copy(f.p).sub(path[0]).length();
      if(d>.001) {
        const steps=Math.min(12,Math.ceil(d/.32));
        for(let i=12;i>=steps;i--)path[i].copy(path[i-steps]);
        for(let i=0;i<steps;i++)path[i].copy(f.p).addScaledVector(tail,-i/steps);
      }
      const turn=reduced.matches ? .6 : at*.006;
      obj.count=0;
      for(let i=0;i<path.length;i++) {
        if(path[i].distanceToSquared(camera.position)<.9)continue;
        dummy.position.copy(path[i]);
        dummy.rotation.set(.5,turn+i*.63,.8);
        dummy.scale.setScalar(i===0 ? .55 : .35*(13-i)/12);
        dummy.updateMatrix();obj.setMatrixAt(obj.count++,dummy.matrix);
      }
      obj.visible=obj.count>0;obj.instanceMatrix.needsUpdate=true;
    }
  }
  function frame(dt,stamp,playing) {
    const equipped=currentWeapon().id==='tianfa' && !BC.api.throwables.held;
    if(!equipped && !skill.warnings.size && !meshes.size && !skill.flights.size) {
      if(!hud.hidden)hud.hidden=true;
      return;
    }
    const at=performance.now();
    if(meshes.size || skill.flights.size)trails(at);
    const me=drop.here(), held=skill.intent;
    const active=playing && alive && !BC.flags.matchOver && !BC.flags.queued && !BC.api.touch?.editing;
    const scoped=active && equipped && isScopeActive();
    const seconds=equipped?Math.ceil(skill.wait(me,at)/1000):0;
    const button=touchUI.buttons.verdict;
    if(button && equipped) {
      const short=seconds?seconds+'秒':held?.ready?'松开':'裁决';
      const reason=seconds?`冷却 ${seconds} 秒`:gun.ammo[gun.index]!==8?'需要满 8 发':!scoped?'请先开镜':'';
      const state=short+reason;
      if(state!==buttonState) {
        buttonState=state;
        text(button.querySelector('span'),short);
        button.classList.toggle('on',!!held?.ready);
        button.setAttribute('aria-disabled',String(!!reason));
        button.setAttribute('aria-label','裁决，'+(reason || (held?.ready?'松开发射':'按住锁定，可滑动瞄准')));
      }
    }
    let alert='';
    if(active && skill.warnings.size) {
      alert='天罚正在锁定你';
      for(const a of skill.warnings.values())if(a.danger)alert='你已被天罚锁定';
    }
    if(active && skill.flights.size)for(const f of skill.flights.values()) {
      if(f.target===me && !f.lost && f.targetLife===drop.person(me)?.life)alert='裁决来袭';
    }
    const hide=!scoped && !alert;
    if(hud.hidden!==hide)hud.hidden=hide;
    if(hud.hidden)return;
    if(warning.hidden===!!alert)warning.hidden=!alert;
    if(alert){text(warning,alert);warning.classList.toggle('danger',alert!=='天罚正在锁定你')}
    if(label.hidden===scoped)label.hidden=!scoped;
    if(ring.hidden!==(!scoped || !held))ring.hidden=!scoped || !held;
    if(!scoped || !held)mark.hidden=true;
    if(!scoped)return;
    const key=BC.api.touch?.enabled?'裁决':'中键';
    const status=seconds?`裁决冷却 ${seconds} 秒`:gun.ammo[gun.index]!==8?'裁决需要满 8 发':
      !held?(skill.busy?'裁决待发':`按住${key}锁定`):!held.uid?'让敌人进入镜圈':held.ready?'已锁定 · 松开发射':'锁定中';
    text(label,status);
    label.classList.toggle('ready',!!held?.ready);
    if(!held)return;
    const amount=!held.uid?0:held.ready?100:Math.min(99,Math.floor(100*(at-held.since)/skill.chargeMs));
    if(held.uid!==heldUid){heldUid=held.uid;beat=0}
    if(amount!==ring.value) {
      ring.value=amount;
      ring.style.setProperty('--arc',amount+'%');
      if(amount>=68 && beat<2 && amount<100){tone('almost');beat=2}
      else if(amount>=34 && beat<1 && amount<68){tone('tracking');beat=1}
    }
    const peer=net.players.get(held.target);
    if(mark.hidden===!!peer)mark.hidden=!peer;
    if(peer) {
      project.copy(peer.group.position);project.y+=combatBodyHeight(peer)*.61;project.project(camera);
      mark.style.transform=`translate(${Math.round((1+project.x)*gameViewport.width/2)-19}px,${Math.round((1-project.y)*gameViewport.height/2)-19}px)`;
    }
  }
  BC.on('frame',frame,86);
  BC.on('dropClear',()=>{hud.hidden=true;trails(performance.now())});
})();
