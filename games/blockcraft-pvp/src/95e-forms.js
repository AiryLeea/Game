/* The physics root stays upright; only its articulated joints crawl. */
'use strict';
function rolePoseCrawl(root,t,swing) {
  if(!t)return;
  const p=root.userData.parts;
  const blend=(part,y,z,x)=>{
    part.position.y+=(y-part.position.y)*t;
    part.position.z+=(z-part.position.z)*t;
    part.rotation.x+=(x-part.rotation.x)*t;
  };
  blend(p.torso,.22,.3,-1.50);
  blend(p.head,.14,-.49,p.head.rotation.x*.3-.14);
  // Moving the shoulders in opposite directions after posing the launcher
  // would slide the round out of the hand during a crawl.
  const gun=root.userData.gun,braced=gun?.visible && gun.userData.weaponId==='rpg';
  for(const side of ['L','R']){
    const reach=swing*(side==='L'?1:-1);
    blend(p['leg'+side],.22,.3,-1.51+.14*reach);
    p['knee'+side].rotation.x+=(-.13-.21*reach-p['knee'+side].rotation.x)*t;
    p['ankle'+side].rotation.x*=1-t;
    const arm=p['arm'+side];
    arm.position.y+=(.28-arm.position.y)*t;
    arm.position.z+=(-.24+(braced?0:.13*reach)-arm.position.z)*t;
  }
}

const roleTiles=[...BLOCK_IDS,WATER];
const roleTileNames=['','草方块','泥土','石头','沙子','原木','树叶','木板','圆石','红砖','水','玻璃','石砖','苔石砖','雪','砂砾','砂岩','金矿石','金块','钻石矿石','钻石块','泥砖','仙人掌'];
function roleScrollTile(delta){
  if(player.form!==FORM_BLOCK||roleQueued===ROLE_RELEASE)return;
  const current=roleQueued>ROLE_TILE?roleQueued-ROLE_TILE:player.tile;
  const i=roleTiles.indexOf(current),n=roleTiles.length;
  roleQueued=ROLE_TILE+roleTiles[((i+delta)%n+n)%n];
}

