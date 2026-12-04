/**
 * Source-backed UUID regression tests. No application server or database is used.
 * RH mutation bodies are extracted verbatim; ClassRegulatoryAttachments is mounted.
 * Run: node scripts/verify-http-uuid.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import ts from 'typescript';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const root = process.cwd();
const rhPath = 'client/src/pages/pms/RunningHours.tsx';
const attachmentPath = 'client/src/components/pms/ClassRegulatoryAttachments.tsx';
const rhSource = ts.createSourceFile(rhPath, await fs.readFile(rhPath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function variable(name) {
  let result;
  function walk(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(rhSource) === name) result = node;
    ts.forEachChild(node, walk);
  }
  walk(rhSource);
  assert.ok(result, `Missing production declaration: ${name}`);
  return result;
}
function mutation(name) {
  const member = variable(name).initializer.arguments[0].properties.find(p => p.name?.getText(rhSource) === 'mutationFn');
  assert.ok(member);
  return member.initializer.getText(rhSource);
}

// The unchanged UI and access checks run in the isolated mounted component.
// Observe only its selected upload ID; no production observability is added.
const attachmentSource = await fs.readFile(attachmentPath, 'utf8');
const uploadState = 'const [uploadUuid, setUploadUuid] = useState("");';
assert.ok(attachmentSource.includes(uploadState));
const fixture = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClientProvider} from '@tanstack/react-query';
import {queryClient} from '@/lib/queryClient';
import Attachments from './client/src/components/pms/ClassRegulatoryAttachments';
import {operationForPayload as actualOperation, runRhSubmissionQueue, submissionFailure} from './client/src/pages/pms/rhSubmissionQueue';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function check(value, message) { if (!value) throw Error(message); }
function same(a,b) { return JSON.stringify(a) === JSON.stringify(b); }
function makeRh() {
  const calls = [], outcomes = [];
  let rejectRequest = false, rejectInit = false, hold, inFlight = 0, peak = 0;
  const singleBusy={current:false}, singleOperation={current:undefined};
  const bulkBusy={current:false}, bulkOperations={current:{}};
  const currentUser={fullName:'Fixture', userUuid:'00000000-0000-4000-8000-000000000010'};
  const operationForPayload=(...args)=>{if(rejectInit) throw Error('fixture UUID initialization failed');return actualOperation(...args);};
  const setSingleOutcome=value=>outcomes.push(value);
  const setBulkOutcomes=()=>{}, setBulkProgress=()=>{}, setBulkUpdateData=()=>{}, setBulkUpdateErrors=()=>{};
  const apiRequest=async(method,url,body)=>{
    calls.push({method,url,body}); peak=Math.max(peak,++inFlight);
    try { if(hold) await hold; if(rejectRequest) throw Error(rejectRequest); return {ok:true}; }
    finally {inFlight--;}
  };
  const single=${mutation('cascadeUpdateMutation')};
  const bulk=${mutation('bulkUpdateRunningHours')};
  return {single,bulk,calls,outcomes,singleBusy,singleOperation,bulkBusy,bulkOperations,
    failInit:value=>rejectInit=value, failRequest:value=>rejectRequest=value, hold:value=>hold=value, peak:()=>peak};
}
window.runRhCases=async()=>{
  const result=[];
  const base={parentComponentId:'fixture-parent',mode:'setTotal',value:1301,
    dateUpdated:'04-Dec-2026',comments:'fixture',rhValidationEnabled:true};
  const payloads=[base,{...base,mode:'addDelta',value:1},
    {...base,value:100,meterReplaced:true,oldMeterFinal:'1300',newMeterStart:'100',
      isRenewalReset:true,renewalActionType:'Replaced',renewalReason:'Fixture replacement'},
    {...base,value:0,meterReplaced:true,isRenewalReset:true,renewalActionType:'Renewed',
      renewalReason:'Fixture confirmed reset',renewalReference:'fixture',renewalEvidenceUrls:[]}];
  for(const payload of payloads){
    const h=makeRh();await h.single(payload);
    const {requestId,...sent}=h.calls[0].body;
    check(uuidPattern.test(requestId)&&same(sent,payload),'Single payload or ID changed');
    check(h.calls.length===1&&!h.singleBusy.current&&h.singleOperation.current.status==='Saved','Single result changed');
  }
  result.push('single Set Total/Add Delta, meter replacement and confirmed reset: unchanged payloads and valid IDs');
  {
    const h=makeRh();
    const updates=payloads.map((p,i)=>({...p,componentId:'fixture-'+i}));
    await h.bulk(updates);
    check(h.calls.length===4&&h.peak()===1&&!h.bulkBusy.current,'Bulk must remain serial');
    h.calls.forEach(({body},i)=>{
      const p=updates[i];
      check(uuidPattern.test(body.requestId)&&body.parentComponentId===p.componentId&&body.mode===p.mode&&body.value===p.value,'Bulk identity/mode changed');
      for(const key of ['dateUpdated','comments','rhValidationEnabled','meterReplaced','oldMeterFinal','newMeterStart'])
        check(body[key]===p[key],'Bulk field changed: '+key);
      check(body.userId==='Fixture','Existing attribution changed');
    });
    result.push('bulk modes and replacement/reset input: existing mapping, per-row UUIDs and serial queue');
  }
  {
    const original={value:1,nested:{reading:1}}, first=actualOperation(original);
    original.nested.reading=2;
    check(first.payload.nested.reading===1,'Payload must remain cloned');
    const failed={...first,status:'Failed'}, unknown={...first,status:'Unknown'};
    check(actualOperation(failed.payload,failed)===failed,'Failed retry must reuse ID/object');
    check(actualOperation({value:999},unknown)===unknown,'Unknown must retain original payload and ID');
    check(actualOperation({value:2},failed).requestId!==first.requestId,'Changed failed input needs fresh ID');
    check(actualOperation(first.payload,{...first,status:'Saved'}).requestId!==first.requestId,'New operation after Saved needs fresh ID');
    const ids=Array.from({length:1000},()=>actualOperation({value:1}).requestId);
    check(ids.every(id=>uuidPattern.test(id))&&new Set(ids).size===1000,'UUID format/uniqueness');
    result.push('cloning, failed/unknown retry reuse, fresh-operation lifecycle and 1000 unique UUID-v4 values');
  }
  {
    const h=makeRh();h.failInit(true);
    let caught=false;try{await h.single(base);}catch(e){caught=/UUID initialization/.test(e.message);}
    check(caught&&!h.singleBusy.current&&h.calls.length===0&&!h.singleOperation.current&&h.outcomes.length===0,
      'Initialization must not acquire busy, send a request or create an Unknown operation');
    h.failInit(false);await h.single(base);
    check(h.calls.length===1&&!h.singleBusy.current,'Next update blocked by stale busy');
    result.push('forced initialization failure: no request/outcome, busy clear, next submission works');
  }
  {
    const h=makeRh();let release;h.hold(new Promise(r=>release=r));
    const first=h.single(base);
    let guarded=false;try{await h.single(base);}catch(e){guarded=/already running/.test(e.message);}
    check(guarded&&h.calls.length===1,'Existing concurrent-submission guard changed');
    release();await first;check(!h.singleBusy.current,'Success cleanup');
    for(const [failure,status] of [['400: {"outcome":"rejected","error":"fixture"}','Failed'],['network response lost','Unknown']]){
      const r=makeRh();r.failRequest(failure);
      try{await r.single(base);}catch{}
      const id=r.singleOperation.current.requestId;
      check(r.singleOperation.current.status===status&&!r.singleBusy.current,'Failure classification/cleanup changed');
      r.failRequest(false);await r.single(base);
      check(r.calls[1].body.requestId===id,'Request retry identity changed');
    }
    result.push('concurrent-save guard and success/Failed/Unknown cleanup/retry identities preserved');
  }
  {
    const entries=[0,1,2,3].map(i=>['row-'+i,actualOperation({index:i})]);
    entries[3][1].status='Saved';
    const outcomes=new Map();let active=0,peak=0,calls=0;
    await runRhSubmissionQueue(entries,async body=>{
      peak=Math.max(peak,++active);calls++;await Promise.resolve();active--;
      if(body.index===1)throw Error('400: {"outcome":"rejected","error":"fixture"}');
      if(body.index===2)throw Error('network response lost');
    },(id,operation)=>outcomes.set(id,operation));
    check(peak===1&&calls===3&&outcomes.get('row-0').status==='Saved'&&outcomes.get('row-1').status==='Failed'&&outcomes.get('row-2').status==='Unknown'&&!outcomes.has('row-3'),'Queue continuation/skip contract');
    result.push('queue continues after failures, preserves outcomes and skips Saved rows');
  }
  return result;
};
const componentId='fixture-component',entryUuid='00000000-0000-4000-8000-000000000020',securityScope='fixture';
const accessKey=['/technical/api/component-class-regulatory/'+componentId+'/access',securityScope];
window.fixtureAccess=value=>queryClient.setQueryData(accessKey,{canEdit:value,identityMode:'verified'});
window.fixtureAccess(true);
function App(){
  const [tick,setTick]=useState(0);window.fixtureRerender=()=>setTick(x=>x+1);
  return <QueryClientProvider client={queryClient}><div data-render={tick}><Attachments
    componentId={componentId} entryUuid={entryUuid} parentDeleted={false} canEdit={true}
    canViewRemoved={false} currentUser={{id:1,userUuid:'fixture-user',userType:'Office'}}
    securityScope={securityScope} societyName="Fixture society" certificateNumber="Fixture certificate"
  /></div></QueryClientProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);
`;

const mocks = {
  '@/lib/queryClient': `import {QueryClient} from '@tanstack/react-query';export const queryClient=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});`,
  '@/lib/sectionHRequest': `export async function sectionHRequest(user,method,url,body){const response=await fetch(url,{method,body});if(!response.ok)throw Error(response.status+': '+await response.text());return response;}`,
  '@/hooks/use-toast': `export const useToast=()=>({toast:()=>({dismiss(){},update(){}})});`,
};
const bundle = await build({
  stdin: { contents: fixture, resolveDir: root, sourcefile: 'http-uuid-fixture.tsx', loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  define: {'process.env.NODE_ENV':'"test"'},
  plugins: [{
    name:'http-uuid-isolation',
    setup(b) {
      b.onResolve({filter:/^@\//},args=>mocks[args.path]?{path:args.path,namespace:'fixture'}:undefined);
      b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:mocks[args.path],loader:'tsx',resolveDir:root}));
      b.onLoad({filter:/ClassRegulatoryAttachments\.tsx$/},()=>({
        contents:attachmentSource.replace(uploadState,uploadState+'\nwindow.fixtureUploadId=uploadUuid;'),
        loader:'tsx',resolveDir:path.join(root,'client/src/components/pms'),
      }));
    },
  }],
});
const server=http.createServer((req,res)=>{
  if(req.method!=='GET'||!['/','/fixture.js','/favicon.ico'].includes(req.url)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',req.url==='/fixture.js'?'text/javascript':'text/html');
  res.end(req.url==='/fixture.js'?bundle.outputFiles[0].text:'<!doctype html><div id="root"></div><script src="/fixture.js"></script>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
const results=[];
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/repl/tools/bin/chromium',
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server','--host-resolver-rules=MAP offline-uuid.test 127.0.0.1']});
  for(const host of ['127.0.0.1','offline-uuid.test']){
    const origin=`http://${host}:${server.address().port}`;
    const context=await browser.newContext({serviceWorkers:'block'});
    const errors=[],writes=[];
    let rejectUpload=true;
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===origin&&['/','/fixture.js','/favicon.ico'].includes(url.pathname))return route.continue();
      assert.equal(url.origin,origin,'No external network');
      assert.match(url.pathname,/^\/technical\/api\/section-h-entries\//);
      if(req.method()==='GET')return route.fulfill({json:{files:[],activeCount:0,activeBytes:0}});
      assert.equal(req.method(),'POST','No real lifecycle or business action');
      writes.push({body:req.postDataBuffer(),headers:req.headers()});
      return route.fulfill({status:rejectUpload?500:200,json:rejectUpload?{error:'fixture retry'}:{ccrauuid:'fixture'}});
    });
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    try{
      await page.goto(origin);
      await page.waitForFunction(()=>typeof window.runRhCases==='function');
      const capabilities=await page.evaluate(()=>({secure:isSecureContext,native:typeof crypto.randomUUID,rng:typeof crypto.getRandomValues}));
      assert.equal(capabilities.secure,host==='127.0.0.1');
      assert.equal(capabilities.native,host==='127.0.0.1'?'function':'undefined');
      assert.equal(capabilities.rng,'function');
      console.log('CAPABILITIES',host,JSON.stringify(capabilities));
      for(const result of await page.evaluate(()=>window.runRhCases())){results.push(`${host}: ${result}`);console.log('PASS',results.at(-1));}
      await page.getByRole('button',{name:'Attachments for Fixture society, certificate Fixture certificate'}).click();
      const input=page.getByLabel('Choose PDF, DOC, or DOCX attachment',{exact:true});
      await input.waitFor();
      await page.getByText('No attachments have been added to this entry.',{exact:true}).waitFor();
      const files=[
        {name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nfixture')},
        {name:'fixture.doc',mimeType:'application/msword',buffer:Buffer.from('fixture doc')},
        {name:'fixture.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:Buffer.from('fixture docx')},
      ];
      let previous;
      for(const file of files){
        await input.setInputFiles(file);
        await page.waitForFunction(()=>!!window.fixtureUploadId);
        const id=await page.evaluate(()=>window.fixtureUploadId);assert.match(id,uuidPattern);assert.notEqual(id,previous);previous=id;
        await page.evaluate(()=>window.fixtureRerender());
        assert.equal(await page.evaluate(()=>window.fixtureUploadId),id);
        assert.equal(writes.length,0,'Selecting/rerendering alone must not save');
      }
      // Existing clear/cancel and invalid-file handling must retain their behavior.
      await input.setInputFiles([]);
      await page.waitForFunction(()=>window.fixtureUploadId==='');
      assert.equal(await page.getByRole('button',{name:'Upload file',exact:true}).isDisabled(),true);
      for(const [file,message] of [
        [{name:'bad.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')},'Choose a PDF, DOC, or DOCX file with a matching document type.'],
        [{name:'wrong.pdf',mimeType:'text/plain',buffer:Buffer.from('fixture')},'Choose a PDF, DOC, or DOCX file with a matching document type.'],
        [{name:'empty.pdf',mimeType:'application/pdf',buffer:Buffer.alloc(0)},'Empty documents cannot be uploaded.'],
        [{name:'large.pdf',mimeType:'application/pdf',buffer:Buffer.alloc(10*1024*1024+1)},'Each attachment must be 10 MB or smaller.'],
      ]){
        await input.setInputFiles(file);await page.getByText(message,{exact:true}).waitFor();
        assert.equal(await page.evaluate(()=>window.fixtureUploadId),'');
      }
      await input.setInputFiles(files[0]);
      await page.waitForFunction(()=>!!window.fixtureUploadId);
      const id=await page.evaluate(()=>window.fixtureUploadId);
      await page.getByRole('button',{name:'Upload file',exact:true}).click();
      await page.getByRole('button',{name:'Retry upload',exact:true}).waitFor();
      assert.equal(writes.length,1);assert.equal(await page.evaluate(()=>window.fixtureUploadId),id);
      rejectUpload=false;
      await page.getByRole('button',{name:'Retry upload',exact:true}).click();
      await page.waitForFunction(()=>window.fixtureUploadId==='');
      assert.equal(writes.length,2);
      for(const write of writes){
        assert.match(write.headers['content-type'],/^multipart\/form-data; boundary=/);
        assert.ok(write.body.includes(Buffer.from(id)),'Multipart must preserve selected attachmentUuid');
        assert.ok(write.body.includes(Buffer.from('name="attachmentUuid"')));
        assert.ok(write.body.includes(files[0].buffer),'Multipart bytes must be unchanged');
      }
      await input.setInputFiles(files[0]);
      await page.evaluate(()=>window.fixtureAccess(false));
      await page.getByRole('button',{name:'Upload file',exact:true}).click();
      await page.getByText('Edit access could not be confirmed. No attachment was changed.',{exact:true}).waitFor();
      assert.equal(writes.length,2,'Existing access denial must still prevent upload');
      assert.deepEqual(errors,[]);
      results.push(`${host}: mounted attachment select/rerender/clear/validation, multipart retry identity/bytes and existing access denial`);
      console.log('PASS',results.at(-1));
    }finally{await context.close();}
  }
  console.log(`PASS ${results.length} groups; ordinary HTTP verified, all API writes intercepted, no application database accessed`);
}finally{
  if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
