'use strict';
const {run,pair,wait,stats}=require('./online.cjs');
const {place,award,setField,ready,both,impair}=require('./arena.cjs');
const A=require('node:assert/strict');
run(async browser=>{
  const [h,g]=await pair(browser);
  const [x,y,z]=await setField(h,g);
  await place(h,g,[x-12,y,z+2],[x+2,y,z]);
  await award(h,'guest',.7);
  let i=0;
  for(const lag of [0,925,150]){
    await ready(g);i++;
    await impair(g,lag,true);
    await g.evaluate(point=>{
      triggerAt(point);
      // Keep the faster input stream advancing after the trigger.
      const at=performance.now();
      const off=BC.on('preFrame',()=>{
        if(performance.now()-at<800)player.yaw+=.02;
        else off();
      });
    },[x-i*3+1,y-.01,z]);
    await wait(g,()=>traffic.copies>0);
    const t=await g.evaluate(()=>{unshape();return traffic});
    await wait(g,()=>traffic.pending===0);
    console.log('delay',lag,Math.round(t.lag),await h.evaluate(()=>window.auditShot));
    A.ok(t.copies>=1&&t.lag>=lag-5);
    await both([h,g],p=>wait(p,n=>proof.bursts.length===n&&!net.pendingEdits.size&&proof.cells.length===9*n,i,6000));
    const rows=await both([h,g],p=>p.evaluate(()=>[proof.shots.length,proof.bursts.length,proof.cells.length,roomNet.save.cursor().digest]));
    A.deepEqual(rows[0],rows[1]);A.deepEqual(rows[0].slice(0,3),[i,i,i*9]);
    console.log('converged',rows[0]);
  }
  await both([h,g],stats);
}).catch(e=>{console.error(e.stack.slice(0,560));process.exitCode=1});
