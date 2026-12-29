/* Local challenge. Only an explicit lobby form submission can enter it. */
'use strict';
(function () {
  let previous = null;
  const matches = value => normalizeRoom(value) === '1V31';

  function showChallenge(on) {
    const screen = document.getElementById('onlineScreen');
    screen.classList.toggle('solo31', on);
    document.getElementById('solo31Info').hidden = !on;
    document.getElementById('onlineTitle').textContent = on ? '无尽挑战' : '联机大厅';
    document.getElementById('roomHint').textContent = on
      ? '本机挑战 · 返回大厅即退出' : '所有房间都公开，也可以凭房码直达。';
    const list = screen.querySelector('.lobby-scroll');
    list.setAttribute('aria-labelledby', on ? 'onlineTitle' : 'roomListCount');
    list.scrollTop = 0;
    BC.emit('solo31Changed', on);
    BC.api.menus.refresh();
  }

  function prepare(mode) {
    BC.api.bots.clearPractice();
    matchEndClear();
    // Recreate the same seed so edits and arena walls cannot cross the boundary.
    return MODES_requestConfig({mode, seed: SEED >>> 0}, MODES_authority(null, false),
      {forceWorld: true, forceMode: true, persist: false});
  }

  async function enter() {
    if (previous || net.mode === 'mqtt' || BC.api.world.busy || BC.flags.menuScreen !== 'online') return;
    const session = previous = {mode: BC.api.modes.active, scale: BC.flags.roundScale};
    roomInputEl.value = '';
    BC.flags.solo31 = true;
    try {
      // A synchronous Back cancels before any terrain or settings are touched.
      await Promise.resolve();
      if (previous !== session) return;
      session.started = true;
      const ready = prepare('ffa');
      showChallenge(true);
      await ready;
      if (previous !== session) return; // Back was pressed during generation.
      doRespawn();
      BC.api.menus.refresh();
    } catch (error) {
      if (previous !== session) return;
      await leave();
      toast('挑战加载失败，请重新输入房间码');
    }
  }

  async function leave() {
    if (!previous || !BC.flags.solo31) return;
    const session = previous;
    previous = null;
    BC.flags.solo31 = false;
    BC.api.modes.syncScale(session.scale);
    try {
      const ready = session.started && prepare(session.mode);
      showChallenge(false);
      if (ready) {
        await ready;
        doRespawn();
      }
    } catch (error) {
      toast('地图恢复失败，请刷新页面');
    } finally {
      BC.api.menus.refresh();
    }
  }

  BC.on('respawn', () => {
    if (!net.mode && BC.api.modes.activeDef.endless) exoArmor(player, EXO.armor, true);
  }, 10);
  BC.api.solo31 = {matches, enter, leave};
})();
