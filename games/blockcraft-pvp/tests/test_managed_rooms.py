"""Deterministic protocol 20 lifecycle tests, no sockets or external services."""
import json
import sys
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'signal-server'))
import bc_rooms as bc


class Client:
    def __init__(self, n, lane='main'):
        self.room, self.lane = 'CLOUD', lane
        self.n, self.peer_id, self.closed = n, None, False
        self.events, self.binary = [], []
        self.writer = self

    def close(self):
        self.closed = True

    async def drain(self):
        pass

    def buffered(self):
        return 0

    def send_frame(self, _, data):
        self.binary.append(data)

    def send_text(self, text):
        self.events.append(json.loads(text))

    def join(self, c, now=100, **kw):
        hello = dict(k='register', v=20, build='v63', create=self.n==1, cold=True,
                     ticket='t_'+format(self.n,'032x'), uid=c.rooms[self.room].uid if c.rooms else '')
        hello['from']='bc_'+format(self.n,'016x')
        return c.register(self,{**hello,**kw},now)


class Managed(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.c = bc.Coordinator(':memory:',100)
        self.addCleanup(self.c.archive.db.close)
        self.host = Client(1)
        self.assertIsNone(self.host.join(self.c))
        self.r = self.c.rooms['CLOUD']

    def seat(self,n,now=100,lane='main'):
        p=Client(n,lane)
        self.assertIsNone(p.join(self.c,now))
        return p

    def pulse(self,p,now,**kw):
        self.c.command(p,dict(op='pulse',ready=True,term=self.r.term,**kw),now)

    def reports(self):
        return [json.loads(raw) for raw, in self.c.archive.db.execute('SELECT report FROM stats ORDER BY rowid')]

    def offer(self, generation=5, now=101):
        release=dict(build='20261216-86',shell='a'*64,round='b'*64)
        self.c.release=lambda:release
        for p in self.r.live.values():
            self.pulse(p,now,queued=p.n==3)
        self.c.command(self.host,dict(op='roundOffer',uid=self.r.uid,term=self.r.term,
                                     generation=generation,release=release),now)
        return next((e for e in reversed(self.host.events)
                     if e.get('op')=='roundPrepare' and e['generation']==generation),None)

    def vote(self, peer, request, ok=True, now=101.2):
        self.c.command(peer,{**request,'op':'roundVote','ok':ok},now)

    def test_room_upgrade_needs_every_seat_and_is_persistent(self):
        guest,waiting=self.seat(2),self.seat(3)
        self.r.owner=guest.peer_id
        state=self.r.uid,self.r.term,self.r.host,self.r.owner,list(self.r.seats)
        job=self.offer()
        self.vote(self.host,job)
        self.vote(guest,job)
        self.vote(guest,job)
        self.assertEqual(self.r.version,'v63')
        self.vote(waiting,job,False)
        self.assertFalse(self.r.upgrade)
        self.assertEqual(self.r.version,'v63')
        job2=self.offer(6,102)
        self.vote(waiting,job,now=102.1)
        self.vote(guest,job2,now=102.2)
        self.vote(self.host,job2,now=102.3)
        self.assertEqual(self.r.version,'v63')
        self.vote(waiting,job2,now=102.4)
        self.assertEqual(self.r.version,'20261216-86')
        self.assertEqual(state,(self.r.uid,self.r.term,self.r.host,self.r.owner,list(self.r.seats)))
        for p in (self.host,guest,waiting):
            self.assertEqual([m['commit'] for m in p.events if m['op']=='roundDecision'],[False,True])
        with patch.object(bc,'Archive',return_value=self.c.archive):
            restored=bc.Coordinator(':memory:',103).rooms['CLOUD']
            self.assertEqual(restored.version,self.r.version)
            self.assertEqual(restored.last_switch,job2['nonce'])
        self.assertEqual(Client(4).join(self.c,103),'version')
        self.assertIsNone(Client(4).join(self.c,103,build=self.r.version))
        self.c.drop(guest,104)
        self.assertEqual(Client(2).join(self.c,105),'version')
        self.assertIsNone(Client(2).join(self.c,105,roundResume=dict(nonce=job2['nonce'],build=self.r.version)))

    def test_room_upgrade_timeout_disconnect_and_host_change(self):
        guest=self.seat(2)
        first=self.offer()
        self.vote(self.host,first)
        self.pulse(self.host,103)
        self.c.tick(103.6)
        self.assertIsNone(self.r.upgrade)
        self.vote(guest,first,now=103.7)
        self.assertEqual(self.r.version,'v63')
        second=self.offer(6,104)
        self.vote(self.host,second,now=104.1)
        self.c.drop(guest,104.2)
        self.assertIsNone(self.r.upgrade)
        self.assertIsNone(self.offer(7,105),'a disconnected reserved seat is not ready')
        again=Client(2)
        self.assertIsNone(again.join(self.c,106))
        self.pulse(self.host,106)
        third=self.offer(8,107)
        self.r.grant(again.peer_id,107.1)
        self.vote(self.host,third,now=107.2)
        self.vote(again,third,now=107.2)
        self.assertIsNone(self.r.upgrade)
        self.assertEqual(self.r.version,'v63')

    def test_unpublished_changed_or_unpersistable_release_stays_old(self):
        guest=self.seat(2)
        job=self.offer()
        self.vote(self.host,job)
        self.c.release=lambda:None
        self.vote(guest,job)
        self.assertEqual(self.r.version,'v63')
        job=self.offer(6,102)
        self.vote(self.host,job,now=102.1)
        with patch.object(self.c,'persist',side_effect=bc.sqlite3.OperationalError('test')):
            self.vote(guest,job,now=102.2)
        self.assertEqual(self.r.version,'v63')
        self.assertIsNone(self.r.last_switch)
        self.assertFalse(self.r.upgrade)
        self.assertEqual([m['commit'] for m in guest.events if m['op']=='roundDecision'],[False,False])

    async def test_join_waits_for_current_round_vote_without_joining_the_ballot(self):
        guest=self.seat(2)
        job=self.offer()
        with patch.object(bc.time,'time',return_value=101.1):
            admission=bc.asyncio.create_task(self.c.wait_for_round('CLOUD'))
            await bc.asyncio.sleep(0)
            self.assertFalse(admission.done())
            self.vote(self.host,job)
            self.vote(guest,job)
            await admission
        self.assertIsNone(Client(3).join(self.c,102,build=self.r.version))
        self.assertEqual(self.r.version,'20261216-86')
        self.assertEqual(len(self.r.live),3)

    def test_32_votes_one_unready_seat_keeps_everyone_on_the_original_build(self):
        players=[self.host]+[self.seat(i) for i in range(2,33)]
        job=self.offer()
        for p in players[:-1]:
            self.vote(p,job)
        self.assertEqual(self.r.version,'v63')
        self.vote(players[-1],job,False)
        self.assertTrue(all(p.events[-1]['commit'] is False for p in players))
        next_job=self.offer(6,102)
        for p in reversed(players):
            self.vote(p,next_job,now=102.2)
        self.assertEqual(self.r.version,'20261216-86')
        self.assertTrue(all(p.events[-1]['build']==self.r.version for p in players))

    def test_frame_summary_and_private_room_labels(self):
        b=self.seat(2)
        data=dict(windowMs=10000,frames=476,activeMs=10000,frameMaxMs=500,framesOver100=1,
                  rttMax=453,lossMax=90,syncHz=30,client='wrong',host=True,build='wrong',
                  transfers=9,unexpected='discard')
        self.pulse(b,110,echo=10000,stats=data)
        self.pulse(b,111,echo=10000,stats=data)
        self.pulse(self.host,111,echo=10000,stats=data)
        self.c.drop(b,112)
        b=self.seat(2,113)
        # Two windows can be slightly less than 10 seconds apart on arrival.
        self.pulse(b,119.6,echo=20000,stats=dict(windowMs=10000,frames=0,activeMs=0))
        guest,host,idle=self.reports()
        self.assertEqual((guest['renderFps'],guest['syncHz']),(47.6,30))
        self.assertEqual([guest[k] for k in ('frameMaxMs','framesOver100','rttMax','lossMax')],[500,1,453,90])
        self.assertEqual(guest['client'],idle['client'])
        self.assertNotEqual(guest['client'],host['client'])
        self.assertNotIn(b.peer_id,str(self.reports()))
        self.assertNotIn('wrong',str(guest))
        self.assertNotIn('unexpected',guest)
        self.assertFalse(guest['host'])
        self.assertTrue(host['host'])
        self.assertEqual(host['build'],self.r.version)
        self.assertEqual(host['transfers'],0)
        self.assertIsNone(idle['renderFps'])
        self.assertIsNone(idle['frameMaxMs'])
        self.assertNotIn('rttMax',idle)

    def test_handoff_counted_once_across_clients_and_same_host_renewal(self):
        b=self.seat(2)
        data=dict(windowMs=10000,syncHz=60,transfers=25)
        self.pulse(b,101)
        self.c.command(self.host,dict(op='transfer',term=1,next=b.peer_id),102)
        self.assertEqual(self.r.host,b.peer_id)
        self.pulse(self.host,110,echo=10000,stats=data)
        self.pulse(b,110,echo=10000,stats=data)
        self.r.grant(b.peer_id,111)
        self.pulse(b,120,echo=20000,stats=data)
        self.assertEqual([r['transfers'] for r in self.reports()],[0,1,0])

    def test_legacy_rates_are_not_render_fps_and_recovery_is_not_repeated(self):
        for i in range(21):
            self.pulse(self.host,101+i,stats=dict(fps=60,recovery=1885))
        reports=self.reports()
        self.assertEqual([r['recovery'] for r in reports],[1885,0,0])
        self.assertTrue(all(r['renderFps'] is None and r['syncHz']==60 for r in reports))

    def test_diagnostics_write_failure_does_not_interrupt_renewal(self):
        self.c.archive.db.execute('PRAGMA query_only=ON')
        self.pulse(self.host,101,echo=10000,stats=dict(windowMs=10000))
        self.assertGreater(self.r.lease,103)
        self.assertEqual(self.host.events[-1]['op'],'clock')
        self.assertFalse(self.reports())

    def test_full_room_atomic_replacement(self):
        group=[self.seat(i) for i in range(2,33)]
        self.assertEqual(Client(33).join(self.c),'full')
        old=group[-1]
        self.assertEqual(Client(32).join(self.c,ticket='t_'+'0'*32),'identity')
        self.assertFalse(old.closed)
        new=self.seat(32)
        self.assertTrue(old.closed)
        self.c.drop(old,101,True)
        self.assertIs(self.r.live[new.peer_id],new)
        self.assertEqual(len(self.r.seats),32)
        self.assertFalse(any('ticket' in str(m) for m in group[0].events))

    def test_lease_elects_once_and_retains_owner(self):
        a,b=self.seat(2),self.seat(3)
        self.pulse(a,102)
        self.pulse(b,102,warm=True)
        self.c.drop(self.host,102)
        self.c.tick(102.99)
        self.assertEqual(self.r.term,1)
        self.c.tick(103.01)
        self.assertEqual(self.r.host,b.peer_id)
        self.assertEqual(self.r.owner,self.host.peer_id)
        self.c.command(a,dict(op='transfer',term=1,next=a.peer_id),104)
        self.assertEqual(self.r.term,2)
        self.seat(1,104)
        self.assertEqual(self.r.host,b.peer_id)

    def test_intentional_leave_and_expiration(self):
        a,b=self.seat(2),self.seat(3)
        self.c.drop(self.host,101,True,b.peer_id)
        self.assertEqual((self.r.host,self.r.owner),(b.peer_id,b.peer_id))
        self.c.drop(a,102)
        self.pulse(b,161)
        self.c.tick(161)
        self.assertIn(a.peer_id,self.r.seats)
        self.c.tick(162)
        self.assertNotIn(a.peer_id,self.r.seats)
        self.c.drop(b,163,True)
        self.assertFalse(self.c.rooms)

    def test_sleep_preserves_seats_but_not_for_strangers(self):
        a=self.seat(2)
        self.c.drop(a,101)
        self.c.drop(self.host,102)
        self.c.tick(390)
        self.assertEqual(Client(3).join(self.c,390),'reserved')
        self.assertEqual(Client(2).join(self.c,390,build='v62'),'version')
        self.seat(2,390)
        self.assertEqual(self.r.seats[self.host.peer_id][1],402)
        self.c.drop(self.r.live[a.peer_id],391)
        self.c.tick(692)
        self.assertFalse(self.c.rooms)

    def test_transfer_requires_ready_recipient_and_current_authority(self):
        a,b=self.seat(2),self.seat(3)
        request=dict(op='transfer',term=1,next=b.peer_id)
        self.c.command(self.host,request,101)
        self.assertEqual(self.r.term,1)
        self.pulse(b,102)
        self.c.command(a,request,102)
        self.assertEqual(self.r.term,1)
        self.c.command(self.host,request,102)
        self.c.command(self.host,request,102)
        self.assertEqual(self.r.term,2)
        self.assertEqual(self.r.owner,self.host.peer_id)
        self.assertEqual(self.r.host,b.peer_id)

    def test_no_emergency_game_lane_for_either_endpoint(self):
        a,b=self.seat(2),self.seat(3)
        count=len(self.host.events)
        self.c.command(a,dict(op='relay',term=1),101)
        self.assertEqual(len(self.host.events),count)
        for i in (1,2,3):
            self.assertEqual(Client(i,'relay').join(self.c),'invalid')
        self.assertFalse(self.r.aux)
        self.assertFalse(hasattr(self.c,'relay'))
        self.assertEqual(self.r.term,1)

    def electorate(self,count):
        c=bc.Coordinator(':memory:',100)
        self.addCleanup(c.archive.db.close)
        peers=[Client(i+1) for i in range(count)]
        for p in peers:
            self.assertIsNone(p.join(c,peerVoting=True))
        r=c.rooms['CLOUD']
        self.assertEqual(r.voters,[peers[0].peer_id])
        for p in peers:
            c.command(p,dict(op='pulse',term=1,ready=True,leader=r.host,view=r.view,linked=list(r.live)),101)
        c.tick(101.2)
        if count>1:
            c.command(peers[0],dict(op='viewAck',term=1,id=r.change['id'],view=r.view),101.3)
        self.assertEqual(r.voters,list(r.live))
        return c,r,peers

    def test_service_never_elects_on_partition_and_requires_separate_reports_to_mirror_a_decision(self):
        c,r,peers=self.electorate(7)
        for p in peers[:3]:
            c.drop(p,102)
        for p in peers[3:]:
            c.command(p,dict(op='pulse',term=1,ready=True),179)
        c.tick(180)
        self.assertEqual((r.term,len(r.seats),len(r.voters)),(1,7,7))
        m=dict(op='elected',leader=peers[3].peer_id,view=r.view,term=68)
        for p in peers[3:6]*2:
            c.command(p,m,180.1)
        self.assertEqual(r.term,1)
        c.command(peers[6],{**m,'view':r.view-1},180.2)
        self.assertEqual(r.term,1)
        c.command(peers[6],m,180.3)
        self.assertEqual((r.host,r.term,r.owner),(peers[3].peer_id,68,peers[0].peer_id))
        with patch.object(bc,'Archive',return_value=c.archive):
            restored=bc.Coordinator(':memory:',181).rooms['CLOUD']
            self.assertEqual((restored.view,restored.voters,restored.term),(r.view,r.voters,68))

    def test_two_live_seats_wait_on_loss_but_an_explicit_leave_releases_the_vote(self):
        c,r,peers=self.electorate(2)
        c.drop(peers[0],102)
        c.command(peers[1],dict(op='pulse',term=1,ready=True),163)
        c.tick(164)
        self.assertEqual(len(r.voters),2)
        replacement=Client(1)
        self.assertIsNone(replacement.join(c,165,peerVoting=True))
        c.drop(replacement,166,True)
        self.assertEqual(len(r.voters),2)
        c.command(peers[1],dict(op='viewAck',view=r.view,id=r.change['id'],term=1),166.1)
        self.assertEqual(r.voters,[peers[1].peer_id])
        self.assertEqual(r.host,peers[1].peer_id)

    def test_new_unreachable_guest_cannot_change_voting_threshold(self):
        c,r,peers=self.electorate(3)
        new=Client(4)
        self.assertIsNone(new.join(c,102,peerVoting=True))
        c.command(new,dict(op='pulse',ready=True,term=1),102)
        c.tick(102.5)
        self.assertIsNone(r.change)
        c.command(peers[0],dict(op='pulse',ready=True,term=1,linked=list(r.live)),103)
        c.tick(103.1)
        msg=dict(op='viewAck',term=1,view=r.view,id=r.change['id'])
        for p in [new,peers[0],peers[0]]:
            c.command(p,msg,103.2)
        self.assertEqual(len(r.voters),3)
        c.command(peers[1],msg,103.3)
        self.assertEqual(len(r.voters),4)

    def test_player_bridge_grant_is_private_to_endpoints(self):
        a,b=self.seat(2),self.seat(3)
        self.c.command(a,dict(op='via',peer=b.peer_id,term=1),101)
        self.assertEqual(b.events[-1]['op'],'bridge')
        self.assertNotIn('key',b.events[-1])
        self.assertTrue(a.events[-1]['key']==self.host.events[-1]['key'])
        self.assertEqual(a.events[-1]['peer'],self.host.peer_id)
        self.assertEqual(self.host.events[-1]['peer'],a.peer_id)

    def test_simultaneous_routes_and_revisiting_a_helper(self):
        player,one,two=self.seat(2),self.seat(3),self.seat(4)
        def request(via,trial,at):
            self.c.command(player,dict(op='via',peer=via.peer_id,term=1,trial=trial),at)
            for client in (player,via,self.host):
                self.assertEqual(client.events[-1]['trial'],trial)
            self.assertNotIn('key',via.events[-1])
            return player.events[-1]['key']
        first=request(one,'aux_first',101)
        self.assertTrue(request(two,'aux_second',101)!=first)
        self.assertTrue(request(one,'aux_first',102)==first)
        self.assertTrue(request(one,'aux_reconnected',102)!=first)

    async def test_partial_checkpoint_and_delta_over_6000_cells(self):
        store=self.seat(1,lane='store')
        doc=dict(config=dict(epoch=self.r.uid,generation=1),players=[dict(id=self.host.peer_id)],
                 cells=[[n%128,12,n//128,0,n+1] for n in range(6500)],rev=1)
        async def put(at,partial=False):
            raw=zlib.compress(bc.wire(doc).encode())
            await self.c.store(store,dict(op='put',size=len(raw),hash=bc.checksum(raw),
                                         base=doc.get('base',0),term=1),at)
            for off in range(0,len(raw),12000):
                self.c.chunk(store,raw[off:off+12000])
                if partial:
                    break
            await self.c.store(store,dict(op='commit',term=1),at)
        await put(100,True)
        self.assertEqual(self.r.rev,0)
        await put(101)
        self.assertEqual(self.r.rev,1)
        doc.update(cells=[[0,12,0,3,6501]],base=1,rev=2)
        await put(102)
        await self.c.store(store,dict(op='pull',term=1),102)
        result=json.loads(zlib.decompress(b''.join(store.binary)))
        self.assertEqual(len(result['cells']),6500)
        self.assertEqual(result['cells'][0][-2:],[3,6501])
        self.c.archive.db.execute("UPDATE saves SET body = x'00' WHERE rev=2")
        self.assertEqual(self.c.archive.read(self.r.uid)[0],1)

    def test_rejected_legacy_game_channel_does_not_affect_storage(self):
        self.seat(2)
        self.assertEqual(Client(2,'relay').join(self.c),'invalid')
        self.seat(2,lane='store')
        self.seat(3)
        self.assertEqual(Client(3,'relay').join(self.c),'invalid')
        self.assertEqual(len(self.r.live),3)

    def test_persisted_sleep_restores_on_restart(self):
        self.c.drop(self.host,101)
        with patch.object(bc,'Archive',return_value=self.c.archive):
            other=bc.Coordinator(':memory:',200)
            self.assertEqual(other.rooms['CLOUD'].uid,self.r.uid)
            other.tick(402)
            self.assertEqual(len(other.rooms),0)

    def test_30_minute_simulation_32_seats_rotation_and_reconnects(self):
        # Use wall-clock values supplied to the production coordinator. Keep
        # the same room and the same seats over 1,800 heartbeats per player.
        group=[self.host]+[self.seat(i) for i in range(2,33)]
        owner=self.host.peer_id
        for second in range(1,1801):
            at=100+second
            for index,p in enumerate(group):
                self.pulse(p,at,lag=(30,250,300,400)[index%4],stats={'p95':40+index})
            if second%90==0:
                i=second//90
                before=self.r.term
                leader=self.r.live[self.r.host]
                self.c.command(leader,dict(op='transfer',term=before,next=group[i].peer_id),at)
                self.assertEqual(self.r.term,before+1)
                self.c.drop(leader,at)
                replacement=self.seat(leader.n,at+.25)
                group[leader.n-1]=replacement
                self.c.drop(leader,at+.3,True)
                self.assertIs(self.r.live[leader.peer_id],replacement)
            self.c.tick(at+.4)
            self.assertEqual(self.r.owner,owner)
            self.assertEqual(len(self.r.seats),32)
            self.assertEqual(len(self.r.live),32)
            self.assertIn(self.r.host,self.r.live)
            for p in group:
                p.events.clear()
        self.assertEqual(self.r.term,21)
        self.c.archive.prune(1901+86400)
        self.assertEqual(self.c.archive.db.execute('SELECT count(*) FROM stats').fetchone()[0],0)

    def test_20_abrupt_losses_and_expired_grants_cannot_undo_takeover(self):
        group=[self.host,self.seat(2),self.seat(3)]
        at=100
        for cycle in range(20):
            old=self.r.live[self.r.host]
            prev=self.r.term
            for p in group:
                self.pulse(p,at,lag=(30,250,300,400)[cycle%4])
            self.c.drop(old,at+.01)
            self.c.tick(self.r.lease-.01)
            self.assertEqual(self.r.term,prev)
            at=self.r.lease+.1
            self.c.tick(at)
            self.assertEqual(self.r.term,prev+1)
            self.assertNotEqual(self.r.host,old.peer_id)
            self.assertEqual(self.r.owner,self.host.peer_id)
            group[old.n-1]=self.seat(old.n,at)
            self.c.command(old,dict(op='transfer',term=prev,next=old.peer_id),at)
            self.assertEqual(self.r.term,prev+1)
            at+=.5

if __name__=='__main__':
    unittest.main()
