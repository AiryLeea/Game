'use strict';
function protect(){
  const deny=()=>{throw Error('capture disabled')};
  const block=(o,k)=>Object.defineProperty(o,k,{value:deny,configurable:false,writable:false});
  const targets=['requestPointerLock','webkitRequestPointerLock','mozRequestPointerLock','msRequestPointerLock',
    'requestFullscreen','requestFullScreen','webkitRequestFullscreen','webkitRequestFullScreen',
    'mozRequestFullScreen','mozRequestFullscreen','msRequestFullscreen','msRequestFullScreen'];
  for(const name of targets)block(Element.prototype,name);
  for(const name of ['webkitEnterFullscreen','webkitEnterFullScreen'])block(HTMLVideoElement.prototype,name);
  block(window,'focus');
  if(!navigator.keyboard)Object.defineProperty(navigator,'keyboard',{value:{}});
  block(navigator.keyboard,'lock');
  const verify=()=>targets.every(name=>document.createElement('canvas')[name]===deny)&&
    navigator.keyboard.lock===deny&&window.focus===deny&&!document.pointerLockElement&&!document.fullscreenElement;
  Object.defineProperty(window,'safeTest',{value:verify});
  if(!verify())throw Error('isolation failed');
  for(const evt of ['fullscreenchange','pointerlockchange'])document.addEventListener(evt,()=>{
    if(document.pointerLockElement)document.exitPointerLock();
    if(document.fullscreenElement)document.exitFullscreen();
    throw Error('unexpected capture');
  });
  if(location.protocol==='https:'&&!localStorage.getItem('blockcraft.settings.v2')){
    localStorage.setItem('blockcraft.gfx','low');
    localStorage.setItem('blockcraft.settings.v2',JSON.stringify({mode:'ffa',muted:true}));
    localStorage.setItem('blockcraft.bots',JSON.stringify({roomTarget:0,count:0,airdrop:true}));
  }
}
module.exports = protect;
