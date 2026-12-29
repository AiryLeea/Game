'use strict';
const {run,pair,wait,stats,linked}=require('./online.cjs');
const {place,award,setField,ready,report,both,handoff}=require('./arena.cjs');
const A=require('node:assert/strict');
async function flight(browser){
  const [h,g]=await pair(browser),ps=[h,g];
  const spot=await setField(h,g);
  const lane=await h.evaluate(()=>{
    // Pick a distant, naturally generated canopy, shoot a diagonal from a
    // real walkable surface, and let the projectile span a leadership change.
    for(let x=16;x<WORLD-16;x+=4)for(let z=16;z<WORLD-16;z+=4){
      const y=terrainHeight(x,z)+1;
      if(getBlock(x,y,z)||getBlock(x,y+1,z)||!bmSolidAt(x,y-1,z)||y<33)continue;
      const from=new THREE.Vector3(x+.5,y+1.62,z+.5);
      for(let j=0;j<100;j++){
        const dir=new THREE.Vector3(Math.cos(j*.71),.02-(j%8)*.023,Math.sin(j*.71)).normalize();
        const hit=raycastVoxel(94,from,dir);
        if(!hit||hit.dist<74||getBlock(hit.x,hit.y,hit.z)!==LEAVES||!voxelCanBreak(hit.x,hit.y,hit.z,LEAVES))continue;
        const to=new THREE.Vector3(hit.x+.5,hit.y+.5,hit.z+.5);
        const first=raycastVoxel(96,from,to.clone().sub(from).normalize());
        if(!first||first.x!==hit.x||first.y!==hit.y||first.z!==hit.z)continue;
        if(Math.hypot(spot[0]-x,spot[2]-z)<10||Math.hypot(spot[0]-hit.x,spot[2]-hit.z)<10)continue;
        return {feet:[x+.5,y,z+.5],aim:to.toArray(),leaf:[hit.x,hit.y,hit.z],range:first.dist};
      }
    }
  });
  console.log('tree',lane);
  A.ok(lane);
  await place(h,g,lane.feet,spot);
  await award(h,'host',.7);await ready(h);
  for(const p of ps)A.equal(await p.evaluate(c=>getBlock(...c),lane.leaf),6);
  await g.evaluate(()=>{
    BC.on('frame',()=>{
      if(net.id===net.hostId && BC.api.rockets.flights.size)window.adopted=true;
    },-80);
    BC.on('rocketBurst',()=>window.burstAsHost=net.id===net.hostId);
  });
  await handoff(h,g,lane.aim);
  await linked(g,h);
  await both(ps,p=>wait(p,leaf=>proof.bursts.length===1&&getBlock(...leaf)===AIR&&!net.pendingEdits.size,lane.leaf));
  A.deepEqual(await g.evaluate(()=>[adopted,burstAsHost]),[true,true]);
  const results=await both(ps,report);
  console.log('in flight',JSON.stringify(results));
  for(const r of results){
    A.equal(r.shots,1);A.equal(r.remaining,0);A.equal(r.impacts.length,1);A.equal(r.active,0);
    A.equal(r.changes.length,new Set(r.changes).size);
    A.ok(r.changes.includes(lane.leaf.join())&&r.changes.length<=9);
    A.deepEqual(r.changes,results[0].changes);A.deepEqual(r.impacts,results[0].impacts);
    A.equal(r.terrain,results[0].terrain);
  }
  await ready(h);
  await both(ps,stats);
}
run(flight).catch(e=>{console.error(e.stack.slice(0,540));process.exitCode=1});
