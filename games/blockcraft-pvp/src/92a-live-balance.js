/* Only the simulation authority reads the live sheet. Room updates travel on
   the same ordered channel as damage, before any hit using the new limits. */
'use strict';
(function () {
  const rules = BC_WEAPON_RULES;
  let local = rules.defaults, active = local, room = null;
  const earlier=[];
  let timer = null, pending = null, suspended = false, polling = false;
  const interval = 3000;

  function install(next) {
    if (active === next) return;
    if(room && active.revision<next.revision) {
      earlier.push(active);
      if(earlier.length>2)earlier.shift();
    }
    rules.applyBalance(WEAPON_BY_ID, next);
    combatMaxWeaponRange = WEAPONS.reduce((max, w) => Math.max(max, w.range), 0);
    active = next;
  }

  function receive(data) {
    if (!data || (room && data.revision <= room.revision)) return;
    const next = rules.readBalance(data);
    if (!next) return;
    room = next;
    install(room);
  }

  function host(inherited) {
    // A promoted guest may have a newer ordered snapshot than its own last
    // successful download. Never roll back the match on a failed fetch.
    if (!inherited || !room || local.revision > room.revision) room = local;
    install(room);
  }

  function leave() {
    room = null;
    install(local);
    earlier.length=0;
  }

  function canPoll() {
    if (suspended || !/^https?:$/.test(location.protocol) || navigator.onLine === false) return false;
    if (!net.mode) return !document.hidden;
    return net.mode === 'mqtt' && net.online && net.authorityReady && net.hostId === net.id;
  }

  async function refresh() {
    timer = null;
    if (!polling || pending) return;
    const request = pending = new AbortController();
    const timeout = setTimeout(() => request.abort(), 4500);
    try {
      const res = await fetch('./balance.json', {
        cache: 'no-store', mode: 'same-origin', priority: 'low', signal: request.signal
      });
      if (!res.ok || Number(res.headers.get('content-length')) > 8192) return;
      const text = await res.text();
      if (request.signal.aborted || !canPoll() || text.length > 8192) return;
      const data = JSON.parse(text);
      if (data.revision <= local.revision) return;
      const next = rules.readBalance(data);
      if (!next) return;
      local = next;
      if (!net.mode) install(local);
      else if (!room || next.revision > room.revision) {
        room = next;
        install(room);
        netMqttAuthority({ t: 'balance', balance: room });
      }
    } catch (e) { /* An unavailable or incomplete sheet leaves the last good one in use. */ }
    finally {
      clearTimeout(timeout);
      pending = null;
      if (polling) timer = setTimeout(refresh, interval);
    }
  }

  function sync() {
    const enabled = canPoll();
    if (enabled === polling) return;
    polling = enabled;
    clearTimeout(timer);
    if (!enabled) pending?.abort();
    else if (!pending) refresh();
  }

  function rule(revision,id) {
    const sheet=revision===active.revision?active:revision===0?rules.defaults:earlier.find(v=>v.revision===revision);
    return sheet?.weapons[id];
  }
  function previous(revision,id,saved) {
    let row=rule(revision,id);
    // Only a pre-existing dead seat can supply a missing historical rule.
    // Validate it against the same limits without installing it for play.
    if(!row && saved && revision<active.revision && rules.guns.includes(id)) {
      row=rules.readBalance({schema:1,revision,weapons:{...rules.defaults.weapons,[id]:saved}})?.weapons[id];
    }
    return row && {id,...row};
  }
  BC.api.balance = { get snapshot() { return active; }, rule, previous, receive, host, leave };
  BC.on('netStatus', sync);
  BC.whenReady(sync);
  window.addEventListener('online', sync);
  window.addEventListener('offline', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', () => { suspended = true; sync(); });
  window.addEventListener('pageshow', () => { suspended = false; sync(); });
})();
