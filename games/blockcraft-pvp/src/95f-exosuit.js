/* Wearable voxel frame. Parts follow the existing skeleton, including crawl.
   Geometry, paint and lighting use the same caches as the character renderer. */
'use strict';
(()=>{
  const graphite=0x263341, joint=0x111d27, titanium=0x8295a6, plate=0xd9e3e4;
  const power=0x5feafd,hot=0xf2a540;
  function build(root){
    const p=root.userData.parts,mounts=[],jets=[];
    function mount(part){
      const g=new THREE.Group();
      g.name='exo-frame';g.userData.noOutline=true;
      part.add(g);mounts.push(g);return g;
    }
    const chest=mount(p.torso);
    const head=mount(p.head);
    addBox(head,.506,.095,.512,graphite,0,.384,.002);
    addBox(head,.52,.065,.5,titanium,0,.475,.01);
    addBox(head,.36,.045,.51,plate,0,.522,.008);
    addBox(head,.27,.16,.067,graphite,0,.266,.244);
    glowBox(head,.145,.029,.022,power,0,.296,.28);
    addBox(chest,.57,.48,.37,graphite,0,.36,0);
    addBox(chest,.35,.51,.16,joint,0,.34,.23);
    addBox(chest,.22,.36,.095,titanium,0,.37,.33);
    addBox(chest,.13,.24,.04,joint,0,.37,.39);
    for(let i=0;i<3;i++)glowBox(chest,.09,.033,.025,power,0,.31+i*.06,.42);
    addBox(chest,.28,.26,.07,titanium,0,.415,-.207);
    addBox(chest,.16,.16,.045,joint,0,.415,-.26);
    glowBox(chest,.09,.09,.025,power,0,.415,-.29);
    addBox(chest,.59,.1,.42,joint,0,.08,0);
    for(const side of [-1,1]){
      const x=side*.225;
      addBox(head,.078,.245,.215,graphite,side*.243,.236,.054);
      addBox(head,.062,.18,.146,plate,side*.27,.247,.058);
      glowBox(head,.052,.05,.025,hot,side*.237,.215,.174);
      addBox(chest,.15,.43,.08,plate,x,.37,-.19);
      addBox(chest,.18,.1,.44,titanium,x,.58,.02);
      addBox(chest,.15,.44,.18,graphite,x,.36,.28);
      addBox(chest,.17,.12,.2,plate,x,.57,.28);
      addBox(chest,.102,.27,.036,titanium,x,.36,.384);
      addBox(chest,.047,.23,.018,joint,x,.36,.41);
      glowBox(chest,.019,.14,.022,power,x,.355,.422);
      addBox(chest,.175,.085,.21,titanium,x,.145,.28);
      glowBox(chest,.13,.04,.15,power,x,.087,.28);
      const plume=new THREE.Group();plume.position.set(x,.065,.28);chest.add(plume);
      glowBox(plume,.105,.26,.11,0x42caff,0,-.13,0);
      glowBox(plume,.066,.44,.065,0xe7ffff,0,-.22,0);
      jets.push(plume);
      const arm=mount(side<0?p.armL:p.armR);
      addBox(arm,.29,.21,.34,graphite,side*.035,-.045,0);
      addBox(arm,.31,.11,.36,plate,side*.04,.038,0);
      addBox(arm,.23,.044,.368,titanium,side*.056,.112,.004);
      addBox(arm,.16,.07,.38,graphite,side*.063,.045,0);
      glowBox(arm,.072,.027,.39,hot,side*.065,.046,0);
      addBox(arm,.08,.2,.28,titanium,side*.16,-.055,0);
      glowBox(arm,.02,.04,.17,hot,side*.204,-.052,0);
      addBox(arm,.07,.42,.12,joint,side*.13,-.34,0);
      addBox(arm,.24,.21,.26,titanium,side*.018,-.495,0);
      glowBox(arm,.245,.035,.265,power,side*.018,-.59,0);
      const thigh=mount(side<0?p.legL:p.legR);
      addBox(thigh,.09,.33,.23,titanium,side*.157,-.18,0);
      addBox(thigh,.096,.235,.06,titanium,side*.042,-.188,.143);
      addBox(thigh,.105,.14,.17,joint,side*.16,-.325,0);
      const shin=mount(side<0?p.kneeL:p.kneeR);
      addBox(shin,.265,.31,.31,graphite,0,-.16,0);
      addBox(shin,.142,.224,.055,titanium,0,-.143,.16);
      glowBox(shin,.074,.027,.025,power,0,-.116,.195);
      addBox(shin,.19,.21,.1,plate,0,-.06,-.16);
      glowBox(shin,.135,.032,.028,power,0,-.07,-.22);
      addBox(shin,.29,.08,.34,titanium,0,-.29,0);
    }
    return {mounts,jets};
  }
  function draw(root,actor,now){
    if(!root?.userData.parts)return;
    const visible=(actor.armor>0||BC.api.rules?.stats(actor)?.suit)&&!actor.form;
    let rig=root.userData.exosuit;
    if(!rig){
      if(!visible)return;
      rig=root.userData.exosuit=build(root);
    }
    if(rig.visible!==visible){
      for(const g of rig.mounts)g.visible=visible;
      rig.visible=visible;
    }
    if(visible)for(const plume of rig.jets){
      plume.visible=!!actor.jetActive;
      if(plume.visible)plume.scale.y=1+.17*Math.sin(now*.045);
    }
  }
  const hud=document.getElementById('hudVitals');
  const bar=document.createElement('div');
  bar.id='exoStatus';
  bar.hidden=true;
  bar.innerHTML=`<div><span>装甲 <b></b></span><span>喷气 <b></b></span></div><div><i></i><i></i></div>`;
  hud.prepend(bar);
  const [armor,jet]=bar.querySelectorAll('b'),[durability,fuel]=bar.querySelectorAll('i');
  BC.style('exo-status',`
    #exoStatus{color:#a2edff;font:600 13px/16px var(--mc-font);font-variant-numeric:tabular-nums}
    #exoStatus>div{display:flex;justify-content:space-between;gap:8px}
    #exoStatus>div+div{margin-top:4px}
    #exoStatus i{flex:1;height:4px;border-radius:2px;background:#ffffff26;overflow:hidden}
    #exoStatus i:after{content:"";display:block;height:100%;background:currentColor;transform:scaleX(var(--left));transform-origin:left}
    #exoStatus i+i,#exoStatus span+span{color:#f6fbff}
    .touch-playing #exoStatus{font-size:11px}
  `);
  let lastArmor=0,lastJet=-1;
  BC.on('frame',(_dt,now)=>{
    draw(localAvatar,player,now);
    for(const peer of net.players.values())draw(peer.group,peer,now);
    const points=alive?Math.ceil(player.armor||0):0;
    const tenths=Math.ceil((player.jetLeft||0)*10-1e-6);
    const showBar=!!(points||(BC.api.rules?.stats()?.suit&&alive));
    if(points!==lastArmor||bar.hidden!==!showBar){
      if(lastArmor&&!points&&alive&&!BC.flags.matchOver&&!BC.flags.menuOpen&&health>0&&!showBar)toast('机甲已脱落');
      lastArmor=points;
      bar.hidden=!showBar;
      armor.textContent=String(points);
      durability.style.setProperty('--left',Math.max(0,Math.min(1,points/(typeof exoMax==='function'?exoMax(player):EXO.armor))));
    }
    if(showBar&&tenths!==lastJet){
      lastJet=tenths;
      jet.textContent=(tenths/10).toFixed(1)+'秒';
      fuel.style.setProperty('--left',Math.max(0,Math.min(1,tenths/(10*EXO.flight))));
    }
  },83);
})();
