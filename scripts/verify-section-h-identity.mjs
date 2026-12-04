/**
 * Mount the real Section H register against isolated AuthContext/API fixtures.
 * No application server, database, stored credentials or external service is used.
 * Run: node scripts/verify-section-h-identity.mjs
 */
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "@playwright/test";

const root = process.cwd();
const fixture = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClientProvider} from '@tanstack/react-query';
import {queryClient} from '@/lib/queryClient';
import Register from './client/src/components/pms/ClassRegulatorySection';
import {createDefaultDevelopmentUser} from './shared/developmentUser';
const defaultUser=createDefaultDevelopmentUser();
window.fixture={user:null,replit:true,denied:false};
window.refreshQueries=()=>queryClient.invalidateQueries();
function App(){
  const [,render]=useState(0);
  window.setIdentity=(kind)=>{
    window.fixture.replit=kind==='replit';
    window.fixture.user=kind==='none'?null:kind==='replit'?defaultUser:{
      ...defaultUser,userUuid:kind==='ship'?'00000000-0000-4000-8000-000000000002':'00000000-0000-4000-8000-000000000003',
      userType:kind==='ship'?'Ship':'Office',role:kind==='ship'?'Vessel Admin':'Sail Admin'};
    render(n=>n+1);
  };
  return <QueryClientProvider client={queryClient}><Register componentId="fixture-component" classItem={true}/></QueryClientProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);
