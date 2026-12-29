/* A cyclic four-value spinbutton. Five recycled labels leave a spare on
   either edge during a drag; no long mirrored DOM list or end stops. */
'use strict';
BC.whenReady(()=>{
  const panel=document.querySelector('#prepModes .bcs-map-section');
  if(!panel)return;
  const section=document.createElement('section');
  section.id='roundScale';
  section.innerHTML=`<div><strong>对局倍率</strong><span id="roundGoal"></span></div>
    <div id="scaleDial" role="spinbutton" aria-label="对局倍率" aria-valuemin="1" aria-valuemax="4" tabindex="0"></div>`;
  panel.before(section);
  const dial=section.lastElementChild,goal=section.querySelector('#roundGoal');
  const items=Array.from({length:5},()=>{
    const el=document.createElement('span');
    el.setAttribute('aria-hidden','true');dial.append(el);return el;
  });
  BC.style('round-scale-wheel',`
    #roundScale:not([hidden]){display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:12px}
    #roundScale strong,#roundGoal{display:block;text-shadow:var(--prep-shadow);white-space:nowrap}
    #roundScale strong{font:600 17px/22px var(--mc-font)}
    #roundGoal{font:500 13px/18px var(--mc-font);color:var(--prep-sub);font-variant-numeric:tabular-nums}
    #scaleDial{position:relative;block-size:48px;overflow:clip;cursor:grab;touch-action:pan-y pinch-zoom;
      border-radius:12px;background:var(--prep-glass);user-select:none;-webkit-user-select:none}
    #scaleDial:focus-visible{outline:2px solid white;outline-offset:2px}
    #scaleDial:before{content:"";position:absolute;inset:4px 33.333%;background:#ffffff26;border-radius:8px}
    #scaleDial span{display:grid;place-content:center;position:absolute;inset:0 auto 0 33.333%;width:33.333%;pointer-events:none;
      font:600 17px/22px var(--mc-font);white-space:nowrap;will-change:transform}
    #scaleDial:active{cursor:grabbing}
    #scaleDial[aria-disabled=true]{cursor:default}
    #scaleDial[aria-disabled=true] span:not(.chosen){opacity:.28!important}
    .prep-compact #roundScale:not([hidden]){gap:4px;border-top:1px solid var(--mc-line);block-size:48px}
    .prep-compact #roundScale strong{font-size:var(--prep-caption);line-height:18px}
    .prep-compact #roundGoal{font-size:12px;line-height:16px}
    .prep-compact #scaleDial{background:transparent;block-size:44px}
    .prep-compact #scaleDial span{font-size:var(--prep-display)}
    .prep-compact #prepModes:has(#roundScale:not([hidden])){--wheel-step:28px}
    .prep-compact #prepModes:has(#roundScale:not([hidden])) #bcModeGrid{mask-image:linear-gradient(transparent,black 28% 72%,transparent)}
    .prep-compact #prepModes:has(#roundScale:not([hidden])) #bcModeGrid .bcs-mode-name{font-size:17px}
    @media(max-height:375px){
      .prep-compact #prepModes:has(#roundScale:not([hidden])){--wheel-step:24px}
      .prep-compact #roundScale:not([hidden]){block-size:44px}
      .prep-compact #prepModes:has(#roundScale:not([hidden])) .bcs-map-section{min-block-size:44px}
    }
    @media(max-width:630px){
      .prep-compact #roundScale strong,.prep-compact #roundGoal{font-size:11px}
      .prep-compact #scaleDial span{font-size:15px}
    }
    @media(hover:hover){#scaleDial[aria-disabled=false]:hover::before{background:#ffffff38}}
    @media(min-width:801px) and (min-height:581px) and (max-height:760px){
      #playSetupScreen:not(.prep-compact) #prepModes{gap:8px}
      #playSetupScreen:not(.prep-compact) #bcModeGrid{gap:4px}
      #playSetupScreen:not(.prep-compact) #bcModeGrid .bcs-mode{min-block-size:48px;padding-block:4px;gap:0 8px}
    }
  `);
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const wrap=n=>((n%4)+4)%4+1;
  let position=0,active='',locked=true,drag=null,frame=0,pending=false,base=0,chosen=1,wheelTime=-Infinity;
  function busy(value){
    if(!!BC.flags.choosingScale===value)return;
    BC.flags.choosingScale=value;BC.api.menus?.refresh();
  }
  function paint(){
    const center=Math.round(position),value=wrap(center);
    for(let i=0;i<items.length;i++){
      const el=items[i],shift=i-2,dx=center+shift-position,distance=Math.abs(dx);
      const label=wrap(center+shift)+'倍';
      if(el.textContent!==label)el.textContent=label;
      el.classList.toggle('chosen',!shift);
      el.style.opacity=String(Math.max(0,1-distance*.48));
      el.style.transform=`translateX(${dx*100}%) scale(${reduce.matches?1:1-Math.min(1.5,distance)*.2})`;
    }
    goal.textContent=`目标 ${base*value} 分`;
    dial.setAttribute('aria-valuenow',value);
    dial.setAttribute('aria-valuetext',`${value}倍，${goal.textContent}`);
  }
  function reset(){
    cancelAnimationFrame(frame);frame=0;drag=null;
    position=chosen-1;paint();busy(pending);
  }
  function sync(id,disabled){
    const def=MODES_BY_ID[id];
    if(!def)return;
    const next=def.ladder?1:(BC.flags.roundScale||1),blocked=disabled||BC.api.modes.scaleLocked||!!def.ladder;
    if(active===id&&locked===blocked&&chosen===next)return;
    active=id;chosen=next;locked=blocked;
    section.hidden=!!def.ladder;
    base=def.ladder?def.scoreToWin:def.scoreToWin/next;
    dial.setAttribute('aria-disabled',String(locked));
    dial.tabIndex=locked?-1:0;
    dial.title=locked?(BC.api.modes.scaleLocked?'开局后倍率已锁定':'倍率由房主设置'):'左右滑动或滚动鼠标滚轮';
    reset();
  }
  async function commit(value){
    if(locked||pending||value===chosen||!netCanConfigure()){reset();return}
    pending=true;busy(true);
    try{
      if(netRemoteOwner())await netRequestRoomSetting('scale',value);
      else if(!netSetScale(value))throw Error();
    }catch{toast('倍率未更改，请检查房间状态')}
    finally{pending=false;sync(active,!netCanConfigure());reset()}
  }
  function settle(to){
    cancelAnimationFrame(frame);
    const from=position,start=performance.now(),duration=reduce.matches?0:200;
    const step=now=>{
      const t=duration?Math.min(1,Math.max(0,(now-start)/duration)):1;
      position=from+(to-from)*(1-(1-t)**3);paint();
      if(t<1)frame=requestAnimationFrame(step);
      else{frame=0;commit(wrap(to))}
    };
    busy(true);step(start);
  }
  dial.addEventListener('pointerdown',e=>{
    if(locked||pending||drag||e.button!==0)return;
    cancelAnimationFrame(frame);frame=0;
    const rect=dial.getBoundingClientRect();
    drag={id:e.pointerId,x:e.clientX,at:e.timeStamp,from:position,start:e.clientX,width:rect.width/3,
      tap:Math.floor((e.clientX-rect.left)/(rect.width/3))-1,velocity:0,moved:false};
    if(e.isTrusted)dial.setPointerCapture(e.pointerId);
  });
  dial.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    if(!drag.moved&&Math.abs(e.clientX-drag.start)<4)return;
    drag.moved=true;busy(true);
    drag.velocity=(drag.x-e.clientX)/drag.width/Math.max(8,e.timeStamp-drag.at);
    drag.x=e.clientX;drag.at=e.timeStamp;
    position=drag.from+(drag.start-e.clientX)/drag.width;
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;paint()});
  });
  dial.addEventListener('pointerup',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const d=drag;drag=null;
    const glide=reduce.matches||e.timeStamp-d.at>100?0:Math.max(-2,Math.min(2,d.velocity*110));
    settle(Math.round(position+(d.moved?glide:d.tap)));
  });
  dial.addEventListener('lostpointercapture',()=>{if(drag)reset()});
  dial.addEventListener('pointercancel',()=>{if(drag)reset()});
  dial.addEventListener('wheel',e=>{
    if(locked||pending||drag||e.ctrlKey)return;
    const delta=Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY;
    if(!delta)return;
    e.preventDefault();
    if(e.timeStamp-wheelTime<100)return;
    wheelTime=e.timeStamp;
    settle(Math.round(position)+Math.sign(delta));
  },{passive:false});
  dial.addEventListener('keydown',e=>{
    const to={ArrowLeft:-1,ArrowDown:-1,ArrowUp:1,ArrowRight:1,Home:1-chosen,End:4-chosen}[e.key];
    if(!Number.isInteger(to))return;
    e.stopPropagation();e.preventDefault();
    if(!locked&&!pending&&!drag)settle(Math.round(position)+to);
  });
  BC.api.scaleWheel={sync};
  BC.on('menuScreenChanged',()=>{reset();BC.api.settings?.refresh()});
  sync(BC.api.modes.active,!netCanConfigure());
});