(()=>{
  const geometry=new Map(),material=new THREE.MeshLambertMaterial({map:atlasTexture,alphaTest:.22});
  function meshFor(tile){
    if(geometry.has(tile))return geometry.get(tile);
    const box=new THREE.BoxGeometry(1,1,1),uv=box.attributes.uv;
    const def=BLOCK_DEFS[tile]||BLOCK_DEFS[GRASS];
    // World meshing maps both horizontal faces along +Z. BoxGeometry mirrors
    // the top; the fallback JS mesher also mirrors the two X faces relative
    // to the greedy WASM mesh. Match the active path in block coordinates.
    const greedy=typeof BC_WASM!=='undefined' && BC_WASM.ready;
    for(let i=0;i<24;i++){
      const face=i>>2,rect=TILE_UV[face===2?def.top:face===3?def.bottom:def.side];
      const u=face<2&&!greedy ? 1-uv.getX(i) : uv.getX(i);
      const v=face===2 ? 1-uv.getY(i) : uv.getY(i);
      uv.setXY(i,u?rect.u1:rect.u0,v?rect.v1:rect.v0);
    }
    geometry.set(tile,box);
    return box;
  }
  // Reuse the joint hull. Sample a small patch behind the visible silhouette
  // on the GPU; no full-screen render target or second scene pass.
  const air=characterOutlineTeamMaterials.air=[
    characterOutlineMaterial('air-edge',0xb1edff,2.2),characterOutlineMaterial('air-inner',0x345068,.4)
  ];
  const glass=air[0],size=new THREE.Vector2(),corner=new THREE.Vector2(),center=new THREE.Vector3();
  const region=new THREE.Vector4(),patch=new THREE.FramebufferTexture(256,320);
  let sampledFrame=-1,copies=0;
  glass.transparent=air[1].transparent=true;
  air[1].fragmentShader=air[1].fragmentShader.replace('vec4(outlineColor, 1.0)','vec4(outlineColor, .08)');
  glass.uniforms.airScene={value:patch};
  glass.uniforms.region={value:region};
  glass.uniforms.wave={value:0};
  glass.fragmentShader=`
    uniform sampler2D airScene;
    uniform vec4 region;
    uniform float wave;
    void main(){
      vec2 uv=(gl_FragCoord.xy-region.xy)*region.zw;
      vec2 d=abs(uv-.5);
      float mask=step(.0001,region.z)*(1.-smoothstep(.43,.49,max(d.x,d.y)));
      vec2 offset=vec2(sin(gl_FragCoord.y*.085+wave),cos(gl_FragCoord.x*.064-wave))*.012;
      vec3 image=texture2D(airScene,clamp(uv+offset,.005,.995)).rgb;
      gl_FragColor=vec4(mix(vec3(.7,.91,1.),image+vec3(.03,.06,.08),mask),.14+.49*mask);
    }`;
  glass.userData.sampleAir=(renderer,camera,root)=>{
    region.set(0,0,0,0);
    if(renderer.getRenderTarget())return;
    const frame=renderer.info.render.frame;
    if(frame!==sampledFrame){sampledFrame=frame;copies=0}
    if(copies>=2)return;
    renderer.getDrawingBufferSize(size);
    if(size.x<256||size.y<320)return;
    center.copy(root.position);center.y+=.95;center.project(camera);
    if(Math.abs(center.x)>1.3||Math.abs(center.y)>1.4||Math.abs(center.z)>1)return;
    corner.set(Math.min(size.x-256,Math.max(0,Math.round((center.x+1)*size.x*.5-128))),
      Math.min(size.y-320,Math.max(0,Math.round((center.y+1)*size.y*.5-160))));
    renderer.copyFramebufferToTexture(corner,patch);
    region.set(corner.x,corner.y,1/256,1/320);
    glass.uniforms.wave.value=(performance.now()%60000)*.005;
    copies++;
  };
  function present(root,b,ally,sight){
    const u=root.userData;
    if(!b.form&&!u.disguise)return;
    const hidden=!!b.form&&!sight;
    const showCube=hidden&&b.form===FORM_BLOCK;
    const showAir=hidden&&b.form===FORM_AIR&&ally;
    if(hidden!==!!u.disguise){
      u.disguise=hidden;
      const p=u.parts;
      p.head.visible=p.torso.visible=p.armL.visible=p.armR.visible=p.legL.visible=p.legR.visible=!hidden;
    }
    if(showCube){
      if(!u.cube){
        const cube=u.cube=new THREE.Mesh(meshFor(b.tile),material);
        cube.position.y=.5;root.add(cube);
      }
      u.cube.geometry=meshFor(b.tile);
      u.cube.rotation.y=-root.rotation.y;
    }
    if(u.cube)u.cube.visible=showCube;
    if(u.outline)for(const mesh of u.outline.meshes)mesh.visible=!hidden||showAir;
    if(showAir)setCharacterOutlineTeam(root,'air');
    if(u.tag&&b.form&&!ally)u.tag.visible=false;
    if(b.form&&u.gun)u.gun.visible=false;
    if(b.form&&b.shieldMesh)b.shieldMesh.visible=false;
  }
  BC.api.forms={present,placePicker};

  const picker=document.createElement('div');
  picker.id='mimicWheel';
  picker.setAttribute('role','group');picker.setAttribute('aria-label','拟态材质');
  picker.hidden=true;
  const buttons=[];
  for(let step=-2;step<=2;step++){
    const btn=document.createElement('button');
    btn.type='button';
    const thumb=document.createElement('canvas');thumb.width=thumb.height=16;
    thumb.setAttribute('aria-hidden','true');
    const name=document.createElement('span');
    btn.append(thumb,name);
    btn.onclick=()=>{if(!dragged&&step)roleScrollTile(step);dragged=false};
    buttons.push({btn,name,ctx:thumb.getContext('2d'),step});
    picker.append(btn);
  }
  document.body.append(picker);
  BC.style('mimic-forms',`
    #mimicWheel:not([hidden]){position:fixed;z-index:45;top:53%;right:max(12px,env(safe-area-inset-right));transform:translateY(-50%);
      display:grid;padding:4px;border-radius:14px;gap:2px;background:var(--mc-bg);border:1px solid var(--mc-line);
      touch-action:pan-x;user-select:none;-webkit-user-select:none}
    #mimicWheel button{box-sizing:border-box;display:flex;align-items:center;gap:10px;min-inline-size:132px;min-block-size:52px;
      padding:0 10px;background:transparent;border:0;border-radius:10px;color:var(--mc-ink);font:600 16px var(--mc-font);
      white-space:nowrap;touch-action:pan-x}
    #mimicWheel canvas{image-rendering:pixelated;width:32px;height:32px;border-radius:4px;flex:none}
    #mimicWheel button[aria-pressed=true]{color:var(--mc-cta-ink);background:var(--mc-cta-bg)}
    #mimicWheel button:focus-visible{outline:2px solid currentColor;outline-offset:-3px}
    #mimicWheel button>*{pointer-events:none}
    .touch-playing #mimicWheel button{min-inline-size:116px;min-block-size:48px;padding-inline:8px;gap:8px;font-size:15px}
    .touch-playing #mimicWheel canvas{width:30px;height:30px}
    @media(max-height:500px){#mimicWheel button:is(:first-child,:last-child){display:none}}
    .touch-playing #mimicWheel[data-tight]{padding:0;gap:0;border:0;border-radius:10px}
    .touch-playing #mimicWheel[data-tight] button{min-block-size:44px}
    .touch-playing #mimicWheel[data-tight] button:is(:first-child,:last-child){display:none}
    body.in-form #crosshair,body.in-form #touchControls .tc-top .tc-view,body.in-form #scopeOverlay{display:none!important}
    body.in-form #touchControls .tc-btn[data-action=view]{display:none!important}
  `);
  let finger=null,y=0,dragged=false,lastTile=0,lastForm=0;
  // A tap also generates compatibility mouse events on mobile. Do not let
  // those events reach the global primary-action / release handler.
  for(const type of ['mousedown','mouseup'])picker.addEventListener(type,e=>e.stopPropagation());
  // Only on entry / layout changes. Fit around the user's active controls;
  // hiding or moving the jump key here would break muscle memory.
  function placePicker(){
    if(picker.hidden)return;
    if(!touchState.playing||!touchUI.root){
      picker.style.left=picker.style.right=picker.style.top='';
      return;
    }
    const inset=touchSafeInsets();
    const rects=Array.from(document.querySelectorAll('#touchControls .tc-btn.show,#touchControls .tc-top,#hudScore,#uiHud .hud-weapon'),
      e=>e.getBoundingClientRect()).filter(r=>r.width&&r.height);
    picker.removeAttribute('data-tight');
    if(!fitPicker(inset,rects,5,true)){
      picker.setAttribute('data-tight','');
      if(!fitPicker(inset,rects,3,true))fitPicker(inset,rects,3,false);
    }
  }
  function fitPicker(inset,rects,gap,rightOnly){
    const w=picker.offsetWidth,h=picker.offsetHeight;
    const right=gameViewport.width-inset.r-w-8;
    const top=gameViewport.top+inset.t+6,bottom=gameViewport.top+gameViewport.height-inset.b-h-6;
    const center=gameViewport.top+gameViewport.height*.53-h/2;
    // Check actual control edges rather than a coarse grid: on a short
    // screen a valid gap can be only a couple of pixels wider than the wheel.
    const xs=[right],ys=[top,bottom,Math.min(bottom,Math.max(top,center))];
    for(const r of rects){xs.push(r.left-w-gap,r.right+gap);ys.push(r.top-h-gap,r.bottom+gap)}
    let best=Infinity,left=right,base=top;
    for(const x of xs){
      if(x<inset.l+6||x>right||rightOnly&&x<gameViewport.width*.51)continue;
      for(const y of ys){
        if(y<top||y>bottom)continue;
        const cost=right-x+Math.abs(y-center)*.65;
        if(cost>=best || rects.some(r=>r.right+gap>x&&r.left-gap<x+w&&r.bottom+gap>y&&r.top-gap<y+h))continue;
        best=cost;left=x;base=y;
      }
    }
    if(best===Infinity && rightOnly)return false;
    picker.style.left=left+'px';picker.style.right='auto';picker.style.top=(base+h/2)+'px';
    return best!==Infinity;
  }
  picker.addEventListener('pointerdown',e=>{
    if(finger!==null)return;
    finger=e.pointerId;y=e.clientY;dragged=false;
  });
  picker.addEventListener('pointermove',e=>{
    if(e.pointerId!==finger)return;
    const step=Math.trunc((y-e.clientY)/30);
    if(step){dragged=true;roleScrollTile(step);y-=30*step}
  });
  for(const event of ['pointerup','pointercancel'])window.addEventListener(event,e=>{
    if(e.pointerId===finger)finger=null;
  });
  BC.on('postPlayer',()=>{
    if(lastForm!==player.form){
      lastForm=player.form;
      document.body.classList.toggle('in-form',!!lastForm);
      if(lastForm){
        keys.KeyC=false;
        BC.api.throwables?.cancel();
        combatReleaseGun();
      }
      if(touchState.enabled)touchRefreshButtons(true);
    }
    const show=player.form===FORM_BLOCK&&alive&&BC.flags.playing&&!BC.flags.menuOpen&&!scoreboard.visible;
    if(picker.hidden===show){picker.hidden=!show;if(show)placePicker()}
    if(!show){finger=null;return}
    if(lastTile===player.tile)return;
    lastTile=player.tile;
    const n=roleTiles.length,i=roleTiles.indexOf(lastTile);
    for(const {btn,name,ctx,step} of buttons){
      const id=roleTiles[(i+step+n)%n],tile=BLOCK_DEFS[id].side;
      ctx.clearRect(0,0,16,16);
      ctx.drawImage(tileCanvas,(tile%ATLAS_COLS)*16,Math.floor(tile/ATLAS_COLS)*16,16,16,0,0,16,16);
      name.textContent=roleTileNames[id];btn.setAttribute('aria-pressed',step===0);
    }
  });
})();
