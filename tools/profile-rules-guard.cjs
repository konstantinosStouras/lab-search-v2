/* Real Firebase SDK + Auth/Firestore emulators. Never touches production.
   FIREBASE_SDK_PACKAGE may point at a package.json with firebase installed. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const req = createRequire(process.env.FIREBASE_SDK_PACKAGE || resolve(__dirname, '../../../../ideasearchlab-source/package.json'));
const App = req('firebase/app'), Auth = req('firebase/auth'), DB = req('firebase/firestore'), Fn = req('firebase/functions');
const project = 'demo-search-profile';
const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8787';
if (!/^127\.0\.0\.1:\d+$/.test(host)) throw Error('Loopback emulator required');
const root = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const encode = value => value === null ? { nullValue: null } : typeof value === 'string' ? { stringValue: value }
  : typeof value === 'boolean' ? { booleanValue: value } : typeof value === 'number' ? { integerValue: String(value) }
  : { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k,v])=>[k,encode(v)])) } };
async function seed(path, data) {
  const r = await fetch(root + '/' + path, { method:'PATCH', headers:{ Authorization:'Bearer owner','Content-Type':'application/json' }, body:JSON.stringify({fields:encode(data).mapValue.fields}) });
  assert.equal(r.ok,true,await r.text());
}
const contexts = [];
async function client(id) {
  const window = { FIREBASE_CONFIG:{apiKey:'demo',projectId:project,appId:'demo'}, SV_EMULATORS:{firestore:Number(host.split(':')[1]),auth:9099,functions:5001}, SVSpecs:require('../specs.js') };
  const modules = [{...App,initializeApp:cfg=>App.initializeApp(cfg,'test-'+id)},Auth,DB,Fn];
  const source = readFileSync(resolve(__dirname,'../svfirebase.js'),'utf8').replace(/Promise\.all\(\[\s*import\(base \+ 'firebase-app.js'\),\s*import\(base \+ 'firebase-auth.js'\),\s*import\(base \+ 'firebase-firestore.js'\),\s*import\(base \+ 'firebase-functions.js'\)\s*\]\)/,'Promise.resolve(modules)');
  new Function('window','modules',source)(window,modules);
  const api=window.SVFirebase; await api.signInAnon();
  const app=App.getApp('test-'+id), db=DB.getFirestore(app), auth=Auth.getAuth(app);
  contexts.push({app,db,auth}); return {api,db,auth,window};
}
(async()=>{
  const load=await fetch(`http://${host}/emulator/v1/projects/${project}:securityRules`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:readFileSync(resolve(__dirname,'../firestore.rules'),'utf8')}]}})});
  assert.equal(load.ok,true,await load.text());
  const reset=await fetch(`http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`,{method:'DELETE'}); assert.equal(reset.ok,true);
  await seed('runs/run1',{status:'open',serverMode:false,ops:{rosterMode:'open'}});
  await seed('runs/run2',{status:'open',serverMode:false,ops:{rosterMode:'open'}});
  await seed('runs/closed',{status:'closed',serverMode:false});
  await seed('runs/listed',{status:'open',serverMode:false,ops:{rosterMode:'roster'}});
  await seed('roster/listed__LISTED',{runId:'listed',code:'LISTED',sequence:'A',claimedByUid:null});
  await seed('roster/closed__LISTED',{runId:'closed',code:'LISTED',sequence:'A',claimedByUid:null});
  await seed('runs/server',{status:'open',serverMode:true});
  await seed('roster/server__LISTED',{runId:'server',code:'LISTED',sequence:'A',claimedByUid:null});
  const users=await Promise.all(Array.from({length:16},(_,i)=>client(i)));
  const races=await Promise.all(users.map(({api})=>api.claimCode('run1','SHARED','open','auto','fixed')));
  assert.equal(races.filter(x=>x.ok).length,1,'one claimant must win concurrent duplicate registration');
  const winner=users[races.findIndex(x=>x.ok)], other=users[races.findIndex(x=>!x.ok)];
  const full={name:'Synthetic Test',email:'synthetic@example.test',studentId:'SHARED',age:'25-34',gender:'Other',nationality:'Ireland',country:'Ireland',levelOfStudy:'Undergraduate',workExperience:'0',occupation:'Student',industry:'Other',englishFluency:'Fluent'};
  assert.equal(await winner.api.saveParticipant('run1','SHARED',{platform:full,status:'started'}),true);
  assert.equal(await other.api.saveParticipant('run1','SHARED',{platform:{name:'Intruder'}}),false);
  assert.equal(await other.api.getParticipant('run1','SHARED'),null);
  assert.deepEqual((await winner.api.getParticipant('run1','SHARED')).platform,full);
  await assert.rejects(DB.setDoc(DB.doc(other.db,'roster/run1__SHARED'),{claimedByUid:other.auth.currentUser.uid},{merge:true}),/permission/i);
  const once={run_id:'run1',participant_code:'SHARED',event:'session_end',seq:7,t:123,final_score:42};
  assert.equal(await winner.api.writeEvent(once,7),true);
  assert.equal(await winner.api.writeEvent(once,7),true,'identical retry succeeds');
  assert.equal(await winner.api.writeEvent({...once,final_score:100},7),false,'conflicting retry is not silently accepted');
  assert.equal(await other.api.writeEvent({...once,seq:8},8),false,'foreign event is refused');
  assert.equal(await winner.api.writeEvent({...once,server:true,seq:9},9),false,'client cannot forge server event');
  assert.equal((await winner.api.claimCode('run2','SHARED','open','auto','fixed')).ok,true);
  assert.equal(await winner.api.writeEvent({...once,run_id:'run2'},7),true,'second run has independent event id');
  assert.equal((await winner.api.claimCode('closed','X','open','auto','fixed')).ok,false,'closed run refuses entry');
  assert.equal((await winner.api.claimCode('listed','LISTED','roster','auto','fixed')).ok,true,'admin-preloaded null claim is accepted');
  assert.equal((await winner.api.claimCode('closed','LISTED','roster','auto','fixed')).ok,false,'closed preloaded code cannot be claimed');
  assert.equal((await winner.api.claimCode('server','LISTED','roster','auto','fixed')).ok,false,'server-mode preloaded code must use callable');
  const count=await DB.getDoc(DB.doc(winner.db,'runCounts/run1')); assert.equal(count.data().nA+count.data().nB,1);
  // Distinct students keep all twelve fields and their own gameplay data.
  for(let i=0;i<users.length;i++) {
    const {api}=users[i], code='S'+i;
    assert.equal((await api.claimCode('run1',code,'open','auto','fixed')).ok,true);
    assert.equal(await api.saveParticipant('run1',code,{platform:{...full,studentId:code,email:code+'@example.test'},score:i}),true);
    const saved=await api.getParticipant('run1',code); assert.equal(saved.score,i); assert.equal(saved.platform.studentId,code); assert.equal(Object.keys(saved.platform).length,12);
  }
  await assert.rejects(other.api.releaseParticipantDevice('run1','SHARED'),/permission/i,'participant cannot release a classmate');
  const instructor=await client('instructor');
  process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099';
  const Admin=require('../_functions/functions/node_modules/firebase-admin');
  const authProject=(await Auth.getIdTokenResult(instructor.auth.currentUser)).claims.aud;
  const adminApp=Admin.initializeApp({projectId:authProject},'profile-rules-admin');
  let adminUser;
  try { adminUser=await adminApp.auth().getUserByEmail('admin@admin.com'); }
  catch(e) { if(e.code!=='auth/user-not-found')throw e; adminUser=await adminApp.auth().createUser({email:'admin@admin.com'}); }
  await Auth.signInWithCustomToken(instructor.auth,await adminApp.auth().createCustomToken(adminUser.uid));
  await adminApp.delete();
  const adminClaims=await Auth.getIdTokenResult(instructor.auth.currentUser,true);
  assert.equal(adminClaims.claims.email,'admin@admin.com','emulator instructor carries admin email claim');
  const beforeRelease=await winner.api.getParticipant('run1','SHARED');
  await instructor.api.releaseParticipantDevice('run1','SHARED');
  assert.equal((await other.api.claimCode('run1','SHARED','open','auto','fixed')).ok,true,'instructor release allows another device');
  assert.deepEqual(await other.api.getParticipant('run1','SHARED'),beforeRelease,'device transfer preserves full profile and play data');
  assert.equal(await other.api.writeEvent(once,7),true,'new owner can acknowledge an identical historical event without rewriting it');
  assert.equal(await other.api.writeEvent({...once,final_score:999},7),false,'new owner cannot rewrite historical event content');
  assert.equal(await winner.api.getParticipant('run1','SHARED'),null,'previous device loses participant access');
  assert.equal(await winner.api.saveParticipant('run1','SHARED',{score:999}),false,'previous device cannot overwrite progress');
  const first=await client('revision-a'),second=await client('revision-b');
  const signer=Admin.initializeApp({projectId:authProject},'revision-signer');
  await Auth.signInWithCustomToken(second.auth,await signer.auth().createCustomToken(first.auth.currentUser.uid));await signer.delete();
  await seed('roster/run1__REV',{runId:'run1',code:'REV',claimedByUid:first.auth.currentUser.uid,sequence:'A'});
  first.window.simpReadHandoff=second.window.simpReadHandoff=()=>({sim:'search-v2'});
  await Promise.all([first.api.getParticipant('run1','REV'),second.api.getParticipant('run1','REV')]);
  const writes=await Promise.all([first.api.saveParticipant('run1','REV',{score:123}),second.api.saveParticipant('run1','REV',{score:456})]);
  assert.equal(writes.filter(Boolean).length,1,'only one browser can save the same progress revision');
  const final=await first.api.getParticipant('run1','REV');assert.equal(final.platformRevision,1);assert.equal(final.score,writes[0]?123:456);
  const active=writes[0]?first:second,stale=writes[0]?second:first;
  const queued=await Promise.all(Array.from({length:8},(_,i)=>active.api.saveParticipant('run1','REV',{score:i})));
  assert(queued.every(Boolean),'one browser queues its own overlapping saves without false conflicts');
  const latest=await stale.api.getParticipant('run1','REV');assert.equal(latest.score,7);assert.equal(latest.platformRevision,9);
  assert.equal(await stale.api.saveParticipant('run1','REV',{score:999}),false,'status reads cannot authorize overwriting from stale local state');
  console.log('PASS platform concurrency: shared authenticated identity, one progress-revision winner, stale browser cannot overwrite saved work');
  console.log('PASS real Firebase: 16 concurrent duplicate claims, one winner/counter increment; 16 distinct full profiles; cross-user reads/writes denied; retry/collision/run isolation; closed-run and forged-server-event denial; preloaded codes; authorized device release with preserved data');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  for(const {app,db} of contexts) { await DB.terminate(db).catch(()=>{}); await App.deleteApp(app).catch(()=>{}); }
});
