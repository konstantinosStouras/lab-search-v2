const assert=require('node:assert/strict');
const {createPlatformResume}=require('../_functions/functions/platform-resume.js');
const docs=new Map(),clone=x=>x==null?x:JSON.parse(JSON.stringify(x));let queue=Promise.resolve(),minted=[];
const ref=p=>({path:p});const db={collection:c=>({doc:id=>ref(c+'/'+id)}),runTransaction:fn=>{const task=queue.then(async()=>{const writes=[];const out=await fn({get:async r=>({exists:docs.has(r.path),data:()=>clone(docs.get(r.path))}),set:(r,v,o)=>writes.push([r.path,v,o])});for(const[p,v,o]of writes)docs.set(p,o?.merge?{...docs.get(p),...clone(v)}:clone(v));return out;});queue=task.catch(()=>{});return task;}};
class HttpsError extends Error{constructor(code,msg){super(msg);this.code=code;}}
const records=new Map();const student={studentId:'TESTSTUDENT',email:'synthetic@example.test'};
const tokenRecords={a:{uid:'browser-a',recordId:'canonical'},b:{uid:'browser-b',recordId:'canonical'},other:{uid:'browser-c',recordId:'stranger'}};
const resume=createPlatformResume({db,HttpsError,verifyToken:async token=>{if(!tokenRecords[token])throw Error('expired');return tokenRecords[token];},readDocument:async(token,p)=>{
 if(p.startsWith('simPlatformStudentSessions/'))return{recordId:tokenRecords[token].recordId};
 if(p==='simPlatformStudents/canonical')return clone(student);
 if(p==='simPlatformStudents/stranger')return{studentId:'OTHER',email:'other@example.test'};
 if(p.startsWith('simPlatformApprovals/'))return{...student,approved:!records.get('revoked')};
 throw Error('denied');
},mintToken:async uid=>{minted.push(uid);return uid;}});
const request=token=>({data:{platformToken:token,runId:'class',code:'TESTSTUDENT'}});
(async()=>{
 docs.set('runs/class',{status:'open'});docs.set('roster/class__TESTSTUDENT',{claimedByUid:'old-browser',sequence:'A',buttonOrder:'ask_first',status:'started'});
 const progress={uid:'old-browser',state_json:'{"phase":"quiz","roundPtr":4,"results":[{"score":200}]}',rounds_done:4,total_score:200,platform:{session:'SEPT',sim:'search-v2'}};docs.set('participants/class__TESTSTUDENT',clone(progress));docs.set('events/old',{ownerUid:'old-browser',score:200});
 const result=await Promise.all(Array.from({length:64},(_,i)=>resume(request(i%2?'a':'b'))));assert.equal(new Set(result.map(x=>x.customToken)).size,1,'different browsers receive one durable identity');
 const after=docs.get('participants/class__TESTSTUDENT');assert.equal(after.uid,progress.uid);assert.equal(after.rounds_done,progress.rounds_done);assert.equal(after.total_score,progress.total_score);const oldState=JSON.parse(progress.state_json),newState=JSON.parse(after.state_json);delete newState.platform;assert.deepEqual(newState,oldState,'all saved gameplay unchanged');assert.equal(after.platform.email,student.email);assert.equal(after.platform.session,'SEPT');assert.equal(after.platform.studentId,student.studentId,'missing legacy profile fields filled from verified registration');assert.deepEqual(docs.get('events/old'),{ownerUid:'old-browser',score:200},'historical events untouched');assert.equal(docs.get('roster/class__TESTSTUDENT').sequence,'A');
 await assert.rejects(resume(request('bad')),e=>e.code==='unauthenticated');await assert.rejects(resume(request('other')),e=>e.code==='permission-denied');
 records.set('revoked',true);await assert.rejects(resume(request('a')),e=>e.code==='permission-denied');records.delete('revoked');
 docs.get('participants/class__TESTSTUDENT').platform={email:'other@example.test',studentId:'TESTSTUDENT'};await assert.rejects(resume(request('a')),e=>e.code==='permission-denied');docs.get('participants/class__TESTSTUDENT').platform=progress.platform;
 docs.get('platformResumeBindings/class__TESTSTUDENT').recordId='different';await assert.rejects(resume(request('b')),e=>e.code==='permission-denied');docs.get('platformResumeBindings/class__TESTSTUDENT').recordId='canonical';
 docs.get('runs/class').status='closed';assert.equal((await resume(request('b'))).customToken,result[0].customToken,'existing participant can reconnect to saved closed results');
 const before=minted.length;await assert.rejects(resume({data:{...request('a').data,runId:'bad/path'}}));assert.equal(minted.length,before);
 console.log('PASS platform resume: 64 concurrent launches, two browsers/one identity, legacy progress and events preserved, foreign identity/token/profile/binding and revoked approval denied, closed-session resume.');
})().catch(e=>{console.error(e);process.exitCode=1;});
