/* One instanced draw for projectiles, violet exhaust and square impact rings. */
'use strict';
(function(){
  const rockets=BC.api.rockets;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const unit=new THREE.Object3D(),color=new THREE.Color(),axis=new THREE.Vector3(0,0,1);
  const p=new THREE.Vector3(),side=new THREE.Vector3(),direction=new THREE.Quaternion();
  const bursts=[],pool=[],limit=64*10+32*22;
  let batch=null,flyAt=-Infinity;
  function ensure(){
    if(batch)return batch;
    batch=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),
      new THREE.MeshBasicMaterial({toneMapped:false}),limit);
    batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    batch.name='pojun-trails';batch.userData.noShadow=true;
    batch.frustumCulled=false;batch.count=0;
    batch.setColorAt(0,color.set(0xffffff));
    batch.instanceColor.setUsage(THREE.DynamicDrawUsage);
    return batch;
  }
  function put(pos,x,y,z,tint,rotation){
    if(batch.count>=limit)return;
    unit.position.copy(pos);
    if(rotation)unit.quaternion.copy(rotation);else unit.quaternion.identity();
    unit.scale.set(x,y,z);unit.updateMatrix();
    batch.setMatrixAt(batch.count,unit.matrix);
    batch.setColorAt(batch.count++,color.set(tint));
  }
  BC.on('renderWarmup',group=>group.add(ensure()));
  BC.on('rocketBurst',position=>{
    const b=bursts.length>=32?bursts.shift():pool.pop()||{p:new THREE.Vector3()};
    b.p.set(...position);b.at=performance.now();
    bursts.push(b);
    BC.emit('sfx',{kind:'blast',position:b.p.clone()});
  });
  BC.on('rocketsClear',()=>{
    pool.push(...bursts);bursts.length=0;
    if(batch)batch.visible=false;
  });
  function trail(f,at){
    if(f.hidden)return;
    const dist=f.p.distanceToSquared(camera.position);
    if(!f.passed && f.owner!==BC.api.airdrop.here() && dist<144){
      f.passed=true;
      if(at-flyAt>120){flyAt=at;BC.emit('sfx',{kind:'flyby',position:f.p.clone()})}
    }
    if(dist<.45)return;
    direction.setFromUnitVectors(axis,f.dir);
    put(f.p,.15,.15,.35,0x8b59dd,direction);
    put(p.copy(f.p).addScaledVector(f.dir,.20),.115,.115,.12,0xfffaff,direction);
    const n=reduced.matches||dist>3600?3:8;
    for(let i=0;i<n;i++){
      const back=.23+i*.22;
      if(back>=f.distance)break;
      p.copy(f.p).addScaledVector(f.dir,-back);
      if(p.distanceToSquared(camera.position)<.45)continue;
      const s=.12*(1-i/n);
      put(p,s,s,.15,i<2?0xf5e7ff:i<5?0xd29cff:0x8d57ea,direction);
    }
  }
  function burst(b,t,near){
    const radius=reduced.matches ? 1.2 : .25+2.7*(1-(1-t)**3),line=.12*(1-t)+.01;
    const tint=t<.17?0xfff5ff:t<.5?0xd4a6ff:0xa56cff;
    for(const s of [-1,1]){
      const offset=radius*s;
      put(p.copy(b.p).add(side.set(offset,0,0)),line,line,radius*2,tint);
      put(p.copy(b.p).add(side.set(0,0,offset)),radius*2,line,line,tint);
      put(p.copy(b.p).add(side.set(offset,0,0)),line,radius*2,line,tint);
      put(p.copy(b.p).add(side.set(0,offset,0)),radius*2,line,line,tint);
      put(p.copy(b.p).add(side.set(0,0,offset)),line,radius*2,line,tint);
      put(p.copy(b.p).add(side.set(0,offset,0)),line,line,radius*2,tint);
    }
    if(!near || reduced.matches)return;
    for(let i=0;i<10;i++){
      const a=i*2.4,s=.16*(1-t);
      p.copy(b.p).add(side.set(Math.sin(a)*t*3,t*(i%4+2)-4*t*t,Math.cos(a)*t*3));
      put(p,s,s,s,i%3?0xaa78f2:0xeedaff);
    }
  }
  BC.on('frame',()=>{
    if(!rockets.flights.size && !bursts.length){if(batch)batch.visible=false;return}
    const at=performance.now(),obj=ensure();
    if(obj.parent!==scene)scene.add(obj);
    obj.count=0;
    for(const f of rockets.flights.values())trail(f,at);
    for(let i=bursts.length-1;i>=0;i--){
      const b=bursts[i],t=(at-b.at)/(reduced.matches?160:340);
      if(t>=1){bursts.splice(i,1);pool.push(b);continue}
      burst(b,t,bursts.length-i<=6 && b.p.distanceToSquared(camera.position)<40*40);
    }
    obj.visible=obj.count>0;
    if(obj.visible){
      for(const attribute of [obj.instanceMatrix,obj.instanceColor]){
        attribute.clearUpdateRanges?.();
        attribute.addUpdateRange?.(0,obj.count*attribute.itemSize);
        attribute.needsUpdate=true;
      }
    }
  },87);
})();
