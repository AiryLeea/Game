/* One private WASM instance for terrain. Physics always reads the main
   instance, so an edit is solid/empty immediately, even during a remesh. */
'use strict';
function bcMeshWorker() {
  let ex, voxels, params;
  // Only bulk builds revisit the same arenas. Single-cell edits keep the
  // zero-copy path and never fill this cache with temporary damage states.
  const variants=new Map(), limit=32*1024*1024;
  let bytes=0, seed;

  function snapshot(cx,cz) {
    // Faces and corner shading depend on a one-cell border, diagonals included.
    const {width,height,size}=params;
    const x0=Math.max(0,cx*size-1), x1=Math.min(width,(cx+1)*size+1);
    const z0=Math.max(0,cz*size-1), z1=Math.min(width,(cz+1)*size+1);
    const cells=new Uint8Array((x1-x0)*(z1-z0)*height);
    let i=0;
    for (let y=0;y<height;y++) for (let z=z0;z<z1;z++) {
      const row=(y*width+z)*width;
      for (let x=x0;x<x1;x++) cells[i++]=voxels[row+x];
    }
    return cells;
  }

  function same(a,b) {
    for (let i=0;i<a.length;i++) if (a[i]!==b[i]) return false;
    return true;
  }

  self.onmessage = ({data}) => {
    if (data.stop) { self.close(); return; }
    if (data.module) {
      params=data;
      ex=new WebAssembly.Instance(data.module,{}).exports;
      voxels=new Uint8Array(ex.memory.buffer,ex.get_blocks_ptr(),ex.get_blocks_len());
      for (const [id,def] of Object.entries(data.tiles)) ex.set_block_tile(+id,def.top,def.side,def.bottom);
      return;
    }
    if (data.world) {
      if (seed!==data.seed) { variants.clear();bytes=0;seed=data.seed; }
      voxels.set(data.world);
    }
    else for (const change of data.changes) voxels[change>>>8]=change&255;
    const {count,width,height,size,glass,water,cols,rows}=params;
    for (const key of data.keys) {
      const cx=key%count, cz=Math.floor(key/count);
      const cells=data.world && snapshot(cx,cz);
      const bucket=cells && variants.get(key);
      const hit=bucket && bucket.find(entry=>same(cells,entry.cells));
      if (hit) {
        variants.delete(key);variants.set(key,bucket);
        self.postMessage({id:data.id,key,packed:hit.packed,reused:true,bytes});
        continue;
      }
      const mask=chunkLayerMask(cx,cz,voxels,width,height,size,glass,water);
      const packed=[], transfer=[];
      for (let pass=0;pass<3;pass++) {
        if (!(mask&(1<<pass))) continue;
        const layer=bcPackChunk(ex,cx,cz,pass,cols,rows);
        packed[pass]=layer;
        if (layer) for (const array of layer) transfer.push(array.buffer);
      }
      if (cells) {
        const sizeBytes=transfer.reduce((sum,b)=>sum+b.byteLength,cells.byteLength);
        const list=bucket||[];
        list.push({cells,packed,sizeBytes});bytes+=sizeBytes;
        variants.delete(key);variants.set(key,list);
        while (bytes>limit) {
          const oldest=variants.keys().next().value;
          for (const entry of variants.get(oldest)) bytes-=entry.sizeBytes;
          variants.delete(oldest);
        }
      }
      // Clone retained arrays; transferring their buffers would detach the cache.
      self.postMessage({id:data.id,key,packed,bytes},cells?[]:transfer);
    }
  };
}

