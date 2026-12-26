import json,glob,os
from math import comb
S=os.path.dirname(os.path.abspath(__file__)); same=tot=0
print("faction      n  win off->on  wave off->on  only-off only-on  p")
rows=[json.loads(l) for l in open(S+'/results.jsonl')]
for f in sorted({r['f'] for r in rows}):
    R=[r for r in rows if r['f']==f]
    for r in R:
        if 'head' in r: tot+=1; same+= r['head']==r['off']
    a=[r['off'][0]=='win' for r in R]; b=[r['on'][0]=='win' for r in R]
    x=sum(i and not j for i,j in zip(a,b)); y=sum(j and not i for i,j in zip(a,b)); n=x+y
    pv=min(1,2*sum(comb(n,k) for k in range(min(x,y)+1))/2**n) if n else 1
    err=sum(r[k][0]=='error' for r in R for k in('off','on'))
    print(f"{R[0]['f']:11}{len(R):4} {sum(a):4}->{sum(b):4}  {sum(r['off'][1] for r in R)/len(R):5.1f}->{sum(r['on'][1] for r in R)/len(R):5.1f} {x:6} {y:6}   {pv:.3f} err{err}")
print('refactor identical to old engine:',same,'/',tot)
