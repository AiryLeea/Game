'use strict';
const {run,open,wait}=require('./online.cjs');
const A=require('node:assert/strict');
run(async browser=>{
  for(const touch of [false,true]){
    const p=await open(browser,touch);
    try{
      const before=await p.evaluate(()=>{
        const mode=BC.api.modes.active;
        document.getElementById('menuOnline').click();
        const input=document.getElementById('roomInput');
        input.value='1v31';input.dispatchEvent(new Event('input',{bubbles:true}));
        document.getElementById('roomJoinForm').requestSubmit();
        return mode;
      });
      await wait(p,()=>BC.flags.solo31&&!BC.flags.worldBusy&&player.armor===100);
      const data=await p.evaluate(()=>{
        playInPage();
        BC.emit('frame',0,performance.now(),true);
        const combinations=new Set();
        const bots=[...BC.api.bots.list.values()];
        for(let i=0;i<100;i++){
          const pair=gun.slots.slice();
          if(pair.length!==2||pair[0]===pair[1]||pair.some(id=>!['tianfa','jufeng','rpg'].includes(id))||
              currentWeapon().id!==pair[0]||player.armor!==100||player.jetLeft!==3)throw Error('invalid spawn');
          cycleWeapon(1);
          if(currentWeapon().id!==pair[1]||!BC.api.throwables.equip(0))throw Error('swap or item');
          BC.api.throwables.cancel();
          if(gun.slots.join()!==pair.join())throw Error('reroll');
          combinations.add(pair.join('/'));
          if(combinations.size===6&&pair[1]==='rpg')break;
          if(!doRespawn())throw Error('failed respawn');
        }
        if(currentWeapon().id!=='rpg')throw Error('RPG missing');
        const [x,y,z]=[78.5,28,196.5];
        player.pos.set(x-12,y,z);resetPlayerMotion();
        for(const [i,b] of bots.entries())Object.assign(b,{
          x:i<2?x:x+30,y,z:z+(i===1?1.25:0),cool:1e5,thinkAt:1e9,throwAt:1e9,shieldUntil:0,vy:0,goal:null,target:null
        });
        const pin=()=>bots.slice(0,2).forEach((b,i)=>Object.assign(b,{x,y,z:z+i*1.25}));
        BC.on('frame',pin,2);
        window.targets=bots.slice(0,2);
        window.localHits=[];
        BC.on('playerHit',e=>{if(e.weapon==='rpg')localHits.push(e.damage)});
        return [combinations.size,bots.length,bots.every(b=>BC.api.modes.teamFor(b.id)==='blue'),net.mode];
      });
      A.deepEqual(data,[6,31,true,null]);
      await wait(p,()=>BC.flags.playing&&!gun.cooldown&&!gun.reloading);
      await p.evaluate(()=>triggerAt([78.5,29,196.5]));
      await wait(p,()=>proof.bursts.length&&proof.cells.length===9);
      const actual=await p.evaluate(()=>[localHits,targets.map(b=>b.hp),player.armor,proof.bursts.length,proof.cells.length]);
      console.log(touch?'touch':'desktop','1V31',data,actual);
      A.deepEqual(actual,[[270,225],[0,0],100,1,9]);
      await p.evaluate(()=>{BC.api.menus.showPause();document.getElementById('pauseHome').click()});
      await wait(p,m=>!BC.flags.solo31&&!BC.api.world.busy&&BC.api.modes.active===m&&!player.armor&&
        BC.api.bots.list.size===0&&!gun.slots.some(BC_WEAPON_RULES.relic)&&safeTest(),before);
    }finally{await p.context().close()}
  }
}).catch(e=>{console.error(e.stack.slice(0,550));process.exitCode=1});
