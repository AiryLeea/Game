'use strict';

const assert = require('node:assert/strict');

async function roomPage(lab, t, label, code) {
  await lab.startSignal();
  const page = await lab.page(label, { base: lab.httpURL, width: 760, height: 450 });
  t.after(() => page.close());
  const room = await page.evaluate(code => {
    window.__blockcraft.renderer.setPixelRatio(0.4);
    // Exercise the same-origin coordinator without contacting public services.
    window.BC_NET_CONFIG.stun = [];
    ROOM_BROKERS.length = 0;
    if (roomResolveSignalUrl() !== 'ws://' + location.host + '/sig') throw Error('Unexpected coordinator');
    const id = code || randomRoom() + randomRoom();
    startOnline(id, !code);
    return id;
  }, code);
  await page.wait('room admission', id => net.room === id && net.online && net.authorityReady &&
    roomNet.control.managed && !roomNet.control.paused && !netWorldBusy() &&
    (net.id === net.hostId || [...roomNet.links.values()].some(l => l.open &&
      l.dc.readyState === 'open' && l.fast?.readyState === 'open')), room, {timeout: 65000});
  assert.equal(await page.evaluate(() => net.id === net.hostId), !code);
  return page;
}

async function pair(lab, t, label) {
  const host = await roomPage(lab, t, label + '-host');
  const code = await host.evaluate(() => net.room);
  const guest = await roomPage(lab, t, label + '-guest', code);
  const pages = [host, guest];
  const ids = await Promise.all(pages.map(p => p.evaluate(() => net.id)));
  assert.notEqual(ids[0], ids[1]);
  for (const [i, page] of pages.entries()) {
    await page.wait('peer roster and both WebRTC channels', id => {
      const link = roomNet.links.get(id);
      return net.players.has(id) && link?.open && link.dc.readyState === 'open' &&
        link.fast?.readyState === 'open' && link.pc.connectionState === 'connected';
    }, ids[1 - i], {timeout: 35000});
  }
  return {host, guest, code, ids};
}

function teamView(ids) {
  const api = window.__bcTest.b.BC.api.net;
  return { host: api.isHost, teams: ids.map((id) => api.teamFor(id)) };
}

function teamsMatch(args) {
  const view = window.__bcTest.b.BC.api.net;
  return args.ids.every((id, i) => view.teamFor(id) === args.expected[i]);
}

// Every client must agree on every team (they used to derive teams from their
// own roster views), a player can switch themself, and the host can move others.
async function teamSwitchProbe(pages, ids) {
  const views = await Promise.all(pages.map((p) => p.evaluate(teamView, ids)));
  const initial = views[0].teams;
  assert.ok(initial.every((team) => team === 'red' || team === 'blue'), 'A player has no team: ' + initial);
  for (const view of views) assert.deepEqual(view.teams, initial, 'Clients disagree about teams');
  assert.ok(initial.includes('red') && initial.includes('blue'), 'Teams were not balanced: ' + initial);
  const hostIndex = views.findIndex((v) => v.host);
  assert.ok(hostIndex >= 0, 'No client reports being the host');
  const mover = (hostIndex + 1) % pages.length;
  const flip = (team) => (team === 'red' ? 'blue' : 'red');
  const switched = initial.slice(); switched[mover] = flip(initial[mover]);
  await pages[mover].evaluate((target) => window.__bcTest.b.BC.api.net.requestTeam(null, target), switched[mover]);
  for (const p of pages) await p.wait('self team switch replicated', teamsMatch, { ids, expected: switched });
  const back = switched.slice(); back[mover] = initial[mover];
  await pages[hostIndex].wait('team change cooldown', id =>
    net.authPlayers.get(id).teamReadyAt <= performance.now(), ids[mover], {timeout:20000});
  await pages[hostIndex].evaluate((args) => window.__bcTest.b.BC.api.net.requestTeam(args.id, args.team),
    { id: ids[mover], team: back[mover] });
  for (const p of pages) await p.wait('host team move replicated', teamsMatch, { ids, expected: back });
  return { initial, switched, back, host: ids[hostIndex] };
}

async function lanProbe(lab, t) {
  const {host, guest, code, ids} = await pair(lab, t, 'local');
  const pages = [host, guest];
  await host.evaluate(async () => {
    if (net.matchMode !== 'tdm') await BC.api.modes.setActive('tdm');
  }, undefined, {timeout: 100000});
  for (const p of pages) await p.wait('team match', () => !netWorldBusy() && net.matchMode === 'tdm' &&
    net.authorityReady && !roomNet.control.paused && net.authPlayers.size >= 2, null, {timeout: 65000});
  const teams = await teamSwitchProbe(pages, ids);
  for (const p of pages) {
    const link = await p.evaluate(async () => {
      const pc = [...roomNet.links.values()][0].pc;
      const report = await pc.getStats();
      const pair = [...report.values()].find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
      return { sent: pair.bytesSent, received: pair.bytesReceived, servers: pc.getConfiguration().iceServers.length };
    });
    assert.ok(link.sent > 0 && link.received > 0);
    assert.equal(link.servers, 0);
  }
  await guest.evaluate(() => leaveOnline());
  await guest.wait('leave returns to solo', () => !net.online && !net.mode && !net.room && !roomNet.links.size);
  await host.wait('guest removed', id => !net.players.has(id), ids[1], {timeout: 30000});
  await guest.evaluate(id => startOnline(id, false), code);
  await guest.wait('rejoin same room', id => net.online && net.authorityReady && net.hostId === id &&
    roomNet.links.get(id)?.open, ids[0], {timeout: 45000});
  for (const p of pages) p.assertHealthy();
  return { teams, joinedAgain: true };
}

module.exports = { lanProbe, roomPage, pair };
