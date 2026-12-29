"""Protocol 20 coordination. No listener here: bc_signal owns the sockets.
Only committed, bounded checkpoints go to disk; no simulation on the coordinator.
"""
import asyncio
import base64
import hashlib
import json
import hmac
import os
import re
import secrets
import sqlite3
import time
import zlib
from pathlib import Path

VERSION = 20
LIMIT = 32
HOLD = 60
RESUME = 300
CHUNK = 12000
MAX_PACKED = 512 * 1024
MAX_RAW = 3 * 1024 * 1024
MAX_CELLS = 65536
IDENTITY = re.compile(r'bc_[a-f0-9]{16}')
TICKET = re.compile(r't_[a-f0-9]{32}')


def wire(obj):
    return json.dumps(obj, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def tell(recipient, op, **fields):
    if recipient and not recipient.closed:
        recipient.send_text(wire(dict(k='control', op=op, **fields)))


def bounded(x, limit=10000):
    return x if type(x) in (int, float) and 0 <= x <= limit else 0


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def pack_state(raw, previous=None):
    # Called off the event loop. Validate before replacing any committed state.
    if raw[:1]==b'{':
        body=raw
    else:
        inflater = zlib.decompressobj()
        body = inflater.decompress(raw, MAX_RAW + 1)
        if len(body) > MAX_RAW or not inflater.eof or inflater.unused_data:
            raise ValueError('size')
    doc = json.loads(body)
    if not isinstance(doc, dict) or not isinstance(doc.get('config'), dict):
        raise ValueError('state')
    cfg = doc['config']
    if (not isinstance(cfg.get('epoch'), str) or not 1 <= len(cfg['epoch']) <= 96 or
            type(cfg.get('generation')) is not int or cfg['generation'] < 1 or
            not isinstance(doc.get('players'), list) or not 1 <= len(doc['players']) <= 63 or
            not isinstance(doc.get('cells'), list) or len(doc['cells']) > MAX_CELLS):
        raise ValueError('state')
    key = (cfg['epoch'], cfg['generation'])
    cells = {}
    if previous:
        old = json.loads(zlib.decompress(previous))
        old_key = (old['config']['epoch'], old['config']['generation'])
        if old_key[0] != key[0] or old_key[1] > key[1]:
            raise ValueError('stale')
        if doc.get('base'):
            if old_key != key or doc['base'] != old['rev']:
                raise ValueError('base')
            cells = {tuple(c[:3]): c for c in old['cells']}
            if not doc.get('playersFull', True):
                people = {r['id']: r for r in old['players']}
                for r in doc['players']:
                    people[r['id']] = r
                doc['players'] = [people[i] for i in doc['ids']]
    elif doc.get('base'):
        raise ValueError('base')
    for c in doc['cells']:
        if not isinstance(c, list) or len(c) != 5 or not all(type(n) is int and 0 <= n <= 0xffffffff for n in c):
            raise ValueError('cell')
        cells[tuple(c[:3])] = c
    if len(cells) > MAX_CELLS or len(doc['players']) > 63:
        raise ValueError('size')
    doc.update(cells=list(cells.values()), base=0, playersFull=True)
    body = wire(doc).encode()
    compressed = zlib.compress(body, 2)
    if len(body)>MAX_RAW or len(compressed)>MAX_PACKED:
        raise ValueError('size')
    return compressed


class Archive:
    def __init__(self, path):
        if path != ':memory:':
            Path(path).parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, timeout=.3)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
            PRAGMA cache_size=-768;
            CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY, expires REAL, meta TEXT);
            CREATE TABLE IF NOT EXISTS saves(uid TEXT, slot INTEGER, rev INTEGER,
              stamp REAL, digest TEXT, body BLOB, PRIMARY KEY(uid, slot));
            CREATE TABLE IF NOT EXISTS stats(stamp REAL, diagnostic TEXT, report TEXT);
            CREATE INDEX IF NOT EXISTS age ON stats(stamp);
        """)

    def remember(self, room, now):
        info = {k: getattr(room,k) for k in ('uid','version','host','term','owner','seats','order','sleep','lease','last_switch',
                                          'voters','view','change','retired')}
        expiry = room.sleep or now+RESUME
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO rooms VALUES(?,?,?)', (room.code, expiry, wire(info)))

    def read(self, uid):
        for rev, stamp, digest, body in self.db.execute(
                'SELECT rev,stamp,digest,body FROM saves WHERE uid=? ORDER BY rev DESC',(uid,)):
            if checksum(body) == digest:
                return rev, stamp, body
        return 0, 0, None

    def save(self, uid, rev, stamp, body):
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO saves VALUES(?,?,?,?,?,?)',
                            (uid,rev % 2,rev,stamp,checksum(body),body))

    def forget(self, room):
        with self.db:
            self.db.execute('DELETE FROM rooms WHERE code=?',(room.code,))
            self.db.execute('DELETE FROM saves WHERE uid=?',(room.uid,))

    def prune(self, now):
        with self.db:
            self.db.execute('DELETE FROM stats WHERE stamp<?',(now-86400,))
            self.db.execute('DELETE FROM stats WHERE rowid <= (SELECT max(rowid) FROM stats)-50000')


class Room:
    def __init__(self, code, version, now):
        self.code, self.version = code, version
        self.uid = secrets.token_hex(12)
        self.term = self.rev = self.stamp = self.sleep = 0
        self.lease = now
        self.owner = self.host = ''
        self.seats, self.live, self.aux, self.metrics = {}, {}, {}, {}
        self.order = []
        self.upload = None
        self.writing = False
        self.routes = {}
        self.last_commit = now
        self.excluded = {}
        self.hints = []
        self.last_witness=0
        self.handoffs=0
        self.upgrade=None
        self.last_switch=None
        self.last_offer=None
        # Negotiated per room so older, build-locked rooms keep their leases.
        self.voters=None
        self.view=0
        self.change=None
        self.retired=[]
        self.reports={}

    def decide(self, commit):
        proposal=self.upgrade
        if not proposal:
            return
        self.upgrade=None
        proposal['done'].set()
        for peer in list(self.live.values()):
            tell(peer,'roundDecision',uid=self.uid,term=self.term,nonce=proposal['nonce'],
                 generation=proposal['generation'],build=self.version,commit=commit)

    def duration(self):
        return max(3, min(12, 2+3*self.metrics.get(self.host,{}).get('lag',0)/1000))

    def rank(self, now, skip=''):
        def score(i):
            q = self.metrics.get(i,{})
            return (self.excluded.get(i,0)>now, not q.get('ready'), q.get('hidden',False),
                    q.get('queued',False), not q.get('warm'), i not in self.hints,
                    self.hints.index(i) if i in self.hints else 32,
                    q.get('cost',9999), list(self.seats).index(i))
        return sorted((i for i,p in self.live.items() if i!=skip and not p.closed and
                       now-self.metrics.get(i,{}).get('at',0)<8), key=score)

    def grant(self, who, now, term=None):
        self.decide(False)
        if self.host and who and self.host!=who:
            self.handoffs+=1
        self.host = who
        self.term = term if term is not None else self.term+1
        self.reports.clear()
        self.lease = now + self.duration()
        self.routes.clear()
        self.upload = None
        self.hints = []
        self.last_witness=0
        self.order = self.rank(now,who)[:3]

    def announce(self, now, peer=None):
        data = dict(uid=self.uid, host=self.host, term=self.term, owner=self.owner,build=self.version,
                    members=list(self.seats), online=list(self.live), order=self.order,
                     rev=self.rev, age=int((now-self.stamp)*1000) if self.rev else -1)
        if self.voters is not None:
            data.update(voters=self.voters,view=self.view,change=self.change and self.change['id'])
        for p in [peer] if peer else self.live.values():
            tell(p, 'state', **data)

    def renew(self, peer, msg, now):
        if self.host!=peer.peer_id or msg.get('term')!=self.term or self.lease<=now:
            return
        duration = self.duration()
        self.lease = now+duration
        tell(peer,'renewed',term=self.term,echo=msg.get('echo'),ms=int(duration*1000))


class Coordinator:
    def __init__(self, path, now=None):
        now = time.time() if now is None else now
        self.archive = Archive(path)
        self.rooms, self.pending, self.transfers = {}, set(), set()
        self.last_prune = now
        for code, expires, meta in list(self.archive.db.execute('SELECT * FROM rooms')):
            r = Room(code,'',now)
            r.__dict__.update(json.loads(meta))
            if expires<=now:
                self.archive.forget(r)
                continue
            r.sleep = r.sleep or expires
            # Keep the old grant fenced across restarts, even if its last renewal
            # was newer than the persisted seat list.
            r.lease = max(r.lease,now+12)
            r.rev, r.stamp, _ = self.archive.read(r.uid)
            self.rooms[code] = r

    def persist(self, r, now):
        self.archive.remember(r,now)
        r.last_commit=now

    def membership(self,r,now):
        """Change the electorate only after a majority of the old one has
        stopped issuing votes for the old view. A dropped socket is no vote."""
        if r.voters is None or r.upgrade:
            return
        if not r.change:
            removed=set(r.retired)
            host=r.metrics.get(r.host,{})
            can_add=r.host in r.live and now-host.get('at',0)<3 and host.get('ready')
            add=[i for i in r.live if i not in r.voters and can_add and i in host.get('linked',())
                 and r.metrics[i].get('ready') and now-r.metrics[i]['at']<3]
            if not removed and not add:
                return
            r.change=dict(id=secrets.token_hex(8),add=add,acks=[])
        change=r.change
        yes=set(change['acks'])
        if len(yes.intersection(r.voters))*2>len(r.voters):
            new=[i for i in r.voters if i not in r.retired]
            new.extend(i for i in change['add'] if i in r.live and i not in new)
            if not new:
                new=[i for i in r.live if i in r.seats][:1]
            if not new:
                return
            r.voters=new
            r.view+=1
            r.change=None
            r.retired=[]
            r.reports.clear()
            if r.host not in new:
                order=[i for i in r.rank(now) if i in new]
                # This is the initial nominee only. Clients still require an
                # actual majority over game channels before simulation starts.
                r.grant(order[0] if order else new[0],now)
        self.persist(r,now)
        r.announce(now)

    def report_leader(self,r,i,m,now):
        # Mirror a decision already taken over authenticated peer links.
        # Never infer a majority from a list submitted by a single browser.
        term,host=m.get('term'),m.get('leader')
        if (i not in r.voters or m.get('view')!=r.view or
                type(term) is not int or not r.term<term<=0xffffffff or
                not isinstance(host,str) or host not in r.voters or host not in r.seats):
            return
        r.reports[i]=(term,host,now)
        yes=[j for j,(t,h,at) in r.reports.items() if j in r.live and j in r.voters and
             now-at<3 and (t,h)==(term,host)]
        if len(yes)*2>len(r.voters):
            if r.change:
                r.change=None
                r.view+=1
            r.grant(host,now,term)
            self.persist(r,now)
            r.announce(now)

    def release(self):
        # The publisher writes this small pointer last. Peers never choose
        # download URLs or supply code to the coordinator.
        try:
            path=Path(os.environ.get('BC_RELEASE_FILE',Path(__file__).resolve().parents[1] / 'dist' / 'release.json'))
            if path.stat().st_size>4096:
                return None
            obj=json.loads(path.read_bytes())
            if isinstance(obj,dict) and isinstance(obj.get('build'),str) and re.fullmatch(r'[0-9]{8}-[0-9]{1,8}',obj['build']) and all(
                    isinstance(obj.get(k),str) and re.fullmatch('[0-9a-f]{64}',obj[k]) for k in ('shell','round')):
                return {k:obj[k] for k in ('build','shell','round')}
        except (OSError,ValueError):
            pass
        return None

    def upgrade(self,r,i,m,now):
        generation=m.get('generation')
        if type(generation) is not int or not 1<=generation<=2**32-1 or m.get('uid')!=r.uid:
            return
        if m['op']=='roundOffer':
            if i!=r.host or r.upgrade or r.change or r.lease<=now or r.last_offer==(r.term,generation):
                return
            r.last_offer=(r.term,generation)
            if r.live.keys()!=r.seats.keys() or any(
                peer.closed or now-r.metrics.get(j,{}).get('at',0)>3 or not r.metrics[j].get('ready')
                for j,peer in r.live.items()):
                return
            release=self.release()
            if not release or release['build']==r.version or m.get('release')!=release:
                return
            nonce=secrets.token_hex(12)
            r.upgrade=dict(nonce=nonce,generation=generation,release=release,until=now+2.5,done=asyncio.Event(),
                           waiting=set(r.live))
            for peer in list(r.live.values()):
                tell(peer,'roundPrepare',uid=r.uid,term=r.term,generation=generation,
                     nonce=nonce,release=release)
            return
        job=r.upgrade
        if not job or job['nonce']!=m.get('nonce') or generation!=job['generation'] or i not in job['waiting']:
            return
        if (now>=job['until'] or now>=r.lease or m.get('ok') is not True or
                m.get('release')!=job['release'] or r.live.keys()!=r.seats.keys()):
            r.decide(False)
            return
        job['waiting'].remove(i)
        if job['waiting']:
            return
        if self.release()!=job['release'] or any(peer.closed for peer in r.live.values()):
            r.decide(False)
            return
        # The same atomic SQLite row owns the version, room ID, seats, owner
        # and commit decision. Never announce a new version before it is durable.
        old=r.version,r.last_switch
        r.version=job['release']['build']
        r.last_switch=job['nonce']
        try:
            self.persist(r,now)
        except sqlite3.Error:
            r.version,r.last_switch=old
            r.decide(False)
            return
        r.decide(True)
        r.announce(now)

    async def wait_for_round(self,code):
        # Only new admissions wait. Live traffic and all existing seats keep
        # their original channels. No slot is allocated until registration.
        r=self.rooms.get(code)
        job=r and r.upgrade
        if not job:
            return
        try:
            await asyncio.wait_for(job['done'].wait(),timeout=max(0,job['until']-time.time()))
        except asyncio.TimeoutError:
            if r.upgrade is job:
                r.decide(False)

    def register(self, p, msg, now):
        i, ticket = msg.get('from'), msg.get('ticket')
        build=msg.get('build')
        if (msg.get('k')!='register' or msg.get('v')!=VERSION or not isinstance(build,str) or
                not re.fullmatch(r'[\w.-]{1,40}',build) or not isinstance(i,str) or
                not IDENTITY.fullmatch(i) or not isinstance(ticket,str) or not TICKET.fullmatch(ticket)):
            return 'invalid'
        r = self.rooms.get(p.room)
        if r and r.version!=build:
            # A seat may have lost its signaling connection between its vote
            # and the commit. Require the exact staged release and decision;
            # normal seat verification below is still mandatory.
            resume=msg.get('roundResume')
            if (p.lane!='main' or i not in r.seats or not r.last_switch or msg.get('uid')!=r.uid or
                    not isinstance(resume,dict) or resume.get('nonce')!=r.last_switch or
                    resume.get('build')!=r.version):
                return 'version'
        digest = checksum(ticket.encode())
        if r and i in r.seats and not secrets.compare_digest(digest,r.seats[i][0]):
            return 'identity'
        if p.lane!='main':
            if not r or i not in r.live or i not in r.seats or msg.get('uid')!=r.uid:
                return 'identity'
            if p.lane!='store':
                return 'invalid'
            p.peer_id=i
            old=r.aux.get((i,p.lane))
            r.aux[i,p.lane]=p
            if old and old is not p:
                old.close()
            tell(p,'bound',term=r.term)
            return None
        if not r:
            if not msg.get('create'):
                return 'missing'
            if len(self.rooms)>=256:
                return 'busy'
            r = self.rooms[p.room] = Room(p.room,build,now)
            r.owner=i
            if msg.get('peerVoting') is True:
                r.voters=[i]
                r.view=1
        elif msg.get('create') and i not in r.seats:
            return 'exists'
        if r.voters is not None and msg.get('peerVoting') is not True:
            return 'version'
        if i not in r.seats:
            if r.sleep or i in r.retired:
                return 'reserved'
            if len(r.seats)>=LIMIT:
                return 'full'
        r.decide(False)
        p.peer_id=i
        old=r.live.get(i)
        if old and old!=p:
            tell(old,'replaced')
            old.close()
            aux=r.aux.pop((i,'store'),None)
            if aux:
                aux.close()
        if r.sleep:
            for row in r.seats.values():
                row[1]=min(now+HOLD,r.sleep)
            r.sleep=0
        r.seats[i]=[digest,0]
        r.live[i]=p
        r.metrics.setdefault(i,{})['at']=now
        if not r.term:
            r.grant(i,now)
        elif r.voters is None and r.host==i and msg.get('cold') and (r.rev or len(r.live)>1):
            # A fresh page cannot recreate a live match from its local defaults.
            successor=next((j for j in r.rank(now,i) if r.metrics[j].get('ready')),None)
            if successor or r.rev:
                r.grant(successor or i,now)
        self.persist(r,now)
        tell(p,'welcome',uid=r.uid,rev=r.rev,build=r.version)
        r.announce(now)
        r.renew(p,dict(term=r.term,echo=msg.get('echo')),now)
        return None

    def drop(self, p, now, left=False, next_id=None):
        r=self.rooms.get(p.room)
        i=p.peer_id
        if not r or not i:
            return
        if p.lane!='main':
            if r.aux.get((i,p.lane))==p:
                r.aux.pop((i,p.lane))
            return
        if r.live.get(i)!=p:
            return
        r.decide(False)
        r.live.pop(i)
        other=r.aux.pop((i,'store'),None)
        if other:
            other.close()
        if left:
            r.seats.pop(i,None)
            r.metrics.pop(i,None)
            if r.voters and i in r.voters and i not in r.retired:
                r.retired.append(i)
                if not r.change:
                    r.change=dict(id=secrets.token_hex(8),add=[],acks=[])
                # Explicitly leaving surrenders this vote. A timed-out WebSocket
                # never counts as an acknowledgement.
                if i not in r.change['acks']:
                    r.change['acks'].append(i)
        else:
            r.seats[i][1]=now+HOLD
        if not r.seats:
            self.rooms.pop(p.room,None)
            self.archive.forget(r)
            return
        if not r.live:
            r.sleep=now+RESUME
        if left and r.host==i and r.voters is None:
            choices=r.rank(now)
            r.grant(next_id if next_id in choices else next(iter(choices),''),now)
        if r.owner not in r.seats:
            r.owner=r.host if r.host in r.seats else next(iter(r.seats))
        if r.retired:
            self.membership(r,now)
        self.persist(r,now)
        r.announce(now)

    def tick(self,now):
        for r in list(self.rooms.values()):
            if r.upgrade and now>=r.upgrade['until']:
                r.decide(False)
            if r.sleep:
                if r.sleep<=now:
                    self.rooms.pop(r.code,None)
                    self.archive.forget(r)
                continue
            dirty=False
            for i,(_,deadline) in list(r.seats.items()):
                if deadline and deadline<=now and i not in r.live:
                    if r.voters and i in r.voters:
                        # A service partition cannot evict a connected player.
                        # Only a live, quorate host can confirm an absent seat.
                        host=r.metrics.get(r.host,{})
                        if (r.host not in r.live or now-host.get('at',0)>3 or not host.get('confirmed')
                                or i in host.get('linked',())):
                            continue
                        if i not in r.retired:
                            r.retired.append(i)
                    del r.seats[i]
                    r.metrics.pop(i,None)
                    dirty=True
            for i,p in list(r.live.items()):
                if now-r.metrics.get(i,{}).get('at',0)>22:
                    p.close()
                    self.drop(p,now)
            if not r.live:
                continue
            if r.voters is not None and not r.change:
                self.membership(r,now)
            if r.voters is None and (r.lease<=now or not r.host):
                choices=r.rank(now,r.host)
                if choices and (r.metrics[choices[0]].get('ready') or r.rev):
                    r.grant(choices[0],now)
                    dirty=True
                elif r.host in r.live and now-r.metrics[r.host].get('at',0)<3:
                    r.grant(r.host,now)
                    dirty=True
            if r.owner not in r.seats:
                r.owner=r.host if r.host in r.seats else next(iter(r.live))
                dirty=True
            order=r.rank(now,r.host)[:3]
            if order!=r.order:
                r.order=order
                r.announce(now)
            if dirty or now-r.last_commit>=20:
                self.persist(r,now)
            if dirty:
                r.announce(now)
            if r.upload and now-r.upload['at']>15:
                r.upload=None
        if now-self.last_prune>=60:
            self.archive.prune(now)
            self.last_prune=now

    def record_stats(self,r,i,q,data,echo,now):
        window='windowMs' in data
        due=q.get('stats_due',now)
        # Summaries are already spaced by the sender. Allow one late report
        # to arrive close to the next, without doubling the sustained rate.
        if now+(10 if window else 0)<due:
            return
        if window and (type(echo) not in (int,float) or echo==q.get('stats_echo')):
            return
        stats={k:bounded(data.get(k),10000000) for k in
               ('rtt','p95','jitter','loss','queue','ack','stage','route','failures')}
        host=i==r.host
        # A reconnect keeps its anonymous label in this room only. Never
        # copy client-supplied IDs, roles, versions or handoff totals.
        stats.update(build=r.version, client=checksum((r.uid+':'+i).encode())[:10],
                     host=host, term=r.term, transfers=r.handoffs if host else 0,
                     syncHz=bounded(data.get('syncHz' if window else 'fps')))
        ms=bounded(data.get('recovery'),10000000)
        if window:
            duration=bounded(data.get('windowMs'),86400000)
            if duration<10000:
                return
            frames=bounded(data.get('frames'),100000000)
            active=bounded(data.get('activeMs'),86400000)
            stats.update(windowMs=duration,frames=frames,activeMs=active,
                         renderFps=round(1000*frames/active,1) if frames and active else None,
                         frameMaxMs=bounded(data.get('frameMaxMs'),active) if frames and active else None,
                         framesOver100=bounded(data.get('framesOver100'),frames),
                         recoveries=bounded(data.get('recoveries')),recovery=ms)
            for key,limit in (('rttMax',10000),('lossMax',1000)):
                if key in data:
                    stats[key]=bounded(data[key],limit)
        else:
            # Older clients repeat the last recovery time on every heartbeat.
            stats.update(renderFps=None,recovery=ms if ms!=q.get('last_recovery') else 0)
        q['stats_due']=max(due,now)+10
        try:
            with self.archive.db:
                self.archive.db.execute('INSERT INTO stats VALUES(?,?,?)',(now,r.uid[:10],wire(stats)))
        except sqlite3.Error:
            # Diagnostics must not disconnect a player or interrupt lease renewal.
            return
        if host:
            r.handoffs=0
        if window:
            q['stats_echo']=echo
        else:
            q['last_recovery']=ms

    def command(self,p,m,now):
        r=self.rooms.get(p.room)
        i=p.peer_id
        if not r or r.live.get(i)!=p:
            return
        op=m.get('op')
        if r.voters is not None:
            if op=='viewAck':
                if r.change and m.get('id')==r.change['id'] and m.get('view')==r.view and i in r.voters:
                    if i not in r.change['acks']:
                        r.change['acks'].append(i)
                        self.membership(r,now)
                return
            if op=='elected' or op=='pulse' and m.get('term')!=r.term:
                r.metrics[i]['at']=now
                self.report_leader(r,i,m,now)
                if m.get('term')!=r.term:
                    r.announce(now,p)
                return
            if op in ('transfer','witness'):
                return
        if op=='leave':
            if m.get('term')!=r.term and i==r.host:
                return
            self.drop(p,now,True,m.get('next'))
            p.close()
            return
        if m.get('term')!=r.term:
            r.announce(now,p)
            return
        if op in ('roundOffer','roundVote'):
            self.upgrade(r,i,m,now)
        elif op=='pulse':
            q=r.metrics[i]
            q.update(at=now,ready=m.get('ready') is True,warm=m.get('warm') is True,
                     hidden=m.get('hidden') is True,queued=m.get('queued') is True,
                     lag=bounded(m.get('lag')),cost=bounded(m.get('cost')))
            if i==r.host:
                if r.voters is not None:
                    linked=m.get('linked')
                    q['linked']=[j for j in linked[:LIMIT] if isinstance(j,str) and j in r.seats] if isinstance(linked,list) else []
                    q['confirmed']=m.get('leader')==i and m.get('view')==r.view
                    if q['confirmed'] and r.lease<=now:
                        r.lease=now+r.duration()
                hints=m.get('order')
                if isinstance(hints,list):
                    r.hints=[j for j in hints[:3] if isinstance(j,str) and j in r.live and j!=i]
                r.renew(p,m,now)
            tell(p,'clock',term=r.term,echo=m.get('echo'),rev=r.rev,
                  age=int((now-r.stamp)*1000) if r.rev else -1)
            pending=m.get('roundPending')
            if isinstance(pending,str) and len(pending)==24 and not r.upgrade:
                tell(p,'roundDecision',uid=r.uid,term=r.term,nonce=pending,
                     build=r.version,commit=r.last_switch==pending)
            if isinstance(m.get('stats'),dict):
                self.record_stats(r,i,q,m['stats'],m.get('echo'),now)
        elif op=='witness' and r.host in r.seats and i!=r.host and now<r.lease:
            ts=m.get('ts')
            if type(ts) is not int or ts<=r.last_witness or abs(now*1000-ts)>30000:
                return
            key=bytes.fromhex(r.seats[r.host][0])
            proof=hmac.digest(key, f'{r.uid}:{r.term}:{ts}'.encode(),'sha256').hex()
            if not isinstance(m.get('sig'),str) or not hmac.compare_digest(proof,m['sig']):
                return
            r.last_witness=ts
            duration=r.duration()
            r.lease=now+duration
            if r.host not in r.live:
                r.seats[r.host][1]=now+HOLD
            ms=int(duration*1000)
            receipt=hmac.digest(key,f'ack:{r.uid}:{r.term}:{ts}:{ms}'.encode(),'sha256').hex()
            tell(p,'witness',term=r.term,ts=ts,ms=ms,receipt=receipt)
        elif op=='transfer' and i==r.host and now<r.lease:
            who=m.get('next')
            if who in r.rank(now,i) and r.metrics[who].get('ready'):
                r.excluded[i]=now+60
                r.grant(who,now)
                self.persist(r,now)
                r.announce(now)
            else:
                tell(p,'declined',term=r.term)
        elif op=='via' and i!=r.host and r.host in r.live:
            via=m.get('peer')
            trial=m.get('trial','')
            if not isinstance(trial,str) or (trial and not re.fullmatch(r'aux_[a-zA-Z0-9_-]{1,80}',trial)):
                return
            if isinstance(via,str) and via not in (i,r.host) and via in r.live:
                # Endpoints share a temporary authentication key; the forwarding
                # browser sees neither it nor the players' seat credentials.
                slot=(i,via)
                # Retries on one RTC connection are idempotent. Reconnecting
                # through the same helper starts a distinct sequence space.
                if (slot not in r.routes or r.routes[slot][2]!=trial or
                        (not trial and now-r.routes[slot][1]>60)):
                    r.routes[slot]=(secrets.token_hex(32),now,trial)
                key=r.routes[slot][0]
                tell(p,'via',peer=r.host,via=via,key=key,term=r.term,trial=trial)
                tell(r.live[r.host],'via',peer=i,via=via,key=key,term=r.term,trial=trial)
                tell(r.live[via],'bridge',peer=i,host=r.host,term=r.term,trial=trial)

    async def store(self,p,m,now):
        r=self.rooms.get(p.room)
        if not r or r.aux.get((p.peer_id,'store'))!=p or m.get('term')!=r.term:
            return
        if m.get('op')=='pull':
            if not r.rev or p in self.transfers or len(self.transfers)>=6:
                tell(p,'empty')
                return
            self.transfers.add(p)
            try:
                rev,stamp,body=self.archive.read(r.uid)
                if not body:
                    tell(p,'empty')
                    return
                tell(p,'begin',term=r.term,rev=rev,size=len(body),hash=checksum(body),age=int((now-stamp)*1000))
                for at in range(0,len(body),CHUNK):
                    if p.closed or r.term!=m['term']:
                        return
                    p.send_frame(2,body[at:at+CHUNK])
                    await p.writer.drain()
                tell(p,'end',rev=rev,term=r.term)
            finally:
                self.transfers.discard(p)
            return
        if p.peer_id!=r.host or now>=r.lease:
            return
        if m.get('op')=='put':
            if (r.writing or type(m.get('size')) is not int or not 1<=m['size']<=MAX_PACKED or
                    sum(bool(q.upload or q.writing) for q in self.rooms.values())>=6 or
                    now-r.stamp<.35 or m.get('base') not in (0,r.rev)):
                tell(p,'retry',rev=r.rev)
                return
            r.upload=dict(peer=p,size=m['size'],digest=m.get('hash'),at=now,data=bytearray())
        elif m.get('op')=='commit' and r.upload and r.upload['peer']==p:
            u,r.upload=r.upload,None
            if len(u['data'])!=u['size'] or checksum(u['data'])!=u['digest']:
                tell(p,'retry',rev=r.rev)
                return
            r.writing=True
            try:
                prev=self.archive.read(r.uid)[2] if r.rev else None
                body=await asyncio.to_thread(pack_state,bytes(u['data']),prev)
                if self.rooms.get(p.room)!=r or r.term!=m['term'] or r.aux.get((p.peer_id,'store'))!=p:
                    return
                self.archive.save(r.uid,r.rev+1,now,body)
                r.rev+=1
                r.stamp=now
                tell(p,'saved',rev=r.rev,term=r.term)
            except (KeyError,TypeError,ValueError,OverflowError,RecursionError,zlib.error,sqlite3.Error):
                tell(p,'retry',rev=r.rev)
            finally:
                r.writing=False

    def chunk(self,p,data):
        r=self.rooms.get(p.room)
        u=r.upload if r else None
        if u and u['peer']==p and len(data)<=16384 and len(u['data'])+len(data)<=u['size']:
            u['data'].extend(data)