`;
const result = await build({
  stdin: { contents: fixture, resolveDir: root, loader: "tsx", sourcefile: "section-h-fixture.tsx" },
  bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{
    name: "isolated-context-and-transport",
    setup(b) {
      b.onResolve({filter:/^@\/contexts\/AuthContext$/},()=>({path:"auth",namespace:"fixture"}));
      b.onResolve({filter:/^(?:@\/lib\/queryClient|\.\/queryClient)$/},()=>({path:"query",namespace:"fixture"}));
      b.onResolve({filter:/^(?:@\/lib\/env|\.\/env)$/},a=>
        a.path.startsWith("@")||/\/sectionHRequest\.tsx?$/.test(a.importer)?{path:"env",namespace:"fixture"}:undefined);
      b.onResolve({filter:/^\.\/authToken$/},()=>({path:"token",namespace:"fixture"}));
      b.onLoad({filter:/.*/,namespace:"fixture"},({path:p})=>({
        resolveDir:root,loader:"js",contents:p==="auth"?
          "export function useAuth(){return {currentUser:window.fixture.user,sectionHUser:null,domain:'fixture-tenant'}}":
          p==="env"?"export const isReplit=()=>window.fixture.replit;":
          p==="token"?"export const getAccessToken=()=>null;":`
            import {QueryClient} from '@tanstack/react-query';
            export const queryClient=new QueryClient({defaultOptions:{
              queries:{retry:false,refetchOnWindowFocus:false},mutations:{retry:false}}});
            export async function apiRequest(method,url,data){
              const user=window.fixture.user;
              const response=await fetch(url,{method,credentials:'include',headers:{
                'Content-Type':'application/json','x-user-id':user?.userUuid||'',
                'x-user-type':user?.userType||'','x-user-role':encodeURIComponent(user?.role||'')},
                body:data===undefined?undefined:JSON.stringify(data)});
              if(!response.ok)throw Error(response.status+': '+await response.text());
              return response;
            }`
      }));
      b.onResolve({filter:/^@\//},a=>({path:path.join(root,"client/src",a.path.slice(2))+".tsx",
        external:false,namespace:"resolve-app"}));
      b.onLoad({filter:/.*/,namespace:"resolve-app"},async a=>{
        // Resolve .ts/.tsx through esbuild normally, without copying production code.
        const fs=await import("node:fs/promises");
        let file=a.path;
        try{await fs.access(file);}catch{file=file.replace(/\.tsx$/,".ts");}
        return {contents:await fs.readFile(file,"utf8"),loader:file.endsWith(".tsx")?"tsx":"ts",resolveDir:path.dirname(file)};
      });
    }
  }]
});
const source=result.outputFiles[0].text;
const server=http.createServer((req,res)=>{
  res.setHeader("Content-Type",req.url==="/fixture.js"?"text/javascript":"text/html");
  res.end(req.url==="/fixture.js"?source:'<div id="root"></div><script src="/fixture.js"></script>');
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const port=server.address().port;
let browser;
try {
  browser=await chromium.launch({executablePath:"/repl/tools/bin/chromium",headless:true,args:[
    "--no-sandbox","--no-proxy-server","--host-resolver-rules=MAP section-h.test 127.0.0.1"
  ]});
  const context=await browser.newContext();
  const calls=[],errors=[];
  let rows=[],denied=false,unreachable=false;
  const entry={id:1,ccruuid:"00000000-0000-4000-8000-000000000004",componentId:"fixture-component",
    classificationSocietyKey:"society",classificationSociety:"Fixture society",
    surveyTypeKey:"survey",surveyType:"Annual",surveyTypeCategory:"Annual",
    certificateNumber:"Fixture certificate",lastClassSurvey:"",nextSurveyDue:"",
    classRequirements:"",information:"",isDeleted:false};
  rows=[{...entry}];
  await context.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url()),headers=request.headers();
    assert.equal(url.hostname,"section-h.test","Unexpected external request");
    if(!url.pathname.startsWith("/technical/api/"))return route.continue();
    calls.push({path:url.pathname,method:request.method(),headers,body:request.postDataJSON()});
    if(unreachable)return route.abort("connectionfailed");
    const fulfill=(json,status=200)=>route.fulfill({status,json});
    if(url.pathname.endsWith("/access"))return fulfill({canView:true,canEdit:!denied&&headers["x-user-type"]==="Office",
      canViewRemoved:!denied&&headers["x-user-type"]==="Office",
      identityMode:headers["x-section-h-development"]?"replit-default":"verified",reason:denied?"Fixture read-only":"Office access only"});
    if(url.pathname.includes("/master-lists"))return fulfill([{listKey:url.searchParams.get("listType")==="classificationSociety"?"society":"survey",
      listValue:url.searchParams.get("listType")==="classificationSociety"?"Fixture society":"Annual",isActive:true}]);
    if(url.pathname.includes("/attachments"))return fulfill({files:[],activeCount:0,activeBytes:0});
    if(request.method()==="GET")return fulfill(rows.filter(r=>url.searchParams.has("includeDeleted")||!r.isDeleted));
    const targetId=Number(url.pathname.match(/\/(\d+)(?:\/restore)?$/)?.[1]);
    if(request.method()==="DELETE")rows=rows.map(r=>r.id===targetId?{...r,isDeleted:true}:r);
    else if(url.pathname.endsWith("/restore"))rows=rows.map(r=>r.id===targetId?{...r,isDeleted:false}:r);
    else if(request.method()==="POST")rows.push({...entry,id:2,...request.postDataJSON()});
    else if(request.method()==="PUT")rows=rows.map(r=>r.id===targetId?{...r,...request.postDataJSON()}:r);
    return fulfill(rows.at(-1)||{});
  });
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  await page.goto(`http://section-h.test:${port}`);
  await page.waitForFunction(()=>typeof window.setIdentity==="function");
  await page.waitForTimeout(100);
  assert.equal(calls.length,0,"Hydration/null identity must not request");
  assert.equal(await page.getByText("Please sign in to access Classification & Regulatory Data.",{exact:true}).count(),0);
  console.log("PASS null/hydrating AuthContext: no misleading sign-in alert and no API request");
  await page.evaluate(()=>{localStorage.setItem("pms_logged_out","1");window.setIdentity("replit");});
  const add=page.getByRole("button",{name:"Add entry",exact:true});
  await add.waitFor();
  assert(calls.some(c=>c.headers["x-section-h-development"]==="default-user"));
  await page.getByRole("button",{name:"Edit entry",exact:true}).click();
  await page.getByLabel("Certificate Number",{exact:true}).fill("Updated fixture");
  await page.getByRole("button",{name:"Save entry",exact:true}).click();
  await page.getByRole("button",{name:"Edit entry",exact:true}).waitFor();
  assert(calls.some(c=>c.method==="PUT"&&c.body.certificateNumber==="Updated fixture"));
  console.log("PASS Replit AuthContext user with sectionHUser=null and stale marker: load/edit/save");
  await page.getByRole("button",{name:"Add entry",exact:true}).click();
  await page.locator("select").nth(0).selectOption("society");
  await page.locator("select").nth(1).selectOption("survey");
  await page.getByRole("button",{name:"Save entry",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('[data-section-h-add]')?.disabled);
  assert(calls.some(c=>c.method==="POST"&&c.path.endsWith("component-class-regulatory")));
  console.log("PASS create entry preserves existing master selection and request");
  await page.getByRole("button",{name:"Remove entry",exact:true}).first().click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Remove entry",exact:true}).click();
  await page.getByRole("alertdialog").waitFor({state:"hidden"});
  await page.getByRole("checkbox",{name:"Show removed",exact:true}).check();
  await page.getByRole("button",{name:"Restore entry",exact:true}).click();
  await page.getByRole("button",{name:"Restore entry",exact:true}).waitFor({state:"hidden"});
  assert(calls.some(c=>c.method==="DELETE"));
  assert(calls.some(c=>c.method==="POST"&&c.path.endsWith("/restore")));
  console.log("PASS remove confirmation and restore retain their lifecycle requests");
  await page.getByRole("button",{name:/^Attachments for /}).first().click();
  await page.getByLabel("Choose PDF, DOC, or DOCX attachment",{exact:true}).waitFor();
  assert(calls.some(c=>c.path.includes("/attachments")&&c.headers["x-section-h-development"]==="default-user"));
  await page.keyboard.press("Escape");
  await page.getByLabel("Choose PDF, DOC, or DOCX attachment",{exact:true}).waitFor({state:"hidden"});
  console.log("PASS mounted attachment dialog receives the same AuthContext identity");
  await page.getByRole("button",{name:"Edit entry",exact:true}).first().click();
  const callsBeforeLogout=calls.length;
  await page.evaluate(()=>window.setIdentity("none"));
  await page.getByRole("button",{name:"Save entry",exact:true}).waitFor({state:"hidden"});
  await page.waitForTimeout(100);
  assert.equal(calls.length,callsBeforeLogout,"Logout sent an API request");
  assert.equal(await page.getByRole("button",{name:"Add entry",exact:true}).count(),0);
  console.log("PASS genuine AuthContext logout discards the draft and sends no request");
  await page.evaluate(()=>window.setIdentity("office"));
  await add.waitFor();
  assert.equal(await page.getByRole("button",{name:"Save entry",exact:true}).count(),0);
  assert(calls.some(c=>c.headers["x-user-id"]==="00000000-0000-4000-8000-000000000003"&&!c.headers["x-section-h-development"]));
  console.log("PASS real Office profile retained after login; old draft not inherited");
  await page.evaluate(()=>window.setIdentity("ship"));
  await page.getByText("Office access only",{exact:true}).waitFor();
  assert.equal(await add.count(),0);
  assert(calls.some(c=>c.headers["x-user-type"]==="Ship"&&!c.headers["x-section-h-development"]));
  console.log("PASS real Ship profile is not replaced/upgraded; existing management denial retained");
  await page.evaluate(()=>window.setIdentity("office"));await add.waitFor();
  denied=true;await page.evaluate(()=>window.refreshQueries());
  await page.getByText("Fixture read-only",{exact:true}).waitFor();
  assert.equal(await add.count(),0);
  console.log("PASS backend access denial still hides management controls");
  denied=false;await page.evaluate(()=>window.refreshQueries());await add.waitFor();
  unreachable=true;await page.evaluate(()=>window.refreshQueries());
  await page.getByRole("button",{name:"Retry records",exact:true}).waitFor();
  assert.equal(await add.count(),0);
  console.log("PASS unavailable backend does not produce a successful save or enable management");
  assert.deepEqual(errors,[]);
  await context.close();
} finally {
  if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
