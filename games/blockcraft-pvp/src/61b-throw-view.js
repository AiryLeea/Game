/* Third slot: personal loadout, hold-to-preview controls and pooled voxel FX. */
'use strict';
(function () {
  const items=BC_THROW.items, slot=BC.api.throwables;
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  BC.style('bc-throw-ui', `
    #throwKit { display:flex; flex-wrap:wrap; align-items:center; gap:10px 16px; margin:0; padding:0; color:var(--mc-ink); font:600 14px/1.4 var(--ui-font); }
    #throwKit label { display:flex; align-items:center; gap:8px; }
    #throwKit select { color:#f5f6f8; background:#1c1f26; border:1px solid rgba(255,255,255,.24); border-radius:8px;
      min-height:44px; padding:6px 10px; font:600 16px/1.2 var(--ui-font); color-scheme:dark; cursor:pointer; }
    #throwKit select:focus-visible { outline:2px solid white; outline-offset:3px; }
    #throwKit small { color:rgba(245,246,248,.8); font-size:13px; font-weight:400; flex:1 1 200px; }
    #throwKit select:disabled { opacity:.65; cursor:default; }
    #throwHint, #throwReadout { position:fixed; left:50%; transform:translateX(-50%); pointer-events:none; z-index:31;
      background:rgba(14,16,20,.78); color:white; border-radius:8px; padding:6px 11px; white-space:nowrap; font:600 13px/1.35 var(--ui-font);
      font-variant-numeric:tabular-nums; }
    #throwReadout { bottom:max(20px,env(safe-area-inset-bottom)); }
    /* Leave the bottom centre to the zoom label while the scope is open. */
    #scopeOverlay.on[data-view="sniper-tube"] ~ #throwReadout {
      left:auto; right:max(24px,env(safe-area-inset-right)); transform:none;
      bottom:calc(max(22px,env(safe-area-inset-bottom)) + 94px);
    }
    #throwHint { bottom:24%; }
    #throwTint { position:fixed; inset:0; pointer-events:none; z-index:24; }
    #throwHint[hidden], #throwReadout[hidden], #throwTint[hidden] { display:none; }
    body.touch-playing #throwHint { bottom:calc(max(8px,env(safe-area-inset-bottom)) + 64px); font-size:12px; }
  `);
  const node=(tag,id,parent=document.body)=>{
    const element=document.createElement(tag);
    element.id=id;parent.appendChild(element);return element;
  };
  const hint=node('div','throwHint'), readout=node('div','throwReadout'), tint=node('div','throwTint');
  hint.hidden=readout.hidden=tint.hidden=true;
  BC.whenReady(()=>{
    const root=node('div','throwKit',document.getElementById('prepOptions'));
    root.setAttribute('role','group');root.setAttribute('aria-label','投掷物配置');
    const title=node('strong','throwTitle',root);title.textContent='投掷物';
    const selects=[0,1].map(i=>{
      const label=node('label','throwLabel'+i,root);label.textContent=i?'备选':'首选';
      const suffix=document.createElement('span');suffix.className='prep-item-label';suffix.textContent='投掷物';label.appendChild(suffix);
      const select=node('select','throwPick'+i,label);
      for (const [id, spec] of Object.entries(items)) select.add(new Option(spec.name,id));
      select.onchange=()=>{slot.choose(i,select.value);refresh();};
      return select;
    });
    const note=node('small','throwNote',root);note.setAttribute('role','status');
    function refresh() {
      const enabled=slot.active(), picks=slot.picks;
      selects.forEach((el,i)=>{el.value=picks[i];el.disabled=!enabled;});
      note.textContent=!enabled?'军备竞赛不使用投掷物。':
        picks.join()!==slot.pair().join()?'已保存，下次复活生效。':
        '各自冷却 15 秒，复活补满。';
    }
    refresh();
    for (const event of ['modeChanged','respawn','menuScreenChanged']) BC.on(event,refresh);
  });

  window.addEventListener('blur',slot.cancel);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)slot.cancel();});
  const text=(el,value)=>{if(el.textContent!==value)el.textContent=value;};
  function hud(now, playing, points) {
    const on=playing && alive && !BC.flags.queued && !BC.flags.matchOver && slot.active();
    const mobile=BC.api.touch?.enabled;
    readout.hidden=!on || mobile;
    hint.hidden=!on || !slot.held;
    if (!on) return;
    const ids=slot.pair(), a=Math.ceil(slot.wait(0,now)/1000), b=Math.ceil(slot.wait(1,now)/1000);
    if (mobile) {
      const button=touchUI.buttons.throw;
      const next=slot.held || ids[slot.nextSlot()], rest=Math.min(a,b);
      const label=rest ? `${rest}秒` : items[next].short + (!a && !b ? ' ⇄' : '');
      text(button.querySelector('span'),label);
      if (button.dataset.kind!==next) {
        button.dataset.kind=next;
        button.querySelector('svg').innerHTML=TOUCH_ICONS[next==='fire'?'fireZone':next];
      }
      const action=rest ? `${rest} 秒后恢复` : !slot.held ? '点按拿出' : !a && !b ? '点按切换' : '另一种冷却中';
      const description=`${items[next].name}，${action}`;
      if (button.getAttribute('aria-label')!==description) button.setAttribute('aria-label',description);
      text(touchUI.fire.querySelector('span'),slot.held?'投掷':'开火');
      text(touchUI.buttons.fireLeft.querySelector('span'),slot.held?'左投掷':'左开火');
    } else {
      text(readout,`3   ${items[ids[0]].short} ${a?a+'秒':'×1'}　${items[ids[1]].short} ${b?b+'秒':'×1'}`);
    }
    if (slot.held) {
      const timerText=points && slot.held==='frag' ? ` · ${((points.length-1)*0.025).toFixed(1)} 秒` : '';
      text(hint,items[slot.held].name+' · '+(points?'松开投掷':mobile?'按住开火预览':'按住左键预览')+timerText);
    }
  }

  const cube=new THREE.BoxGeometry(1,1,1), materials=new Map(), objects=new Map();
  function block(color) {
    if (!materials.has(color)) materials.set(color,new THREE.MeshLambertMaterial({color}));
    return new THREE.Mesh(cube,materials.get(color));
  }
  function prop(kind) {
    const root=new THREE.Group();
    const body=block(items[kind].color), belt=block(0x323941), top=block(0xe6e8e8);
    body.scale.set(.115,.145,.115);belt.scale.set(.126,.039,.126);
    top.scale.set(.06,kind==='fire'?.09:.036,.06);top.position.y=kind==='fire'?.105:.09;
    root.add(body,belt,top);
    return root;
  }
  const heldItems=new Map(), releaseOffsets=new Map();
  const readyPose=new THREE.Vector3(.245,-.165,-.49), grip=new THREE.Vector3(0,-.58,0);
  const rightArm=()=>thirdPerson && localAvatar?.visible && localAvatar.userData.parts.armR;
  function handOffset(origin,out) {
    const arm=rightArm();
    (arm || camera).localToWorld(out.copy(arm ? grip : readyPose));
    return out.set(out.x-origin[0],out.y-origin[1],out.z-origin[2]);
  }
  // Save the hand at release, not when the host's response arrives. Turning
  // after letting go must not pull the flying item back across the screen.
  function captureRelease(kind,origin) {
    releaseOffsets.set(kind,handOffset(origin,new THREE.Vector3()));
  }
  function handWeight(step,trace) {
    const merge=Math.min(24,trace.firstContact);
    return step<merge ? (1-step/merge)**2 : 0;
  }

  // WebGL lines are often limited to one device pixel. A depth-tested strip
  // keeps a light centre and dark edges at a constant width on a phone.
  const trail=new THREE.BufferGeometry(), trace={}, offset=new THREE.Vector3();
  const samples=Array.from({length:121},()=>new THREE.Vector3());
  const coords=new THREE.BufferAttribute(new Float32Array(samples.length*6),3).setUsage(THREE.DynamicDrawUsage);
  const uv=[],indices=[];
  for (let i=0;i<samples.length;i++) {
    const k=i*2;
    uv.push(0,.5,1,.5);
    if (i) indices.push(k-2,k-1,k,k,k-1,k+1);
  }
  trail.setAttribute('position',coords);
  trail.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  trail.setIndex(indices);
  const stripe=new THREE.DataTexture(new Uint8Array([
    3,4,6,255, 255,236,162,255, 255,236,162,255, 3,4,6,255
  ]),4,1);
  stripe.needsUpdate=true;
  const line=new THREE.Mesh(trail,new THREE.MeshBasicMaterial({
    map:stripe,side:THREE.DoubleSide,fog:false,toneMapped:false
  }));
  line.name='throw-guide';
  line.frustumCulled=false;line.visible=false;camera.add(line);
  const dot=block(0xffe6a4);dot.scale.setScalar(.21);dot.visible=false;scene.add(dot);
  function drawGuide(points) {
    handOffset(points[0],offset);
    const last=points.length-1, pixel=2/(gameViewport.height*camera.projectionMatrix.elements[5]);
    for (let i=0;i<=last;i++) {
      samples[i].set(...points[i]).addScaledVector(offset,handWeight(i,trace)).applyMatrix4(camera.matrixWorldInverse);
    }
    let nx=1, ny=0;
    for (let i=0;i<=last;i++) {
      const a=samples[Math.max(0,i-1)], b=samples[Math.min(i+1,last)], p=samples[i];
      const az=Math.max(camera.near,-a.z), bz=Math.max(camera.near,-b.z);
      const dx=b.x/bz-a.x/az, dy=b.y/bz-a.y/az, len=Math.hypot(dx,dy);
      if (len>1e-6) {
        const dir=(ny*dx-nx*dy<0 ? -1 : 1)/len;
        nx=-dy*dir;ny=dx*dir;
      }
      const w=2*pixel*Math.max(camera.near,-p.z);
      coords.setXYZ(i*2,p.x-nx*w,p.y-ny*w,p.z);
      coords.setXYZ(i*2+1,p.x+nx*w,p.y+ny*w,p.z);
    }
    trail.setDrawRange(0,last*6);coords.needsUpdate=true;
    dot.position.set(...points[last]);
    dot.scale.setScalar(Math.max(.21,-samples[last].z*pixel*6));
  }
  const local=new THREE.Object3D();
  // Keep one idle instance per zone type. Overlapping zones still need
  // separate transforms, but the last expiry must not evict the GPU program.
  const spareEffects=new Map();
  function effect(kind) {
    const cached=spareEffects.get(kind);
    if (cached) { spareEffects.delete(kind);return cached; }
    const smoke=kind==='smoke', fire=kind==='fire';
    const mat=new THREE.MeshBasicMaterial({color:smoke?0x929da7:items[kind].color,side:THREE.DoubleSide});
    const count=smoke?27:fire?36:15;
    const mesh=new THREE.InstancedMesh(cube,mat,count);
    mesh.userData.zoneKind=kind;
    mesh.frustumCulled=false;
    for (let i=0;i<count;i++) {
      if (smoke) {
        const x=i%3-1, y=Math.floor(i/3)%3-1, z=Math.floor(i/9)-1;
        const size=2.9-0.37*(x*x+y*y+z*z);
        local.position.set(x*2.02,1.25+y*1.8,z*2.02);
        local.scale.setScalar(size);
        mesh.setColorAt(i,new THREE.Color().setScalar(.68+(i*7%13)*.026));
      } else {
        const angle=i*2.4, dist=Math.sqrt(i/count)*items[kind].radius;
        const h=fire?.2+(i*13%9)*.08:.22;
        local.position.set(Math.sin(angle)*dist,fire?h*.5:0.3+(i%6)*.3,Math.cos(angle)*dist);
        local.scale.set(fire?.77:.24,h,fire?.77:.24);
        mesh.setColorAt(i,new THREE.Color(1,.44+.5*(i%3)/2,.2));
      }
      local.updateMatrix();mesh.setMatrixAt(i,local.matrix);
    }
    if (fire) {
      const radius=items.fire.radius;
      const edge=new THREE.Mesh(new THREE.RingGeometry(radius-.18,radius,48),mat);
      edge.rotation.x=-Math.PI/2;edge.position.y=.035;mesh.add(edge);
    }
    return mesh;
  }
  function remove(key,object) {
    scene.remove(object);objects.delete(key);
    if (object.isInstancedMesh) {
      const kind=object.userData.zoneKind;
      if (!spareEffects.has(kind)) { spareEffects.set(kind,object);return; }
      for (const child of object.children) child.geometry.dispose();
      object.material.dispose();object.dispose();
    }
  }
  BC.on('renderWarmup',group=>{
    for (const kind of Object.keys(items)) {
      const mesh=effect(kind);
      spareEffects.set(kind,mesh);
      group.add(mesh);
    }
  });
  function clear() {
    for (const [key,object] of objects) remove(key,object);
    releaseOffsets.clear();
    for (const obj of heldItems.values()) obj.visible=false;
    line.visible=dot.visible=false;hint.hidden=tint.hidden=true;
  }
  function draw(dt,now,playing) {
    const points=slot.preview(trace);
    hud(now,playing,points);
    for (const [kind,obj] of heldItems) obj.visible=!!playing && slot.held===kind;
    if (playing && slot.held) {
      if (!heldItems.has(slot.held)) {
        const rig=new THREE.Group(), item=prop(slot.held);
        const hand=block(0x3a3532);hand.scale.set(.14,.12,.15);hand.position.set(.026,-.09,.036);
        const sleeve=block(0x242830);sleeve.scale.set(.145,1,.18);
        item.add(hand);rig.add(item,sleeve);
        rig.userData={item,hand,sleeve};heldItems.set(slot.held,rig);
      }
      const rig=heldItems.get(slot.held), arm=rightArm();
      const {item:obj,hand,sleeve}=rig.userData;
      const parent=arm || camera;
      if (rig.parent!==parent) {
        parent.add(rig);
        (arm ? obj : rig).add(sleeve);
      }
      obj.position.copy(arm ? grip : readyPose);
      if (!arm && !points) obj.position.y-=.05;
      obj.rotation.z=points?-.24:-.08;
      if (arm) {
        sleeve.scale.y=.2;sleeve.position.set(.065,-.21,.114);sleeve.quaternion.identity();
      } else combatViewSleeve(obj,sleeve,hand,false);
    }
    line.visible=dot.visible=!!points && !!playing;
    if (line.visible) drawGuide(points);
    for (const [key,obj] of objects) {
      if (!(obj.isInstancedMesh?slot.zones:slot.flights).has(key)) remove(key,obj);
    }
    for (const [key,f] of slot.flights) {
      let obj=objects.get(key);
      if (!obj) {
        const {kind,owner,replay}=f.event;
        obj=prop(kind);
        if (!replay && owner===(net.mode ? net.id : 'local')) {
          obj.userData.hand=releaseOffsets.get(kind);
          releaseOffsets.delete(kind);
        }
        obj.scale.setScalar(1.8);objects.set(key,obj);scene.add(obj);
      }
      const step=Math.min(f.points.length-1,Math.max(0,(now-f.start)/25));
      const i=Math.floor(step), a=f.points[i], b=f.points[i+1]||a;
      obj.position.set(...a).lerp(local.position.set(...b),step-i);
      if (obj.userData.hand) {
        const weight=handWeight(step,f);
        obj.position.addScaledVector(obj.userData.hand,weight);
        obj.scale.setScalar(1.8-.8*weight);
      }
      obj.rotation.x=step*.18;
    }
    let inside=false;
    for(const [key,z] of slot.zones) {
      const age=Math.max(0,now-z.start);
      if (z.kind==='flash' && age>260) {
        if (objects.has(key)) remove(key,objects.get(key));
        continue;
      }
      let obj=objects.get(key);
      if (!obj) { obj=effect(z.kind);objects.set(key,obj);scene.add(obj);obj.position.set(...z.pos); }
      const smoke=z.kind==='smoke', fire=z.kind==='fire';
      if (smoke) {
        const p=camera.position;
        inside ||= BC_THROW.obscures(z.pos,p.x,p.y,p.z,p.x,p.y,p.z);
      }
      const scale=smoke||fire ? 1 : Math.min(1,age/210+.05);
      obj.scale.set(scale,fire&&!reduced.matches?1+.14*Math.sin(age/115):scale,scale);
    }
    const flash=slot.blind;
    tint.hidden=!playing || (!inside && !flash);
    if (!tint.hidden) {
      tint.style.background=inside?'#89959e':reduced.matches?'#a4abb0':'#f4f2e7';
      tint.style.opacity=String(inside?.96:Math.min(.91,flash*2.6,(1-flash)*14));
    }
  }
  const hidden=[];
  BC.on('preRender',()=>{
    if (!slot.zones.size && !slot.blind) return;
    const p=camera.position;
    for(const r of net.players.values()) {
      const q=r.group?.position;
      if(q && r.group.visible && slot.obscured(p.x,p.y,p.z,q.x,q.y+1.2,q.z)) {
        r.group.visible=false;hidden.push(r.group);
      }
    }
  },-5);
  BC.on('postRender',()=>{for(const g of hidden)g.visible=true;hidden.length=0;},5);
  BC.on('frame',draw,80);
  BC.api.throwView={clear,captureRelease};
})();
