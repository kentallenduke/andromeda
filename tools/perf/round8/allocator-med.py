# allocator-med.py <outdir of allocator.sh>: warm and first medians, allocator setting off -> on.
import subprocess,re,sys,os,statistics as st
b=os.path.join(sys.argv[1],'int-')
REPORT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','probe_report.py')
def get(d):
    out=subprocess.run(['python3',REPORT,d,'--compare',d],capture_output=True,text=True).stdout
    return {(m[1],m[2]):(float(m[3]),float(m[4])) for l in out.splitlines() if (m:=re.match(r'(\S+)\s+(\S+)\s+stage-update\s+([\d.]+) / ([\d.]+)',l))}
D={c:[get(f'{b}{c}-{i}') for i in (1,2,3)] for c in ('off','on')}
g=lambda v:'/'.join(f'{x:.1f}' for x in v)
for k in D['off'][0]:
    r=[]
    for ix in (1,0):
        v={c:[x[k][ix] for x in D[c] if k in x] for c in D}
        if v['off'] and v['on']: r.append(f'{st.median(v["off"]):6.1f} -> {st.median(v["on"]):6.1f} [{g(v["off"])} | {g(v["on"])}]')
    print(f'{k[0]:22}{k[1]:16} warm {r[0]}  first {r[1] if len(r)>1 else ""}')
