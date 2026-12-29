/* A shared world packet has a public position section and independent
   delivery numbers / movement acknowledgements. Each downstream recipient
   authenticates the public bytes and its own private tail with its host key. */
'use strict';

function roomCommonWorld(v,base,offer,term) {
  // The full actor row has 20 public bytes, 8 private bytes and a stream ID.
  // Deltas use the same public field groups as the ordinary snapshot codec.
  const count=(v.byteLength-21)/32;
  const delta=base && roomPackDelta(v,base,32);
  const partial=delta && delta.byteLength<21+24*count;
  const size=partial?delta.byteLength:21+24*count;
  const bytes=new Uint8Array(7+size),head=new DataView(bytes.buffer);
  bytes[0]=225;head.setUint32(1,term);head.setUint16(5,size);
  if(partial)bytes.set(new Uint8Array(delta),7);
  else {
    const src=new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
    bytes.set(src.subarray(0,21),7);bytes[7]=offer?2:4;
    for(let i=0;i<count;i++){
      const start=21+32*i;
      bytes.set(src.subarray(start,start+20),28+24*i);
      bytes.set(src.subarray(start+28,start+32),48+24*i);
    }
  }
  return bytes;
}

function roomGroupTail(full,job,serial) {
  const meta=new Uint8Array(17),v=new DataView(meta.buffer);
  v.setUint32(0,serial);
  v.setUint32(4,new DataView(job.wire).getUint32(1));
  meta[8]=job.viewer;
  v.setUint32(9,full.getUint32(21+32*job.viewer+20));
  v.setUint32(13,full.getUint32(21+32*job.viewer+24));
  return meta;
}

// Also runs in the dedicated worker. The relay receives only ciphertext for
// the other seats. No key is exported or transferred to a different player.
async function roomSealGroup({body,own,rows}) {
  const result=new Uint8Array(body.length+17+rows.reduce((n,r)=>n+46+r.id.length,0));
  result.set(body);result.set(own,body.length);
  let offset=body.length+17;
  await Promise.all(rows.map(async row=>{
    const start=offset;
    offset+=46+row.id.length;
    result[start]=row.id.length;result.set(row.id,start+1);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:body.subarray(1)},row.key,row.meta);
    result.set(iv,start+1+row.id.length);
    result.set(new Uint8Array(data),start+13+row.id.length);
  }));
  return result.buffer;
}

function roomUnshare(body,meta) {
  if(meta.length!==17 || body.length<28 || meta[8]>=32)return null;
  const raw=body.subarray(7),kind=raw[0],count=(raw.length-21)/24;
  if(kind!==3 && (kind!==2 && kind!==4 || !Number.isInteger(count) || count>32 || count<=meta[8]))return null;
  const wire=new Uint8Array(5+(kind===3?raw.length:21+count*32));
  wire[0]=6;wire.set(meta.subarray(4,8),1);
  if(kind===3)wire.set(raw,5);
  else {
    wire.set(raw.subarray(0,21),5);
    for(let i=0;i<count;i++) {
      const start=21+i*24;
      wire.set(raw.subarray(start,start+20),26+i*32);
      wire.set(raw.subarray(start+20,start+24),54+i*32);
    }
    wire.set(meta.subarray(9),46+meta[8]*32);
  }
  return wire.buffer;
}

// One outstanding timer notification at most. Rendering stalls cannot
// accumulate a queue of obsolete callbacks or trigger a catch-up burst.
function roomNetworkWorker(){
  let timer=0,waiting=false;
  self.onmessage=async({data:m})=>{
    if(m.op==='rate'){
      clearInterval(timer);
      timer=m.ms?setInterval(()=>{
        if(!waiting){waiting=true;self.postMessage({op:'tick'})}
      },m.ms):0;
    } else if(m.op==='ack')waiting=false;
    else if(m.op==='seal'){
      try{
        const buffer=await roomSealGroup(m.job);
        self.postMessage({id:m.id,buffer},[buffer]);
      }catch{self.postMessage({id:m.id,error:true})}
    }
  };
}

roomNet.pump=(()=>{
  let worker=null,rate=0,last=0,serial=0,disabled=false;
  const jobs=new Map();
  function stop(){
    worker?.terminate();worker=null;rate=last=0;
    for(const job of jobs.values())job.reject(Error('network clock stopped'));
    jobs.clear();
  }
  function pulse(at) {
    if(!roomNet.role || net.mode!=='mqtt' || !net.online || roomNet.control.stopped)return;
    if(at-last>=35){
      last=at;
      roomNet.control.voting?.tick(at);
      roomNet.routes.watch(at);
    }
    if(roomNet.control.paused || netWorldBusy() || !net.authorityReady)return;
    if(worker && roomNet.role==='host' && roomNet.links.size &&
        at-mqtt.stateFlushAt>=roomNet.stream.interval-.9) {
      mqtt.pendingStates.set(net.id,true);
      netMqttFlushStates();
    }
  }
  function tune(){
    const hz=net.online&&net.mode==='mqtt'&&roomNet.control.managed&&
      (roomNet.links.size || roomNet.control.voting?.box.voters.length>1) ?
      (roomNet.role==='host' && !document.hidden ? roomNet.stream.interval<20?60:30 : 20) : 0;
    if(hz===rate)return;
    if(!hz){stop();return}
    if(disabled || roomConfig().worker===false || typeof Worker!=='function')return;
    try{
      if(!worker){
        const script=[roomSealGroup,roomNetworkWorker].map(fn=>fn.toString()).join('\n')+'\nroomNetworkWorker();';
        const url=URL.createObjectURL(new Blob([script],{type:'text/javascript'}));
        try{worker=new Worker(url,{name:'blockcraft-network'})}finally{URL.revokeObjectURL(url)}
        const w=worker;
        w.onerror=()=>{if(worker===w){disabled=true;stop()}};
        w.onmessage=({data})=>{
          if(w!==worker)return;
          if(data.op==='tick'){
            w.postMessage({op:'ack'});
            pulse(performance.now());
          }else{
            const job=jobs.get(data.id);
            if(!job)return;
            jobs.delete(data.id);
            if(data.error)job.reject(Error('group'));else job.resolve(data.buffer);
          }
        };
      }
      worker.postMessage({op:'rate',ms:Math.floor(1000/hz)});rate=hz;
    }catch{disabled=true;stop()}
  }
  function seal(job){
    if(!worker)return roomSealGroup(job);
    if(jobs.size>=6)return Promise.reject(Error('busy'));
    return new Promise((resolve,reject)=>{
      const id=++serial;
      jobs.set(id,{resolve,reject});
      try{worker.postMessage({op:'seal',id,job})}
      catch(e){jobs.delete(id);reject(e)}
    });
  }
  return {stop,tune,seal,pulse,get rate(){return rate}};
})();
