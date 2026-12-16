#!/usr/bin/python3
# keys.py <rundir>...: drawer-type per key (reps 1-4): real key-press handler ms and the redraw px + frame ms of the frame that follows it
# Needs PROBE_MUTTER_PROFILE=1 runs; newer runs name the scenario drawer-type-text-paint.
import sys,json,os
sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
import syscap
for p in sys.argv[1:]:
    I=json.load(open(p+'/interactions.json')); M=syscap.read(p+'/mutter.syscap')['marks']
    ev=[(t,d) for t,d,g,n,msg,pid in M if n.startswith('Clutter::Stage::process_event')]
    rd=[(t,d,msg) for t,d,g,n,msg,pid in M if n.startswith('Meta::StageImpl::redraw_view')]
    rl=[(t,d) for t,d,g,n,msg,pid in M if n.startswith('Clutter::Stage::maybe_relayout')]
    print(p)
    for k in range(1,9):
        rows=[]
        for i in I:
            if i['scenario'] not in ('drawer-type','drawer-type-text-paint') or i['sub']!=f'key:{k}' or i['rep']==0: continue
            t0=i['t0_us']*1000
            c=[(t,d) for t,d in ev if t0<=t<=t0+70e6]
            if not c: continue
            t,d=max(c,key=lambda x:x[1])
            r=[(tt,dd,m) for tt,dd,m in rd if t+d<=tt<=t+d+25e6]
            l=[dd for tt,dd in rl if t+d<=tt<=t+d+25e6]
            px=int(r[0][2].split()[0]) if r else 0
            rows.append((d/1e6,(l[0]/1e6 if l else 0),(r[0][1]/1e6 if r else 0),px))
        print(f'  key:{k} handler ms '+' '.join(f'{a:5.1f}' for a,b,c,d in rows)+' | relayout '+' '.join(f'{b:4.1f}' for a,b,c,d in rows)+' | redraw ms '+' '.join(f'{c:4.1f}' for a,b,c,d in rows)+' | px '+' '.join(f'{d:7d}' for a,b,c,d in rows))
