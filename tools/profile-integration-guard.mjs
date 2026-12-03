import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = process.env.PLATFORM_ROOT || (existsSync(resolve(APP, '../simulation-platform/prefill.js')) ? resolve(APP, '../simulation-platform') : resolve(APP, '../..'));
const { chromium } = await import(process.env.PW ? pathToFileURL(process.env.PW) : 'playwright');
const profile = { name:'Synthetic Profile Test', email:'synthetic-profile@example.test', studentId:'PROFILE001', age:'25-34', gender:'Female', nationality:'Ireland', country:'United Kingdom', levelOfStudy:'Postgraduate', workExperience:'4', occupation:'Student', industry:'Education', englishFluency:'Fluent', createdAt:'2026-12-03T10:00:00Z', updatedAt:'2026-12-03T10:00:00Z' };
const fixture = `window.SVFirebase = {
  isConfigured:()=>true,
  getRunByCode:async code=>code==='MISSING'?null:{id:code,code,status:'open',params:{ops:{minViewport:0}}},
  getRunPublic:async()=>null, getRunPublicByCode:async()=>null,
  claimCode:async(run,code)=>({ok:run!=='REFUSED',reason:'claimed',sequence:'A'}),
  getParticipant:async(run,code)=>JSON.parse(localStorage.getItem('test:participant:'+run+':'+code)||'null'),
  saveParticipant:async(run,code,value)=>{localStorage.setItem('test:participant:'+run+':'+code,JSON.stringify(value));return true;},
  writeEvent:async(ev,seq)=>{localStorage.setItem('test:event:'+ev.run_id+':'+ev.participant_code+':'+seq,JSON.stringify(ev));return true;},
  signInAnon:async()=>({uid:'synthetic'}), markRosterCompleted:async()=>true, watchMessages:()=>()=>{}
};`;
const server = createServer(async(req,res)=>{
  try {
    let path=new URL(req.url,'http://fixture').pathname;
    if(path==='/simulation/prefill.js') {res.setHeader('content-type','text/javascript'); res.end(await readFile(resolve(PLATFORM,'prefill.js'))); return;}
    if(path==='/lab/search-v2/svfirebase.js') {res.setHeader('content-type','text/javascript');res.end(fixture);return;}
    if(!path.startsWith('/lab/search-v2/')) throw Error('unmapped path');
    path=path.slice('/lab/search-v2/'.length)||'index.html';
    const file=resolve(APP,path); if(!file.startsWith(APP))throw Error('invalid path');
    res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(file)]||'application/octet-stream');
    res.end(await readFile(file));
  }catch{res.statusCode=404;res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined),headless:true});
