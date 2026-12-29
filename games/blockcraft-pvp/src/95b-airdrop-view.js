/* Presentation only. No pre-landing world/map marker or per-player warning. */
'use strict';
(function () {
  BC.style('bc-airdrop',`
    #prepOptions .prep-rules {display:flex;align-items:center;gap:10px;min-width:0}
    #prepOptions .prep-rules .ui-bots-row {flex:1;min-width:0}
    #dropSetting {font:600 14px/1 var(--mc-font);color:var(--mc-ink);background:none;border:0;
      padding:0;display:flex;align-items:center;justify-content:space-between;gap:7px;min-height:44px;cursor:pointer}
    #dropSetting[hidden],#prepOptions .prep-rules[hidden]{display:none}
    #dropSetting i {width:36px;height:22px;padding:3px;border-radius:14px;background:#626974}
    #dropSetting i:after {content:"";display:block;border-radius:50%;width:16px;height:16px;background:white}
    #dropSetting[aria-checked=true] i{background:white}
    #dropSetting[aria-checked=true] i:after{background:#171a20;transform:translateX(14px)}
    .prep-compact #prepOptions .prep-rules{gap:7px}
    .prep-compact #dropSetting{font-size:var(--prep-caption);gap:5px}
    #prepOptions .prep-rules.only-drop #dropSetting{flex:1;flex-direction:row;justify-content:space-between}
    @media(max-width:735px){.prep-compact #dropSetting{flex-direction:column;justify-content:center;gap:3px;font-size:12px;min-width:44px}
      .prep-compact #prepOptions .prep-rules .ui-bots-row button{padding-inline:0;font-size:12px}}
    #supplyNotice {position:relative;display:flex;align-items:center;gap:9px;overflow:hidden;pointer-events:none;
      background:rgba(15,18,22,.9);font:600 14px/1.35 var(--mc-font);color:white;
      padding:8px 13px;border:1px solid var(--mc-line);border-radius:8px;
      box-shadow:0 5px 15px #07091129;white-space:nowrap;font-variant-numeric:tabular-nums}
    #supplyNotice svg {width:20px;height:20px;fill:var(--drop-color)}
    #supplyNotice b {color:var(--drop-color)}
    #supplyNotice i {position:absolute;inset:auto 0 0;height:2px;transform-origin:left;background:var(--drop-color)}
    #supplyNotice[hidden],body:not(.started) #supplyNotice,body.touch-editing #supplyNotice,
    #roomNotices:has(.net-banner.is-on,.qb.show,#bcQueueBanner.show) #supplyNotice {display:none}
    body.touch-playing #supplyNotice{font-size:12px;padding:5px 10px;gap:6px}
    body.touch-playing #supplyNotice svg{width:16px;height:16px}
    #scopeOverlay[data-weapon=tianfa] .scope-frame {border-color:#16151a;outline:2px solid #d5a838}
    #scopeOverlay[data-weapon=tianfa] .scope-frame::before {border-color:#ebc766}
    #scopeOverlay[data-weapon=tianfa] :is(.rim-index,#scopeZoom){color:#ffdc84;fill:#ffdc84}
    #hudWeapon[data-relic=tianfa] #hudGun {color:#ffda7c!important}
    #hudWeapon[data-relic=jufeng] #hudGun {color:#ff976c!important}
    #hudWeapon[data-relic=rpg] #hudGun {color:#cfacff!important}
  `);
  const api=BC.api.airdrop, channel=document.getElementById('roomNotices');
  const note=BC.el('div',{id:'supplyNotice',role:'status'});
  note.hidden=true;
  note.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd"/></svg><span></span><b></b><i></i>`;
  channel.appendChild(note);
  const [icon,caption,value,progress]=note.children, cache=new Map();
  const glyph='M2 3h20v18H2zm2 2v3h3V5zm5 0v3h6V5zm8 0v3h3V5zM4 10v9h16v-9zm4 1h2v1h1v1h2v-1h1v-1h2v3h-2v1h-1v1h-2v-1h-1v-1H8z';
  const gem='M12 1l4 7 7 4-7 4-4 7-4-7-7-4 7-4zm0 6-5 5 5 5 5-5z';
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let visuals=null, reward='', rewardEnd=0, shattered=null, last='', previous='', landedAt=-Infinity;
  function sound(id,scale=1) {
    if(scale<=0 || document.hidden || BC.flags.bossActive || !document.body.classList.contains('started'))return;
    const ctx=audio();if(!ctx)return;
    if(!cache.has(id)){
      const data=AirdropFX.cue(id),buf=ctx.createBuffer(1,data.length,24000);
      buf.copyToChannel(data,0);cache.set(id,buf);
    }
    const src=ctx.createBufferSource(),gain=ctx.createGain();
    src.buffer=cache.get(id);gain.gain.value=scale*(BC.settings.volume??.8);
    src.connect(gain).connect(gameSoundOutput(ctx));src.start();
  }
  function notice(text,amount='',color='#ffcf56',fraction=null) {
    if (!text) {if(!note.hidden)note.hidden=true;last='';return}
    const key=text+amount;
    if(last!==key){
      last=key;caption.textContent=text;value.textContent=amount;value.hidden=!amount;
      note.style.setProperty('--drop-color',color);
      icon.firstChild.setAttribute('d',text==='获得神兵'?gem:glyph);
      progress.hidden=fraction===null;note.hidden=false;
    }
    if(fraction!==null)progress.style.transform='scaleX('+BC.clamp(fraction,0,1)+')';
  }
  function ensure() {
    if(visuals)return visuals;
    const model=AirdropArt.make(THREE,'crate'),fx=AirdropFX.create(THREE);
    model.visible=fx.root.visible=false;
    scene.add(model,fx.root);
    return visuals={model,fx};
  }
  function clear() {
    if(visuals)visuals.model.visible=visuals.fx.root.visible=false;
    shattered=null;previous=reward='';rewardEnd=0;landedAt=-Infinity;notice('');
  }
  function volume(b) {
    return Math.max(0,1-Math.hypot(player.pos.x-b.x,player.pos.y-b.y,player.pos.z-b.z)/60);
  }
  BC.on('dropBreak',b=>{
    shattered={...b,broken:api.clock};
    sound('break',volume(b));
  });
  BC.on('dropClear',clear);
  BC.on('dropAward',id=>{reward=id;rewardEnd=api.clock+2300;sound(id==='exo'?'land':id)});
  BC.on('death',()=>{rewardEnd=0});
  BC.on('sunburst',(point,charged)=>{
    const p=new THREE.Vector3(point.x,point.y,point.z);
    vfxPuff(p,charged?3.4:1.25,.28,.7,0xffc24b);
    for(const color of ['#fff4b0','#ffb634','#ff8c13','#ffcf52'])addImpact(p,color,{silent:true});
    BC.emit('sfx',{kind:'break',surface:'stone',position:p,volume:.9});
  });
  function frame() {
    const now=api.clock,b=api.box;
    if(shattered && (now-shattered.broken>1240 || b))shattered=null;
    const shown=b||shattered;
    if(!shown) {
      if(visuals)visuals.model.visible=visuals.fx.root.visible=false;
      previous='';
    } else {
      const {model,fx}=ensure(),air=shown.phase!=='ground',elapsed=(now-shown.at)/1000;
      const phase=api.tier+':'+shown.phase+':'+shown.y;
      if (phase!==previous) {
        previous=phase;
        if(!air && b && elapsed<.65) {landedAt=now;sound('land',volume(b))}
      }
      const remaining=BC.clamp(-elapsed*1000/shown.span,0,1);
      const offset=shown.from*(1-(1-remaining)**2);
      model.visible=!!b && (!air || !reduced.matches && offset<32);
      model.position.set(shown.x,shown.y+offset,shown.z);
      if(model.visible)AirdropArt.animate(model,elapsed);
      fx.root.position.set(shown.x,shown.y,shown.z);
      fx.root.visible=!air;
      if(!air)fx.update(Math.max(0,elapsed),Math.ceil((1000-shown.hp)*.008),
        shattered?(shattered.broken-shown.at)/1000:Infinity,reduced.matches);
    }
    if (BC.flags.queued || BC.flags.matchOver) {notice('');return}
    if (b?.phase==='incoming'){
      const seconds=BC.clamp(Math.ceil((b.at-now)/1000),1,5),label=seconds===1?'即将落地':'空投倒计时';
      if(last!==label+seconds+' 秒')sound(seconds===1?'danger':'tick');
      notice(label,seconds+' 秒',seconds===1?'#ff8669':'#ffcf56',(b.at-now)/5000);
    } else if(now<rewardEnd&&reward==='exo')notice('已穿戴','外骨骼机甲','#78e6ff');
    else if(now<rewardEnd)notice('获得神兵',WEAPON_BY_ID[reward].name,reward==='rpg'?'#cfacff':reward==='jufeng'?'#ff9165':'#ffcf56');
    else if(b && now-landedAt<1450)notice('空投已落地');
    else notice('');
  }
  BC.on('frame',frame,85);

  // Reuse the existing joint-local hull. Cast once against the front cell,
  // then ignore *only that cell*. A second solid cancels the gold silhouette.
  const aim=new THREE.Vector3(), projected=new THREE.Vector3();
  const palettes=characterOutlineTeamMaterials;
  palettes.sun=[characterOutlineMaterial('solar-edge',0x623609,4),characterOutlineMaterial('solar',0xffe27c,3)];
  palettes.ghost=[characterOutlineMaterial('hidden-edge',0xffe89b,3),characterOutlineMaterial('hidden',0xffac24,.5)];
  for(const mat of palettes.ghost)mat.depthTest=false;
  function outline(peer) {
    if(currentWeapon().id!=='tianfa'||!isScopeActive()||!combatPeerEligible(peer,performance.now()))return '';
    const p=peer.group.position,o=camera.position;
    aim.set(p.x,p.y+combatBodyHeight(peer)*.61,p.z);
    projected.copy(aim).project(camera);
    if(projected.z<0 || projected.z>1 ||
       Math.hypot(projected.x*camera.aspect,projected.y)>BC.api.verdict.scopeSpan(camera.aspect))return '';
    if(BC.api.throwables.blind>.3)return '';
    const sight=BC.api.verdict.sight(o,aim);
    return sight===1?'sun':sight===2?'ghost':'';
  }
  BC.api.airdropView={outline};
})();
