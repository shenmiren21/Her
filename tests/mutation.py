"""Run one isolated change at a time. Never modify the working tree."""
import pathlib,subprocess,tempfile,shutil,hashlib
root=pathlib.Path(__file__).resolve().parents[1]
cases=[
 ('store.go','AND seq>=?','AND seq>?'),
 ('gateway.go','if out.Len() == 0 {','if out.Len() < 0 {'),
 ('backup.go','RuneCountInString(password) < 10','RuneCountInString(password) <= 10'),
 ('web/desktop.js','filter(x=>x.ownerId!=null?x.ownerId===config.contactIds?.[person]:x.person===person)','filter(x=>true)'),
 ('web/desktop.js','a.time===b.time&&',''),
 ('web/ui.js','terms.every(t=>hay.includes(t))','terms.some(t=>hay.includes(t))'),
 ('web/desktop.js','data.views.length<2','data.views.length<=2'),
 ('web/desktop.js','rows.length-start<24','rows.length-start<=24')]
def hashes():
 return {p:hashlib.sha256((root/p).read_bytes()).hexdigest() for p,_,_ in cases}
def test(work):
 outputs=[]
 for cmd in [['node','tests/frontend.cjs'],['go','test','-buildvcs=false','-count=1','-timeout','90s','./...']]:
  r=subprocess.run(cmd,cwd=work,capture_output=True,text=True,timeout=150)
  if r.returncode:
   msg=r.stdout+r.stderr
   if 'build failed' in msg or ('AssertionError' not in msg and '--- FAIL:' not in msg):raise RuntimeError(msg[:800])
   outputs.append(msg[:500])
 return outputs
initial=hashes()
with tempfile.TemporaryDirectory(prefix='her-test-') as temp:
 work=pathlib.Path(temp)/'desktop'
 shutil.copytree(root,work,ignore=shutil.ignore_patterns('build','.git','*.db*','.env*'))
 baseline=test(work)
 if baseline:raise RuntimeError(baseline)
 print('Baseline PASS',flush=True)
 for i,(path,old,new) in enumerate(cases,1):
  f=work/path
  original=f.read_bytes()
  if original.count(old.encode())!=1:raise ValueError(old)
  try:
   f.write_bytes(original.replace(old.encode(),new.encode()))
   fails=test(work)
   print('M%d'%i,'CAUGHT' if fails else 'MISSED',fails,flush=True)
  finally:
   f.write_bytes(original)
  assert f.read_bytes()==original
assert initial==hashes()
print('Temporary tree removed; source SHA256 unchanged',flush=True)