let checks=0;
function ok(value,message){assert.ok(value,message);checks++;}
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route(/gstatic\.com|googleapis\.com/,r=>r.abort());
  const page=await context.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/lab/search-v2/');
  async function launch(run, token, p=profile){
    await page.evaluate(({run,token,p})=>{
      const h={v:2,launchId:token,sim:'search-v2',session:run,profile:p,uid:'profile-owner',ts:Date.now()};
      localStorage.setItem('simp:profile:v1',JSON.stringify(p));localStorage.setItem('simp:profile-uid:v1','profile-owner');
      localStorage.setItem('simp:launch:v1:'+token,JSON.stringify(h));
    },{run,token,p});
    await page.goto(origin+'/lab/search-v2/?code='+run+'&simpLaunch='+token+'&PROLIFIC_PID=WRONG');
  }
  await launch('PROFILE-A','11111111-1111-4111-8111-111111111111');
  await page.waitForSelector('#s-consent.active');
  ok((await page.evaluate(()=>SVApp.state())).code===profile.studentId,'platform identity wins over conflicting URL identity');
  await page.locator('#consent-box').check();await page.locator('#btn-consent').click();
  await page.waitForSelector('#s-instructions.active');
  ok(await page.locator('#s-registration.active').count()===0,'no duplicate registration form');
  await page.waitForFunction(()=>localStorage.getItem('test:participant:PROFILE-A:PROFILE001'));
  const rec=await page.evaluate(()=>JSON.parse(localStorage.getItem('test:participant:PROFILE-A:PROFILE001')));
  for(const [key,value]of Object.entries(profile))ok(rec.platform[key]===value,'participant stores '+key);
  const logs=await page.evaluate(()=>Logger.getEvents());
  for(const [key,value]of Object.entries(profile))ok(logs.some(e=>e.question_id==='platform_'+key&&e.answer===value),'registration log stores '+key);
  const exporter=require('../admin/export.js');
  const exported=exporter.buildParticipants(logs,exporter.artifactsFor({id:'PROFILE-A'}),[],[])[0];
  for(const [key,value]of Object.entries(profile))ok(exported['platform_'+key]===value,'unfinished participant export stores '+key);
  // Play all rounds through actual controls, including a mid-study reload.
  let reloaded=false;
  for(let guard=0;guard<180;guard++){
    const screen=await page.evaluate(()=>document.querySelector('.screen.active')?.id);
    if(screen==='s-survey')break;
    if(screen==='s-instructions'){await page.locator('#btn-instr-next').click();continue;}
    if(screen==='s-aiinstructions'){await page.locator('#btn-ai-next').click();continue;}
    if(screen==='s-quiz'||screen==='s-aiquiz'){
      const ai=screen==='s-aiquiz';
      await page.evaluate(ai=>{
        const qs=ai?SVContent.QUIZ_AI:SVContent.QUIZ_BASE;
        qs.forEach(q=>{const el=document.querySelector('input[name="'+q.id+'"][value="'+q.answer+'"]');if(el)el.checked=true;});
      },ai);
      await page.locator(ai?'#btn-aiquiz':'#btn-quiz').click();continue;
    }
    if(screen==='s-blockintro'){await page.locator('#btn-bi').click();continue;}
    if(screen==='s-interstitial'){
      if(!reloaded){
        reloaded=true;
        await page.evaluate(()=>localStorage.setItem('simp:handoff:v1',JSON.stringify({sim:'ideasearchlab',profile:{name:'Wrong student'},ts:Date.now()})));
        await page.reload();await page.waitForSelector('#s-interstitial.active');
        ok(true,'round progress resumes while another simulation owns the legacy handoff');
      }
      await page.locator('#btn-continue').click();continue;
    }
    if(screen==='s-round'){
      if(await page.locator('#ov-encourage.show').count())await page.locator('#btn-enc-ok').click();
      await page.waitForFunction(()=>!document.getElementById('btn-nominate').disabled);
      for(const position of [62,71,29,84,15,45,96]){
        await page.evaluate(position=>SVApp.select(position),position);
        if(!await page.locator('#btn-reveal').isDisabled())break;
      }
      await page.locator('#btn-reveal').click();
      await page.waitForFunction(()=>!document.getElementById('btn-nominate').disabled);
      await page.locator('#btn-nominate').click();
      if(await page.locator('#ov-encourage.show').count())await page.locator('#btn-enc-alt').click();
      if(await page.locator('#ov-nominate.show').count())await page.locator('#btn-nom-ok').click();
      await page.waitForSelector('#s-interstitial.active');continue;
    }
    throw Error('Unexpected game screen '+screen);
  }
  await page.waitForSelector('#s-survey.active');
  const playedScore=await page.evaluate(()=>SVApp.state().totalScore);
  await page.evaluate(()=>document.querySelectorAll('#survey-body .survey-q').forEach(q=>{
    const r=q.querySelector('input[type=radio]');if(r)r.checked=true;
    const c=q.querySelector('input[type=checkbox]');if(c)c.checked=true;
    q.querySelectorAll('textarea').forEach(t=>t.value='Synthetic answer');
    q.querySelectorAll('input[type=number]').forEach(n=>n.value='1');
  }));
  await page.locator('#btn-survey').click();await page.waitForSelector('#s-debrief.active, #s-done.active');
  if(await page.locator('#s-debrief.active').count())await page.locator('#btn-debrief').click();
  await page.waitForSelector('#s-done.active');
  const end=await page.evaluate(()=>Logger.getEvents().find(e=>e.event==='session_end'));
  ok(end.pid===profile.studentId,'completion keeps matching platform student ID');
  const final=JSON.parse(end.info);
  for(const [key,value]of Object.entries(profile))ok(final.platform[key]===value,'completion stores '+key);
  ok(final.total_score===playedScore,'profile snapshot preserves play score');
  ok(final.rounds_done===28,'all 28 played rounds are attached to the matched profile');
  await launch('PROFILE-B','22222222-2222-4222-8222-222222222222');
  await page.waitForSelector('#s-consent.active');
  ok((await page.evaluate(()=>SVApp.state())).totalScore===0,'same student starts fresh in a different session');
  ok((await page.evaluate(()=>Logger.getEvents())).every(e=>e.run_id==='PROFILE-B'),'second session log contains no first-session rows');
  await page.waitForFunction(()=>localStorage.getItem('test:event:PROFILE-B:PROFILE001:0'));
  ok(true,'second session sync watermark starts independently');
  const otherRegistration={...profile,email:'different-person@example.test'};
  await launch('PROFILE-B','55555555-5555-4555-8555-555555555555',otherRegistration);
  await page.waitForSelector('#s-closed.active');
  ok((await page.locator('#closed-body').innerText()).includes('different registration'),'local progress cannot be relabeled as another registration');
  await page.evaluate(()=>{
    const key='searchv2:v4:state:PROFILE-B:PROFILE001';
    const saved=JSON.parse(localStorage.getItem(key));
    localStorage.setItem('test:participant:PROFILE-B:PROFILE001',JSON.stringify({platform:saved.platform,state_json:JSON.stringify(saved)}));
    localStorage.removeItem(key);
  });
  await launch('PROFILE-B','66666666-6666-4666-8666-666666666666',otherRegistration);
  await page.waitForSelector('#s-closed.active');
  ok((await page.locator('#closed-body').innerText()).includes('different registration'),'cloud progress cannot be relabeled as another registration');
  await launch('REFUSED','33333333-3333-4333-8333-333333333333');await page.waitForSelector('#s-closed.active');
  ok((await page.locator('#closed-body').innerText()).includes('already using another browser'),'failed claim blocks play and explains recovery');
  await launch('MISSING','44444444-4444-4444-8444-444444444444');await page.waitForSelector('#s-closed.active');
  ok((await page.locator('#closed-body').innerText()).includes('could not be loaded'),'missing platform session cannot play unlogged fallback');
  ok(errors.length===0,'no browser errors: '+errors.join('; '));
  await context.close();
  // Stress the exact export builder with distinct profiles; no cross-user merge.
  const events=Array.from({length:500},(_,i)=>({event:'session_end',participant_code:'S'+i,pid:'S'+i,t:i,seq:0,run_id:'STRESS',info:JSON.stringify({completed:true,total_score:i,platform:{...profile,studentId:'S'+i,email:'student'+i+'@example.test'}})}));
  const rows=exporter.buildParticipants(events,exporter.artifactsFor({id:'STRESS'}),[],[]);
  ok(rows.length===500,'500 profiles produce 500 matched exported participants');
  for(const row of rows)ok(row.platform_studentId===row.participant_code&&row.total_score===Number(row.participant_code.slice(1)),'stress row preserves matched identity and play data');
  console.log('PROFILE INTEGRATION OK: '+checks+' checks (Chromium, fixture persistence, full profile, 500 participant exports)');
}finally{await browser.close();await new Promise(r=>server.close(r));}
