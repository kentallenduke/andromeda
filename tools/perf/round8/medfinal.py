# medfinal.py <outdir of abfinal.sh>: warm and first medians of before / now / stock; also writes final.json there.
import subprocess,re,json,sys,os,statistics as st
b=os.path.join(sys.argv[1],'')
REPORT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','probe_report.py')
def get(d):
    out=subprocess.run(['python3',REPORT,d,'--compare',d],capture_output=True,text=True).stdout
    return {(m[1],m[2]):(float(m[3]),float(m[4])) for l in out.splitlines() if (m:=re.match(r'(\S+)\s+(\S+)\s+stage-update\s+([\d.]+) / ([\d.]+)',l))}
D={c:[get(f'{b}{c}-{i}') for i in (1,2,3)] for c in ('before','now','stock')}
res=[]
for k in D['now'][0]:
    w={c:[x[k][1] for x in D[c] if k in x] for c in D}; c0={c:[x[k][0] for x in D[c] if k in x] for c in D}
    f=lambda v: f'{st.median(v):6.1f}' if v else '     -'
    g=lambda v: '/'.join(f'{x:.0f}' for x in v)
    print(f'{k[0]:24}{k[1]:17} warm before {f(w["before"])} now {f(w["now"])} stock {f(w["stock"])}  [{g(w["before"])} | {g(w["now"])} | {g(w["stock"])}]  first before {f(c0["before"])} now {f(c0["now"])} stock {f(c0["stock"])}')
    res.append([*k]+[round(st.median(w[c]),1) if w[c] else None for c in ('before','now','stock')]+[round(st.median(c0[c]),1) if c0[c] else None for c in ('before','now','stock')])
json.dump(res,open(b+'final.json','w'))
