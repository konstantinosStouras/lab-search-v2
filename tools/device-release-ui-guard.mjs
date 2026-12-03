import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,dirname,extname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const APP=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const {chromium}=await import(process.env.PW?pathToFileURL(process.env.PW):'playwright');
const hook=`
window.testDeviceRelease=function(){
  LOCAL=false;
  current={id:'release-test',code:'RELEASE',status:'open',params:{}};
  roster=[{code:'SYNTHETIC',sequence:'A',claimedByUid:'old-browser',status:'started'}];
  rosterRecs={SYNTHETIC:{completed:false,rounds_done:3,platform:{name:'Synthetic Student'},score:42}};
  window.releaseCalls=[];
  FB.releaseParticipantDevice=async(run,code)=>{window.releaseCalls.push([run,code]);roster[0].claimedByUid=null;};
  FB.listRoster=async()=>roster;
  FB.listParticipants=async()=>[{participant_code:'SYNTHETIC',...rosterRecs.SYNTHETIC}];
  FB.audit=async()=>{};
  paintRoster();
};
`;
const server=createServer(async(req,res)=>{
  try{
    let p=new URL(req.url,'http://fixture').pathname;if(p.endsWith('/'))p+='index.html';
    let body;
    if(p.endsWith('/firebase-config.js'))body='window.FIREBASE_CONFIG={};';
    else {body=await readFile(resolve(APP,p.replace(/^\/lab\/search-v2\//,'')));}
    if(p.endsWith('/admin/admin.js'))body=body.toString().replace(/\}\)\(\);\s*$/,hook+'})();');
    res.setHeader('content-type',({'.js':'text/javascript','.html':'text/html','.css':'text/css'})[extname(p)]||'application/octet-stream');res.end(body);
  }catch{res.statusCode=404;res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true});
try{
  const page=await browser.newPage({viewport:{width:1600,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/lab/search-v2/admin/`);
  await page.waitForSelector('#a-dash.active');
  await page.evaluate(()=>testDeviceRelease());
  await page.locator('.tab[data-tab="roster"]').click();
  const button=page.locator('[data-release-device="SYNTHETIC"]');await button.waitFor({state:'visible'});
  page.once('dialog',dialog=>{assert.match(dialog.message(),/registration, progress, scores/);return dialog.dismiss();});
  await button.click();assert.equal(await page.evaluate(()=>releaseCalls.length),0,'cancel leaves ownership intact');
  page.once('dialog',dialog=>dialog.accept());await button.click();
  await page.waitForFunction(()=>releaseCalls.length===1);
  assert.deepEqual(await page.evaluate(()=>releaseCalls[0]),['release-test','SYNTHETIC']);
  await button.waitFor({state:'detached'});
  assert.match(await page.locator('#roster-table').innerText(),/SYNTHETIC/,'participant remains after release');
  assert.deepEqual(errors,[]);
  console.log('PASS device-release UI: visible action, explicit confirmation, cancel preserves ownership, accepted action releases exact participant, row remains');
}finally{await browser.close();await new Promise(r=>server.close(r));}
