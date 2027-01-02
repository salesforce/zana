import json,subprocess,pathlib,sys,os,shutil
b=pathlib.Path(__file__).resolve().parent
loader=subprocess.check_output(['node','-p',"require.resolve('tsx')"],cwd=b,text=True).strip()
def cmd(provider,arm,seed,log,prompt):
 server=[shutil.which('node'),'--import',loader,str(b/'client.mjs'),provider,arm,str(seed),str(log)]
 env=os.environ.copy()
 if provider=='codex': return server+[prompt],env
 if provider=='claude':
  return ['claude','-p',prompt,'--output-format','json','--tools','','--strict-mcp-config','--mcp-config',json.dumps({'mcpServers':{'zanabench':{'command':server[0],'args':server[1:]}}}),'--allowedTools','mcp__zanabench','--permission-mode','dontAsk','--no-session-persistence','--effort','low'],env
 env['OPENCODE_CONFIG_CONTENT']=json.dumps({'permission':{'*':'deny','zanabench_*':'allow'},'share':'disabled','mcp':{'zanabench':{'type':'local','command':server,'enabled':True}}})
 return ['opencode','run','--format','json','-m',os.environ['ZANA_BENCH_MODEL'],prompt],env

import signal,tempfile,time,re
prefix='Use only the Zana tools provided for this synthetic project. Do not run shell commands, access external services or modify anything. '
prompts={'simple':'How many schedules are enabled? Reply with the integer only.', 'join':'Which enabled schedule has the most unresolved runs? Request up to 100 runs. Count every open run and exclude disabled schedules. Reply only NAME=COUNT.', 'intersect':'Count Library documents tagged with BOTH review and performance. Return only the integer.'}
oracle=json.loads(subprocess.check_output(['node','--import',loader,'offline.mjs','--oracle'],cwd=b,text=True))
def launch(args,env,cwd,timeout=85):
 p=subprocess.Popen(args,cwd=cwd,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,stdin=subprocess.DEVNULL,start_new_session=True)
 try: out,err=p.communicate(timeout=timeout)
 except subprocess.TimeoutExpired:
  os.killpg(p.pid,signal.SIGTERM)
  try:p.wait(3)
  except subprocess.TimeoutExpired:
   os.killpg(p.pid,signal.SIGKILL)
   p.wait()
  raise
 if not out:raise RuntimeError('No provider response')
 return out.decode()
def run(provider,arm,seed,task):
 prompt,expected=prompts[task],oracle[seed][task]
 with tempfile.TemporaryDirectory(prefix='zana-read-test-') as tmp:
  cwd=pathlib.Path(tmp)
  log=cwd/'measure.log'
  started=time.monotonic(); epoch=time.time()*1000
  try:
   args,env=cmd(provider,arm,seed,log,prefix+prompt)
   if arm=='read-control':
    args[args.index('--tools')+1]='Read'
    args.insert(args.index('--permission-mode'),'Read')
    args[2]+=' You may use Read only for a saved tool result returned by the fixture.'
   out=launch(args,env,cwd)
   ms=round((time.monotonic()-started)*1000)
   events=[json.loads(l) for l in log.read_text().splitlines()] if log.exists() else []
  finally: log.unlink(missing_ok=True)
  if provider=='claude':
   x=json.loads(out);u=x['usage'];a=x.get('result','');model=next(iter(x['modelUsage']),'none')
   fresh=u['input_tokens']+u.get('cache_creation_input_tokens',0);cached=u.get('cache_read_input_tokens',0);output=u['output_tokens'];total=fresh+cached+output
   status=x['subtype']
  elif provider=='opencode':
   xs=[json.loads(l) for l in out.splitlines() if l.startswith('{')]
   p=[x['part'] for x in xs if x['type']=='step_finish'];a=next((x['part']['text'] for x in reversed(xs) if x['type']=='text'),'')
   model=os.environ['ZANA_BENCH_MODEL'].split('/')[-1];status=p[-1]['reason'] if p else 'error'
   ts=[v['tokens'] for v in p];total=sum(t['total'] for t in ts);cached=sum(t['cache']['read'] for t in ts);fresh=sum(t['input']+t['cache']['write'] for t in ts);output=total-fresh-cached
  else:
   x=json.loads(out);u=x['usage'];a=x['answer'];model=x['model'];status=x['status'];total=u['totalTokens'];cached=u['cachedInputTokens'];fresh=u['inputTokens']-cached;output=u['outputTokens']
  meta=events.pop(0)
  reads=[r for e in events if e['success'] for r in e['reads']]
  evidence=('library_list' in reads) if task=='intersect' else ('schedule_list' in reads and (task=='simple' or 'schedule_runs' in reads))
  success=status in ['success','completed','stop']
  clean_model=model.split('/')[-1]
  if not re.fullmatch(r'[a-zA-Z0-9._:-]{1,96}',clean_model) or clean_model.startswith(('sk-','AIza')):clean_model='redacted'
  if status not in ['success','completed','stop','failed','interrupted','error']:status='other'
  return dict(**meta,model=clean_model,status=status,correct=bool(evidence and success and a.strip()==expected),exact=a.strip()==expected,lastLine=bool(evidence and success and a.strip().split('\n')[-1].strip()==expected),evidence=evidence,ms=ms,total=total,fresh=fresh,cached=cached,output=output,firstResultMs=round(events[0]['at']-epoch) if events else None,events=events,bytes=sum(e['bytes'] for e in events),reads=len(reads),repeatReads=len(reads)-len(set(reads)),expected=expected)

def trial(arm,seed,task,position):
 row=dict(schemaVersion=1,provider=provider,arm=arm,seed=seed,task=task,position=position,passIndex=cycle)
 try:row.update(run(provider,arm,seed,task))
 except Exception as e:row.update(correct=False,error=type(e).__name__)
 print(json.dumps(row),flush=True)

if __name__=='__main__':
 if len(sys.argv)!=3 or sys.argv[1]!='--live' or sys.argv[2] not in ('codex','claude','opencode'):
  raise SystemExit('Use --live and a client name to opt in.')
 provider=sys.argv[2]
 arms=['direct','code-only','reduced']
 if os.environ.get('ZANA_BB_BUNDLE'):arms.append('bb-structured')
 else:print('SKIP missing ZANA_BB_BUNDLE',file=sys.stderr)
 if os.environ.get('ZANA_BENCH_CATALOG'):
  arms=['code-only','discover']
 for cycle in range(2 if os.environ.get('ZANA_BENCH_REPEAT')=='1' else 1):
  for seed in [0,1]:
   for i,task in enumerate(prompts):
    for j in range(len(arms)):
     trial(arms[((i+j+cycle)*(1 if seed==0 else -1))%len(arms)],seed,task,j)
   if provider=='claude' and 'direct' in arms:trial('read-control',seed,'intersect',len(arms))
