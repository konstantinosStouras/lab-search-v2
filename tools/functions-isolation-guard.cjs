/* Exercise the actual callable handlers against an isolated transactional store.
   No credentials, network, emulators or production data are used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const sourceFile = path.resolve(__dirname, '../_functions/functions/index.js');
const sourceRequire = createRequire(sourceFile);
const docs = new Map(), writes=[];
const clone = x => x == null ? x : JSON.parse(JSON.stringify(x));
const merge = (a,b) => {
  const out=clone(a)||{};
  for(const [k,v]of Object.entries(b))out[k]=v&&typeof v==='object'&&!Array.isArray(v)?merge(out[k],v):clone(v);
  return out;
};
const snap=key=>({exists:docs.has(key),data:()=>clone(docs.get(key))});
function ref(key){return {path:key,get:async()=>snap(key),set:async(value,opts)=>{
  docs.set(key,opts?.merge?merge(docs.get(key),value):clone(value));writes.push(key);
},collection:segment=>({doc:id=>ref(key+'/'+segment+'/'+id)})};}
let previous=Promise.resolve();
const db={collection:name=>({doc:id=>ref(name+'/'+id)}),runTransaction:handler=>{
  const work=previous.then(async()=>{
    const pending=[];
    const result=await handler({get:async target=>snap(target.path),set:(target,value,opts)=>pending.push([target,value,opts])});
    for(const [target,value,opts]of pending)await target.set(value,opts);
    return result;
  });
  previous=work.catch(()=>{});return work;
}};
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
const context={console,exports:{},process:{env:{}},setTimeout:cb=>{queueMicrotask(cb);return 1;},clearTimeout:()=>{},
  require:name=>{
    if(name==='firebase-functions/v2/https')return {onCall:(options,fn)=>fn||options,HttpsError};
    if(name==='firebase-functions/v2')return {setGlobalOptions:()=>{}};
    if(name==='firebase-functions/logger')return {info:()=>{},warn:()=>{},error:()=>{}};
    if(name==='firebase-admin')return {initializeApp:()=>{},firestore:()=>db};
    return sourceRequire(name);
  }};
vm.createContext(context);
vm.runInContext(fs.readFileSync(sourceFile,'utf8')+'\nexports.__guard={requireOwner,appendEvent};',context,{filename:sourceFile});
const fn=context.exports;
const req=(uid,runId,code,extra={})=>({auth:uid?{uid}:null,data:{runId,code,...extra}});
const denied=(promise,code='permission-denied')=>assert.rejects(promise,e=>e.code===code);
async function seedRun(id,patch={}){docs.set('runs/'+id,{status:'open',serverMode:true,ops:{entryOpen:true,rosterMode:'open'},...patch});}
(async()=>{
  assert.deepEqual(Object.keys(fn).filter(k=>!k.startsWith('__')).sort(),['act','claimCode','debriefRound','nominate','resumePlatformParticipant','startRound'],'exact deployment surface is unchanged');
  await seedRun('run1');await seedRun('run2');
  await denied(fn.claimCode(req(null,'run1','S')), 'unauthenticated');
  await denied(fn.claimCode(req('a','bad/run','S')), 'invalid-argument');
  const race=await Promise.allSettled(Array.from({length:24},(_,i)=>fn.claimCode(req('u'+i,'run1','SHARED'))));
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1,'only one simultaneous claimant wins');
  const owner=docs.get('roster/run1__SHARED').claimedByUid;
  const count=docs.get('runCounts/run1');assert.equal(count.nA+count.nB,1);
  const same=await fn.claimCode(req(owner,'run1','SHARED'));assert.equal(same.resumed,true);
  await denied(fn.claimCode(req('intruder','run1','SHARED')));
  for(const name of ['startRound','act','nominate','debriefRound']){
    await denied(fn[name](req('intruder','run1','SHARED',{roundIndex:1,position:1,action:'reveal',actionId:'x'})));
  }
  docs.set('roster/run1__UNCLAIMED',{runId:'run1',code:'UNCLAIMED',claimedByUid:null,sequence:'A'});
  await denied(fn.__guard.requireOwner('intruder','run1','UNCLAIMED'));
  await denied(fn.__guard.requireOwner('intruder','run1','MISSING'));
  const claimed=await fn.claimCode(req('student','run1','UNCLAIMED'));assert.equal(claimed.ok,true);
  // Cached artifacts cannot keep entry open after the instructor closes it.
  docs.get('runs/run1').status='closed';
  await denied(fn.claimCode(req('new-student','run1','NEW')),'failed-precondition');
  assert.equal((await fn.claimCode(req(owner,'run1','SHARED'))).resumed,true,'existing owner can review/rejoin');
  assert.equal(docs.has('roster/run1__NEW'),false);
  await seedRun('scheduled',{ops:{entryOpen:true,windowFrom:'2099-01-01T00:00:00Z'}});
  await denied(fn.claimCode(req('future','scheduled','NEW')),'failed-precondition');
  await seedRun('ended',{ops:{entryOpen:true,windowTo:'2000-01-01T00:00:00Z'}});
  await denied(fn.claimCode(req('late','ended','NEW')),'failed-precondition');
  await seedRun('listed',{ops:{entryOpen:true,rosterMode:'roster'}});
  await denied(fn.claimCode(req('notlisted','listed','NEW')));
  docs.set('roster/listed__LISTED',{runId:'listed',code:'LISTED',claimedByUid:null,sequence:'B'});
  assert.equal((await fn.claimCode(req('listed-user','listed','LISTED'))).ok,true);
  // Run-aware event IDs preserve the same student's identically numbered events.
  await fn.__guard.appendEvent('run1','SHARED',{event:'isolation-test',seq:7,value:11});
  await fn.__guard.appendEvent('run2','SHARED',{event:'isolation-test',seq:7,value:22});
  const events=[...docs.entries()].filter(([k,v])=>k.startsWith('events/')&&v.event==='isolation-test');
  assert.equal(events.length,2);assert.deepEqual(events.map(([,v])=>v.value).sort(),[11,22]);
  // Real handler sequence: claim -> start -> reveal -> retry -> stop -> debrief.
  await fn.claimCode(req('player','run2','PLAY'));
  const round=await fn.startRound(req('player','run2','PLAY',{roundIndex:1}));
  const position=Array.from({length:100},(_,i)=>i+1).find(p=>!round.pre_opened.some(x=>x.pos===p));
  const action=req('player','run2','PLAY',{roundIndex:1,position,action:'reveal',actionId:'reveal-once'});
  const first=await fn.act(action),retry=await fn.act(action);
  assert.equal(first.value,retry.value);
  assert.equal(docs.get('participants/run2__PLAY/rounds/1').reveals.length,1,'retry does not double charge');
  const stop=req('player','run2','PLAY',{roundIndex:1,position,actionId:'stop-once'});
  const score=await fn.nominate(stop),scoreAgain=await fn.nominate(stop);
  assert.equal(score.score,scoreAgain.score);
  const detail=await fn.debriefRound(req('player','run2','PLAY',{roundIndex:1}));
  assert.equal(detail.revealed.length,1);
  await denied(fn.startRound(req('player','run2','PLAY',{roundIndex:1})),'failed-precondition');
  const savedEvents=[...docs.values()].filter(v=>v.run_id==='run2'&&v.participant_code==='PLAY');
  assert.equal(savedEvents.filter(v=>v.event==='round_start').length,1);
  assert.equal(savedEvents.filter(v=>v.event==='decision'&&v.action==='reveal').length,1);
  assert.equal(savedEvents.filter(v=>v.event==='round_end').length,1);
  console.log('PASS actual callable handlers: 24 concurrent claims, owner/release isolation, closed/scheduled admission, run-scoped event IDs, full server round with idempotent reveal/stop and private debrief; five existing actions plus authenticated platform resume');
})().catch(error=>{console.error(error);process.exitCode=1;});
