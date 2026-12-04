/* Opt-in live smoke test. Default/--manifest only prints synthetic fixture data.
   Seed the manifest records with administrator credentials before --run.
   Does not change class activation/configuration or delete any records. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile,mkdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),Specs=require('../specs.js');
const tag=process.env.LIVE_SEARCH_TAG;
if(!/^SIMPQA[A-Z0-9]{6,32}$/.test(tag||''))throw Error('Set LIVE_SEARCH_TAG to a unique synthetic tag, e.g. SIMPQA20261203R1');
const profile={name:'Synthetic Platform QA '+tag,email:tag.toLowerCase()+'@example.test',studentId:tag,age:'25-34',gender:'Other',nationality:'Ireland',country:'United Kingdom',levelOfStudy:'Undergraduate',workExperience:'0',occupation:'Student',industry:'Other',englishFluency:'Fluent'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const approvalKey=hash(JSON.stringify([profile.email,tag.toLowerCase()]));
const params=Specs.withDefaults(null);params.ops.rosterMode='open';params.ops.entryOpen=true;
const manifest={tag,profile,records:[
  {project:'simulation-platform-233cf',path:'simPlatformApprovals/'+approvalKey,data:{email:profile.email,studentId:tag.toLowerCase(),approved:true}},
  {project:'search-with-ai-456d7',path:'runs/'+tag,data:{name:'Synthetic platform integration QA '+tag,code:tag,status:'open',serverMode:false,params,ops:params.ops,createdAt:Date.now(),syntheticTest:true}},
  {project:'search-with-ai-456d7',path:'runCodes/'+tag,data:{id:tag}}
]};
if(!process.argv.includes('--run')){console.log(JSON.stringify(manifest,null,2));process.exit(0);}
const base='https://www.stouras.com';
const {chromium}=await import(process.env.PW?pathToFileURL(process.env.PW):'playwright');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true});
const output=resolve(process.env.LIVE_SEARCH_OUTPUT||'.integration-work/live-checks');await mkdir(output,{recursive:true});
const receipt={tag,profile,startedAt:new Date().toISOString(),manifest,mode:process.env.STAGED_SEARCH==='1'?'Live backends with test-only local browser asset overrides':'Unmodified production site',checks:[]};
let context; const contexts=[]; const appRoot=resolve(import.meta.dirname,'..');
async function setupContext(){const c=await browser.newContext({viewport:{width:1440,height:1000},...(contexts.length===0&&process.env.RESUME_BROWSER?{storageState:process.env.RESUME_BROWSER}:{})});contexts.push(c);c.on('response',async r=>{if(r.url().includes('identitytoolkit.googleapis.com')&&r.request().method()==='POST'){try{const j=await r.json();if(j.localId){receipt.authUids ||= {};const project=r.url().includes('AIzaSyDAg')?'simulation-platform-233cf':'search-with-ai-456d7';(receipt.authUids[project] ||= []);if(!receipt.authUids[project].includes(j.localId))receipt.authUids[project].push(j.localId);}}catch{}}});if(process.env.STAGED_SEARCH==='1')await c.route('https://www.stouras.com/lab/search-v2/**',async route=>{const u=new URL(route.request().url()),name=u.pathname.slice('/lab/search-v2/'.length)||'index.html';if(['index.html','svfirebase.js','app.js','backend.js','logger.js'].includes(name)){await route.fulfill({status:200,contentType:name.endsWith('.js')?'text/javascript':'text/html',body:await readFile(resolve(appRoot,name),'utf8')});}else await route.continue();});return c;}
function check(value,message){assert.ok(value,message);receipt.checks.push(message);}
try{
  context=await setupContext();
  let platform=await context.newPage();
  await platform.goto(base+'/simulation/',{waitUntil:'domcontentloaded'});
  await platform.waitForFunction(()=>window.SimPlatform&&typeof window.SimPlatform.launch==='function');
  if(!process.env.RESUME_BROWSER){
  await platform.locator('#btn-go-register').click();
  for(const [id,value]of Object.entries({'f-name':profile.name,'f-email':profile.email,'f-sid':profile.studentId,'f-workexp':profile.workExperience}))await platform.locator('#'+id).fill(value);
  for(const [id,value]of Object.entries({'f-age':profile.age,'f-gender':profile.gender,'f-nationality':profile.nationality,'f-country':profile.country,'f-level':profile.levelOfStudy,'f-occupation':profile.occupation,'f-industry':profile.industry,'f-english':profile.englishFluency}))await platform.locator('#'+id).selectOption(value);
  await platform.locator('#btn-save').click();
  await platform.waitForFunction(()=>{
    const p=JSON.parse(localStorage.getItem('simp:profile:v1')||'null');
    return p&&localStorage.getItem('simp:profile-synced:v1')===p.updatedAt&&localStorage.getItem('simp:profile-uid:v1');
  },null,{timeout:60000});
  }
  receipt.platformUid=await platform.evaluate(()=>localStorage.getItem('simp:profile-uid:v1'));
  receipt.launchProfile=await platform.evaluate(async()=>{const f=await SimPlatform.firebase();return await f.profileForLaunch();});
  for(const [key,value]of Object.entries(profile))check(receipt.launchProfile[key]===value,'authoritative platform registration: '+key);
  const launch=await platform.evaluate(tag=>SimPlatform.launch('search-v2',tag),tag);
  check(launch.includes('simpLaunch='),'launch uses isolated token');
  let page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(new URL(launch,base).href,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('#s-consent.active, #s-instructions.active',{timeout:60000});
  check((await page.evaluate(()=>SVApp.state())).code===tag,'Search uses the registered student ID');
  async function waitForBackend(predicate,arg,options={}){const deadline=Date.now()+(options.timeout||60000);while(Date.now()<deadline){if(await page.evaluate(predicate,arg))return;await page.waitForTimeout(200);}throw Error('Timed out waiting for confirmed backend state');}
  receipt.searchUid=await page.evaluate(()=>SVFirebase.uid());
  if(await page.locator('#s-consent.active').count()){await page.locator('#consent-box').check();await page.locator('#btn-consent').click();}
  await page.waitForSelector('#s-instructions.active');
  check(await page.locator('#s-registration.active').count()===0,'Search does not repeat registration');
  await waitForBackend(async tag=>{const p=await SVFirebase.getParticipant(tag,tag);return p&&p.state_json&&JSON.parse(p.state_json).startLogged===true;},tag);
  const before=await page.evaluate(()=>SVApp.state());
  receipt.firstUid=await page.evaluate(()=>SVFirebase.uid());
  await context.close(); context=await setupContext(); platform=await context.newPage();
  await platform.goto(base+'/simulation/');await platform.locator('#btn-go-login').click();await platform.locator('#l-sid').fill(profile.studentId);await platform.locator('#l-email').fill(profile.email);await platform.locator('#btn-login').click();
  await platform.waitForFunction(()=>!document.getElementById('s-sims').hidden,null,{timeout:60000});
  const secondLaunch=await platform.evaluate(tag=>SimPlatform.launch('search-v2',tag),tag);page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(new URL(secondLaunch,base).href);
  await page.waitForSelector('#s-instructions.active',{timeout:60000});
  check(await page.evaluate(()=>SVFirebase.uid())===receipt.firstUid,'fresh browser authenticates as same durable Search identity');
  const restored=await page.evaluate(()=>SVApp.state());check(restored.phase==='instructions','fresh browser resumes saved instructions without repeating consent/registration');
  check(before.sequence===restored.sequence,'sequence preserved across fresh-browser login');
  receipt.platformAuthUid2=await platform.evaluate(async()=>{const {getApp}=await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');const {getAuth}=await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');return getAuth(getApp('simp')).currentUser.uid;});
  check(receipt.platformAuthUid2!==receipt.platformUid,'fresh browser has different platform Auth UID');
  const denied=await page.evaluate(async tag=>{const {getApp}=await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');const {getAuth}=await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');const token=await getAuth(getApp('simp')).currentUser.getIdToken();const codes=[];for(const data of [{platformToken:token,runId:tag,code:'OTHER'},{platformToken:'invalid',runId:tag,code:tag}]){try{await SVFirebase.callable('resumePlatformParticipant',data);codes.push('ALLOWED');}catch(e){codes.push(e.code);}}return codes;},tag);
  check(denied[0]==='functions/permission-denied'&&denied[1]==='functions/unauthenticated','live callable denies wrong student code and invalid platform token');
  async function freshBrowser(screen){
    await context.close();context=await setupContext();platform=await context.newPage();await platform.goto(base+'/simulation/');await platform.locator('#btn-go-login').click();await platform.locator('#l-sid').fill(profile.studentId);await platform.locator('#l-email').fill(profile.email);await platform.locator('#btn-login').click();await platform.waitForFunction(()=>!document.getElementById('s-sims').hidden,null,{timeout:60000});const url=await platform.evaluate(tag=>SimPlatform.launch('search-v2',tag),tag);page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(new URL(url,base).href);await page.waitForSelector(screen,{timeout:60000});check(await page.evaluate(()=>SVFirebase.uid())===receipt.firstUid,'additional fresh browser retains durable Search identity');
  }
  let reloaded=false,scoredSwap=false;
  for(let guard=0;guard<180;guard++){
    const screen=await page.evaluate(()=>document.querySelector('.screen.active')?.id);
    if(screen==='s-survey')break;
    if(screen==='s-instructions'){await page.locator('#btn-instr-next').click();continue;}
    if(screen==='s-aiinstructions'){await page.locator('#btn-ai-next').click();continue;}
    if(screen==='s-quiz'||screen==='s-aiquiz'){
      const ai=screen==='s-aiquiz';
      await page.evaluate(ai=>(ai?SVContent.QUIZ_AI:SVContent.QUIZ_BASE).forEach(q=>{const el=document.querySelector('input[name="'+q.id+'"][value="'+q.answer+'"]');if(el)el.checked=true;}),ai);
      await page.locator(ai?'#btn-aiquiz':'#btn-quiz').click();continue;
    }
    if(screen==='s-blockintro'){await page.locator('#btn-bi').click();continue;}
    if(screen==='s-interstitial'){
      const state=await page.evaluate(tag=>JSON.parse(localStorage.getItem('searchv2:v4:state:'+encodeURIComponent(tag)+':'+encodeURIComponent(tag))),tag);
      if(!scoredSwap&&state.results.length>=3){scoredSwap=true;await waitForBackend(async tag=>{const p=await SVFirebase.getParticipant(tag,tag);return p&&p.rounds_done>=3;},tag,{timeout:60000});await freshBrowser('#s-interstitial.active');const resumed=await page.evaluate(tag=>JSON.parse(localStorage.getItem('searchv2:v4:state:'+encodeURIComponent(tag)+':'+encodeURIComponent(tag))),tag);assert.deepEqual(resumed.results,state.results);check(resumed.totalScore===state.totalScore&&resumed.roundPtr===state.roundPtr,'fresh browser preserves completed scored round results, total and exact progress');}

      if(!reloaded){reloaded=true;await page.reload();await page.waitForSelector('#s-interstitial.active',{timeout:60000});check(true,'live progress resumes after reload');}
      await page.locator('#btn-continue').click();continue;
    }
    if(screen==='s-round'){
      if(await page.locator('#ov-encourage.show').count())await page.locator('#btn-enc-ok').click();
      await page.waitForFunction(()=>!document.getElementById('btn-nominate').disabled);
      for(const position of [62,71,29,84,15,45,96]){
        await page.evaluate(position=>SVApp.select(position),position);
        if(!await page.locator('#btn-reveal').isDisabled())break;
      }
      await page.locator('#btn-reveal').click();await page.waitForFunction(()=>!document.getElementById('btn-nominate').disabled);
      await page.locator('#btn-nominate').click();
      if(await page.locator('#ov-encourage.show').count())await page.locator('#btn-enc-alt').click();
      if(await page.locator('#ov-nominate.show').count())await page.locator('#btn-nom-ok').click();
      await page.waitForSelector('#s-interstitial.active');continue;
    }
    throw Error('Unexpected game screen '+screen);
  }
  await page.waitForSelector('#s-survey.active');
  await page.evaluate(()=>document.querySelectorAll('#survey-body .survey-q').forEach(q=>{
    const r=q.querySelector('input[type=radio]');if(r)r.checked=true;
    const c=q.querySelector('input[type=checkbox]');if(c)c.checked=true;
    q.querySelectorAll('textarea').forEach(t=>t.value='Synthetic integration verification');
    q.querySelectorAll('input[type=number]').forEach(n=>n.value='1');
  }));
  await page.locator('#btn-survey').click();await page.waitForSelector('#s-debrief.active, #s-done.active');
  if(await page.locator('#s-debrief.active').count())await page.locator('#btn-debrief').click();
  await page.waitForSelector('#s-done.active');
  await waitForBackend(async tag=>{const r=await SVFirebase.getParticipant(tag,tag);return r&&r.completed&&r.rounds_done===28;},tag,{timeout:60000});
  receipt.participant=await page.evaluate(tag=>SVFirebase.getParticipant(tag,tag),tag);
  receipt.events=await page.evaluate(()=>Logger.getEvents());
  for(const [key,value]of Object.entries(receipt.launchProfile))if(key in profile||key==='createdAt'||key==='updatedAt')check(receipt.participant.platform[key]===value,'persisted Search profile: '+key);
  const completion=receipt.events.find(e=>e.event==='session_end');check(!!completion,'session_end recorded');
  check(JSON.parse(completion.info).rounds_done===28,'all 28 rounds recorded in completion');
  await platform.waitForFunction(()=>Boolean(SimPlatform.completed()['search-v2']),null,{timeout:30000});
  check(true,'platform receives completed marker');
  check(errors.length===0,'no browser exceptions: '+errors.join('; '));
  receipt.cleanup={platformStudents:['simPlatformStudents/'+receipt.platformUid],platformRecovery:['simPlatformRecovery/'+hash(profile.email)],platformApproval:['simPlatformApprovals/'+approvalKey],searchRun:['runs/'+tag,'runCodes/'+tag,'runCounts/'+tag],searchParticipant:['participants/'+tag+'__'+tag,'roster/'+tag+'__'+tag],searchEvents:{field:'run_id',equals:tag},authUsers:{'simulation-platform-233cf':receipt.platformUid,'search-with-ai-456d7':receipt.searchUid}};
  if(process.env.LIVE_IDEA_SESSION){
    const modulePath=resolve(process.env.LIVE_IDEA_MODULE||'tools/live-idea-smoke.mjs');
    const {runIdeaSmoke}=await import(pathToFileURL(modulePath));
    receipt.idea=await runIdeaSmoke({context,platform,launchProfile:receipt.launchProfile,platformUid:receipt.platformUid,sessionId:process.env.LIVE_IDEA_SESSION,output});
  }
  await waitForBackend(async tag=>{const p=await SVFirebase.getParticipant(tag,tag);return p&&JSON.parse(p.state_json||'{}').phase==='done';},tag,{timeout:60000});
  await freshBrowser('#s-done.active');const final=await page.evaluate(tag=>JSON.parse(localStorage.getItem('searchv2:v4:state:'+encodeURIComponent(tag)+':'+encodeURIComponent(tag))),tag);check(final.completed&&final.results.length===28&&final.totalScore===receipt.participant.total_score,'completed results survive another entirely fresh browser');
  receipt.passed=true;receipt.finishedAt=new Date().toISOString();
  console.log('LIVE PLATFORM SMOKE PASSED: '+receipt.checks.length+' checks; 28 rounds; synthetic tag '+tag);
}catch(error){receipt.error=String(error.stack||error);throw error;}
finally{
  if(context){
    // Kept only in the gitignored test output so a failed run can resume the
    // same synthetic identities instead of registering another participant.
    await context.storageState({path:resolve(output,tag+'-browser.json'),indexedDB:true}).catch(()=>{});
    if(receipt.error)for(const [i,page]of context.pages().entries())await page.screenshot({path:resolve(output,tag+'-failure-'+i+'.png'),fullPage:true}).catch(()=>{});
  }
  await writeFile(resolve(output,tag+'.json'),JSON.stringify(receipt,null,2));for(const c of contexts)await c.close().catch(()=>{});await browser.close();
}