BC.api.meshJobs = (() => {
  const jobs=new Map(), scheduled=new Set(), changes=new Map();
  const latest=new Uint32Array(CHUNKS*CHUNKS);
  let worker=null, serial=0, queued=false, applied=0, stale=0, reused=0, cacheBytes=0;

  function finish(job,key,packed) {
    if (!job.keys.delete(key)) return;
    if (latest[key]===job.id) {
      rebuildChunk(key%CHUNKS,Math.floor(key/CHUNKS),packed);
      if (packed) applied++;
    } else stale++;
    if (job.progress && (job.keys.size%8===0)) job.progress(job.total-job.keys.size,job.total);
    if (!job.keys.size) {
      clearTimeout(job.timer);jobs.delete(job.id);job.resolve();
    }
  }

  async function fallback() {
    if (!worker) return;
    const stopped=worker;
    worker=null;
    cacheBytes=0;
    stopped.onmessage=stopped.onerror=null;
    try { stopped.postMessage({stop:true}); } catch (e) { /* unavailable */ }
    changes.clear();
    let deadline=performance.now()+8;
    for (const job of jobs.values()) {
      clearTimeout(job.timer);
      for (const key of job.keys) {
        finish(job,key);
        if (performance.now()>deadline) {
          await MODES_worldYield();
          deadline=performance.now()+8;
        }
      }
    }
  }
  if (window.__bcWasmModule && BC_WASM.ready && typeof Worker==='function') {
    let url;
    try {
      // Embed the same packer as the synchronous path. A cached versioned
      // bundle is sufficient for offline play; no second network request.
      const source=[bcPackChunk,chunkLayerMask,bcMeshWorker].map(fn=>fn.toString()).join('\n')+'\nbcMeshWorker();';
      url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
      worker=new Worker(url,{name:'blockcraft-terrain'});
      worker.onmessage=({data})=>{
        cacheBytes=data.bytes;
        if (data.reused) reused++;
        const job=jobs.get(data.id);
        if (job) finish(job,data.key,data.packed);
      };
      worker.onerror=e=>{e.preventDefault();fallback();};
      worker.onmessageerror=fallback;
      worker.postMessage({module:window.__bcWasmModule,tiles:BLOCK_DEFS,count:CHUNKS,width:WORLD,height:HEIGHT,
        size:CHUNK,glass:GLASS,water:WATER,cols:ATLAS_COLS,rows:ATLAS_ROWS});
    } catch (e) { fallback(); }
    finally { if (url) URL.revokeObjectURL(url); }
  }

  function run(keys,replace,progress) {
    if (!keys.length) return Promise.resolve();
    if (!worker) {
      for (const key of keys) rebuildChunk(key%CHUNKS,Math.floor(key/CHUNKS));
      return Promise.resolve();
    }
    const id=++serial;
    const data={id,keys};
    if (replace) { data.world=blocks.slice();data.seed=SEED; }
    else data.changes=Uint32Array.from(changes,([idx,type])=>(idx<<8)|type);
    changes.clear();
    for (const key of keys) latest[key]=id;
    return new Promise(resolve=>{
      const timer=setTimeout(fallback,15000);
      jobs.set(id,{id,keys:new Set(keys),total:keys.length,progress,resolve,timer});
      try { worker.postMessage(data,[(data.world||data.changes).buffer]); }
      catch (e) { fallback(); }
    });
  }

  function schedule(key) {
    if (!worker) { rebuildChunk(key%CHUNKS,Math.floor(key/CHUNKS)); return; }
    latest[key]=0;
    scheduled.add(key);
    if (queued) return;
    queued=true;
    queueMicrotask(()=>{
      queued=false;
      const keys=Array.from(scheduled);scheduled.clear();
      run(keys,false);
    });
  }
  BC.on('voxelChanged',e=>{ if (worker) changes.set(blockIndex(e.x,e.y,e.z),e.b); });
  BC.on('worldWillReset',()=>{ latest.fill(0);scheduled.clear();changes.clear(); });
  return {
    get enabled(){return !!worker;},
    get stats(){return {applied,stale,reused,cacheBytes,pending:jobs.size+scheduled.size};},
    invalidate(key){latest[key]=0;},
    schedule,
    rebuild(keys,progress){return run(keys,true,progress);}
  };
})();
