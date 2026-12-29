// Drop-local world effects. Time is in seconds relative to impact, distance in blocks.
// The caller owns the model. All buffers, masks and instance pools are allocated once.
const AirdropFX = (() => {
  const clamp = x=>Math.min(1,Math.max(0,x));
  function random(seed) {
    let word=seed;
    return ()=>((word=(Math.imul(word,1664525)+1013904223)>>>0)/4294967296);
  }
  function mask(T,size,paint) {
    const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
    paint(canvas.getContext('2d'),size);
    const tex=new T.CanvasTexture(canvas);
    tex.colorSpace=T.SRGBColorSpace;tex.magFilter=T.NearestFilter;
    return tex;
  }
  function fractures(c,level) {
    // Each successive mask retains all prior branches; pixel edges match the terrain.
    const rand=random(713), lines=[];
    function limb(x,y,heading,len,birth,depth) {
      for(let i=0;i<len;i++) {
        heading+=(rand()-.5)*.98;
        const dx=Math.cos(heading),dy=Math.sin(heading);
        x+=dx*1.33; y+=dy*1.33;
        const when=birth+i/len*(depth?2.6:4.4);
        if(x<0||x>95||y<0||y>95) break;
        if(when<=level)lines.push([Math.floor(x),Math.floor(y),depth?1:level>5?3:2]);
        if(!depth&&i%10===5)limb(x,y,heading+(rand()>.5?1:-1)*.97,11+rand()*16,when+.9,1);
      }
    }
    for(let i=0;i<7;i++)limb(46,45,.23+i*.91,58,1+i*.41,0);
    for(let i=0;i<3;i++)limb(18,73,i*2.1,36,4.6+i*.5,0);
    for (const [offset,color] of [[1,'#fff5d582'],[0,'#0b0b11f2']]){
      c.fillStyle=color;for(const [x,y,w] of lines)c.fillRect(x+offset,y+offset,w,w);
    }
  }
  function create(T) {
    const root=new T.Group();root.name='airdrop-fx';
    const unit=new T.PlaneGeometry(1,1), cube=new T.BoxGeometry(1,1,1);
    const maps=[],materials=[];
    const contact=mask(T,96,c=>{
      for(let i=0;i<12;i++){
        c.fillStyle='#f6fff4';c.globalAlpha=.089;c.fillRect(i,i,96-i*2,96-i*2);
      }
    });
    const shadow=new T.Mesh(unit,new T.MeshBasicMaterial({map:contact,color:0x121a12,transparent:true,depthWrite:false}));
    root.add(shadow);maps.push(contact);materials.push(shadow.material);
    shadow.rotation.x=-Math.PI/2;shadow.position.set(.036,.009,-.047);
    shadow.scale.setScalar(2.34);
    const cracked=new T.Group();root.add(cracked);
    const damageMaps=Array.from({length:8},(_,i)=>mask(T,96,c=>fractures(c,i+1)));
    maps.push(...damageMaps);
    const skin=new T.MeshBasicMaterial({map:damageMaps[0],transparent:true,alphaTest:.12,depthWrite:false});
    materials.push(skin);
    for(let i=0;i<5;i++){
      const f=new T.Mesh(unit,skin);f.scale.setScalar(2);cracked.add(f);
      if(i===4){f.rotation.x=-Math.PI/2;f.position.y=2.005}
      else {
        f.rotation.y=i*Math.PI/2;
        f.position.set(1.004*Math.sin(f.rotation.y),1,1.004*Math.cos(f.rotation.y));
      }
    }
    const stamp=new T.Object3D(),color=new T.Color();
    const rand=random(647);
    const seeds=Array.from({length:100},()=>[rand(),rand(),rand(),rand(),rand()]);
    function pool(n,alpha) {
      const mat=new T.MeshBasicMaterial({transparent:alpha<1,opacity:alpha,depthWrite:alpha===1});
      const inst=new T.InstancedMesh(cube,mat,n);
      inst.frustumCulled=false;inst.instanceMatrix.setUsage(T.DynamicDrawUsage);
      inst.setColorAt(0,color);inst.instanceColor.setUsage(T.DynamicDrawUsage);
      root.add(inst);materials.push(mat);
      return inst;
    }
    const chips=pool(68,1), smoke=pool(30,.28), motes=pool(31,.93);
    function put(obj,c,x,y,z,w,h,d,a=0,b=0) {
      stamp.position.set(x,y,z);stamp.scale.set(w,h,d);
      stamp.rotation.set(b,a,b*.32);stamp.updateMatrix();
      obj.setMatrixAt(obj.count,stamp.matrix);obj.setColorAt(obj.count++,color.setHex(c));
    }
    const pools=[chips,smoke,motes];
    const soil=[0xa1b353,0xd6c992,0x74523a,0x57782b,0xae833f];
    const metal=[0x424c55,0xffb523,0xffdc6e,0x242a33,0xfff4b5];
    function update(dt,stage=0,brokenAt=Infinity,reduced=false) {
      root.visible=dt>=0;
      if(dt<0) {
        const falling=clamp((dt+.87)/.87);
        return 7.6*(1-falling*falling);
      }
      const broken=dt>=brokenAt, age=dt-brokenAt;
      const clock=reduced?.62:dt;
      for(const p of pools)p.count=0;
      shadow.visible=age<.23;
      shadow.material.opacity=.93*(1-clamp(age/.23));
      cracked.visible=stage>0&&!broken;
      if(cracked.visible)skin.map=damageMaps[Math.min(7,stage-1)];
      if(!broken||age<1.25){
        for(let i=0;i<28;i++) {
          const [a,b,c,d]=seeds[i],u=(clock*.41+i/28)%1;
          if(u*2.44>dt||u*2.44<age)continue;
          const s=(.17+c*.24+u*.59)*(1-clamp(age/.98))*(1-clamp((u-.75)*4));
          if(s<.025)continue;
          const drift=(.6+u*.26)*u;
          put(smoke,i%3===0?0xff7a0c:i%3===1?0xffb51f:0xffd455,
            (a-.5)*(.24+u*1.02)+drift,2.05+u*3.23,(b-.5)*(.24+u),
            s,s*.88,s,d*.86,.07);
        }
        for(let i=0;i<28;i++){
          const [a,b,c,d,e]=seeds[i+31],u=(clock*.63+i/28)%1;
          if(u*1.59>dt||u*1.59<age)continue;
          const size=.02+.04*e;
          put(motes,c<.5?0xffdb5d:0xfff7d2,(a-.5)*(1+u)+u*.63,2+u*2.77,(b-.5)*1.13,
            size,.051+d*.063,size,d);
        }
      }
      const tau=broken?age:dt;
      if(tau>=0&&tau<1.08&&!reduced) {
        for(let i=0;i<(broken?66:46);i++){
          const [a,b,c,d,e]=seeds[i],u=tau/(.47+b*.59);
          if(u>1)continue;
          const ang=a*6.283,r=(broken?.23:1.02)+u*(1.21+1.34*c);
          const h=(broken?1.69*e+.16:.03)*(1-u)+4*u*(1-u)*(.18+d*(broken?1.2:.67));
          const s=(.045+e*(broken?.19:.096))*(1-u*u);
          put(chips,(broken?metal:soil)[i%5],Math.sin(ang)*r,h,Math.cos(ang)*r,s,s*.74,s*1.1,ang+u*4,u*5);
        }
      }
      for(const p of pools){
        p.visible=p.count>0;
        if(p.visible){p.instanceMatrix.needsUpdate=true;p.instanceColor.needsUpdate=true}
      }
      return 0;
    }
    function dispose(){
      for(const obj of [...maps,...materials,...pools,cube,unit])obj.dispose();
      root.removeFromParent();
    }
    return {root,update,dispose};
  }

  // Short original cues. This also generates the 24 kHz mono WAVs in the art pack.
  function cue(type,rate=24000) {
    const rand=random(379), length={tick:.18,danger:.39,land:.84,break:.45,tianfa:.94,jufeng:.93,rpg:.93,
      launch:.47,flyby:.24,blast:.74}[type];
    const data=new Float32Array(Math.round(length*rate)), tau=2*Math.PI;
    let smooth=0;
    for(let i=0;i<data.length;i++){
      const t=i/rate, noise=rand()*2-1;
      smooth+=.125*(noise-smooth);
      function tone(freq,decrease,delay=0,chirp=0){
        const x=t-delay;
        return x<0?0:Math.sin(tau*(freq*x+chirp*(1-Math.exp(-x*28))))*Math.exp(-x*decrease)*Math.min(1,x*550);
      }
      let amp=0;
      if(type==='land')amp=.42*tone(53,7,0,4)+.22*tone(103,12,.022,.4)+.69*smooth*Math.exp(-t*4)+.15*noise*Math.exp(-t*29)+.08*tone(268,18,.049);
      if(type==='break')amp=.31*tone(110,14,0,5)+.44*noise*Math.exp(-t*19)+.12*tone(1165,26,.028)+.22*smooth*Math.exp(-t*7);
      if(type==='tick')amp=.095*tone(830,24)+.045*tone(1245,31);
      if(type==='danger')amp=.14*(tone(622,17)+tone(622,17,.16))+.053*tone(1244,21);
      if(type==='tianfa')amp=.14*tone(554,5)+.12*tone(831,5,.071)+.093*tone(1108,5.1,.14)+.05*tone(1662,6,.181);
      if(type==='jufeng')amp=.21*tone(147,5,0,1.8)+.16*tone(220,5,.085)+.09*tone(440,4,.162)+.25*smooth*Math.exp(-t*5);
      if(type==='rpg')amp=.21*tone(123,5,0,2)+.14*tone(370,6,.065)+.11*tone(740,5,.13)+.09*tone(988,6,.18);
      if(type==='launch')amp=.43*tone(77,9,0,5)+.82*smooth*Math.exp(-t*6)+.12*noise*Math.exp(-t*24);
      if(type==='flyby')amp=(smooth*.7+.16*tone(315,5,0,12))*Math.sin(Math.PI*t/length);
      if(type==='blast')amp=.48*tone(52,6,0,5)+1.36*smooth*Math.exp(-t*5)+.21*noise*Math.exp(-t*18)+.18*tone(96,8,.09);
      data[i]=Math.max(-1,Math.min(1,amp))*clamp((length-t)*44);
    }
    return data;
  }
  return {create,cue};
})();
if(typeof module==='object'&&module.exports)module.exports=AirdropFX;
