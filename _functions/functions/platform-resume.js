'use strict';
const {createHash}=require('node:crypto');
const PROJECT='simulation-platform-233cf';
const norm=x=>String(x||'').trim().toLowerCase();
const hash=x=>createHash('sha256').update(x).digest('hex');
const PROFILE_FIELDS=['name','email','studentId','age','gender','nationality','country','levelOfStudy','workExperience','occupation','industry','englishFluency','createdAt','updatedAt'];
function decode(v){if('stringValue'in v)return v.stringValue;if('booleanValue'in v)return v.booleanValue;if('nullValue'in v)return null;if('integerValue'in v)return Number(v.integerValue);if('arrayValue'in v)return(v.arrayValue.values||[]).map(decode);return Object.fromEntries(Object.entries(v.mapValue?.fields||{}).map(([k,x])=>[k,decode(x)]));}
exports.createPlatformResume=function({admin,db,HttpsError,readDocument,verifyToken,mintToken}){
 async function read(token,path,optional=false){
  if(readDocument)return readDocument(token,path,optional);
  const r=await fetch('https://firestore.googleapis.com/v1/projects/'+PROJECT+'/databases/(default)/documents/'+path,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
  if(r.status===404&&optional)return null;
  if(!r.ok)throw new HttpsError('permission-denied','Sign into the Simulation Platform again before reopening Search.');
  return decode({mapValue:{fields:(await r.json()).fields}});
 }
 return async function(req){
  const {platformToken,runId,code}=req.data||{};
  if(typeof platformToken!=='string'||platformToken.length>10000||!platformToken||typeof runId!=='string'||!runId||runId.length>128||runId.includes('/')||typeof code!=='string'||! /^[\w.@-]{1,64}$/.test(code))throw new HttpsError('invalid-argument','Invalid platform launch.');
  let identity;
  try{const platformApp=verifyToken?null:(admin.apps.find(a=>a.name==='platform-resume')||admin.initializeApp({projectId:PROJECT},'platform-resume'));identity=await(verifyToken?verifyToken(platformToken):admin.auth(platformApp).verifyIdToken(platformToken));}catch(e){throw new HttpsError('unauthenticated','Your platform login has expired. Sign into the platform again.');}
  const session=await read(platformToken,'simPlatformStudentSessions/'+identity.uid,true);
  const recordId=session?.recordId||identity.uid;
  if(typeof recordId!=='string'||recordId.includes('/'))throw new HttpsError('permission-denied','Invalid platform registration.');
  const student=await read(platformToken,'simPlatformStudents/'+recordId);
  if(norm(student.studentId)!==norm(code)||!norm(student.email))throw new HttpsError('permission-denied','The Search participant does not match your platform registration.');
  const approval=await read(platformToken,'simPlatformApprovals/'+hash(JSON.stringify([norm(student.email),norm(student.studentId)])));
  if(!approval||approval.approved!==true||norm(approval.email)!==norm(student.email)||norm(approval.studentId)!==norm(code))throw new HttpsError('permission-denied','Your platform registration needs instructor approval.');
  const normalizedCode=code.toUpperCase(),uid='platform-'+hash(JSON.stringify([recordId,runId,normalizedCode]));
  const roster=db.collection('roster').doc(runId+'__'+normalizedCode),participant=db.collection('participants').doc(runId+'__'+normalizedCode);
  const binding=db.collection('platformResumeBindings').doc(runId+'__'+normalizedCode);
  await db.runTransaction(async tx=>{
   const [r,p,run,b]=await Promise.all([tx.get(roster),tx.get(participant),tx.get(db.collection('runs').doc(runId)),tx.get(binding)]);
   if(!run.exists)throw new HttpsError('not-found','This Search session does not exist.');
   const row=r.exists?r.data():{},saved=p.exists?p.data():{},profile=saved.platform?.profile||saved.platform||{};
   if(row.platformRecordId&&row.platformRecordId!==recordId)throw new HttpsError('permission-denied','This participant belongs to another platform registration.');
   if(b.exists&&b.data().recordId!==recordId)throw new HttpsError('permission-denied','This participant belongs to another platform registration.');
   if((profile.email&&norm(profile.email)!==norm(student.email))||(profile.studentId&&norm(profile.studentId)!==norm(code)))throw new HttpsError('permission-denied','Saved Search progress belongs to another registration.');
   if(p.exists){
    function filled(original){const result={...(original||{})};for(const k of PROFILE_FIELDS)if(!(k in result)&&student[k]!=null)result[k]=student[k];return result;}
    const patch={platform:filled(saved.platform)};
    if(saved.state_json){
     let state;try{state=JSON.parse(saved.state_json);}catch(e){throw new HttpsError('failed-precondition','Saved Search progress needs instructor review.');}
     if(!state||typeof state!=='object'||Array.isArray(state))throw new HttpsError('failed-precondition','Saved Search progress needs instructor review.');
     const prior=state.platform?.profile||state.platform||{};
     if((prior.email&&norm(prior.email)!==norm(student.email))||(prior.studentId&&norm(prior.studentId)!==norm(code)))throw new HttpsError('permission-denied','Saved Search progress belongs to another registration.');
     state.platform=filled(state.platform||saved.platform);patch.state_json=JSON.stringify(state);
    }
    tx.set(participant,patch,{merge:true});
   }
   if(r.exists){tx.set(roster,{claimedByUid:uid,platformRecordId:recordId,platformResumeVersion:1},{merge:true});}
   tx.set(binding,{recordId});
   // New entrants still go through the ordinary claim, entry-window and assignment checks.
  });
  const customToken=await(mintToken?mintToken(uid):admin.auth().createCustomToken(uid));
  return{customToken};
 };
};
