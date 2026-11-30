// Public-only IndexNow notifier. No private source, user data or model calls.
import assert from "node:assert/strict";
import {readFile,mkdir,writeFile,rename} from "node:fs/promises";
import {dirname} from "node:path";
const ORIGIN="https://aljamharah.pages.dev";
const ENDPOINT="https://www.bing.com/indexnow";
const URL_PATTERN=/^https:\/\/aljamharah\.pages\.dev\/(?:|catalog|lexicon|library|poets|jmr|(?:poet|poem|book)--[A-Za-z0-9_-]{1,180})$/;
const LIMIT=1000;
const validKey=k=>typeof k==="string"&&/^[a-f0-9]{32}$/.test(k);
const isMap=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
function validPages(pages){
 if(!isMap(pages)||Object.keys(pages).length>20000)throw Error("Invalid page fingerprint map");
 for(const [url,hash] of Object.entries(pages))if(!URL_PATTERN.test(url)||typeof hash!=="string"||!/^[a-f0-9]{64}$/.test(hash))throw Error("Unsafe URL or fingerprint");
 return pages;
}
function manifest(data){
 if(!isMap(data)||data.version!==1||Object.keys(data).sort().join(",")!=="pages,version")throw Error("Invalid manifest version");
 const pages=validPages(data.pages);
 if(!Object.hasOwn(pages,ORIGIN+"/"))throw Error("Missing homepage");
 return pages;
}
function changed(current,previous){return Object.keys(current).filter(u=>current[u]!==previous[u]).sort();}
function locs(xml){return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]);}
async function get(path,request=fetch){
 const r=await request(ORIGIN+path,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),headers:{"Cache-Control":"no-cache"}});
 if(r.status!==200)throw Error("Public preflight HTTP "+r.status);
 const t=await r.text();if(Buffer.byteLength(t)>6000000)throw Error("Public preflight size exceeded");
 return t;
}
async function sitemap(request=fetch){
 const root=await get("/sitemap.xml",request);
 let urls=[];
 if(/<sitemapindex[\s>]/.test(root)){
  const shards=locs(root);
  if(!shards.length||shards.length>20||new Set(shards).size!==shards.length)throw Error("Unsafe sitemap shard count");
  for(const shard of shards){
   if(!/^https:\/\/aljamharah\.pages\.dev\/sitemap-\d+\.xml$/.test(shard))throw Error("Unexpected sitemap shard");
   const xml=await get(new URL(shard).pathname,request);
   if(!/<urlset[\s>]/.test(xml))throw Error("Invalid sitemap shard");
   urls.push(...locs(xml));
  }
 }else{
  if(!/<urlset[\s>]/.test(root))throw Error("Invalid sitemap");
  urls=locs(root);
 }
 if(!urls.length||urls.length>20000||new Set(urls).size!==urls.length||urls.some(u=>!URL_PATTERN.test(u)))throw Error("Unsafe sitemap URLs");
 return urls.sort();
}
async function preflight(key,request=fetch){
 if(!validKey(key))throw Error("Invalid key format");
 const proof=await get("/"+key+".txt",request);
 if(proof.trim()!==key)throw Error("Verification file mismatch");
 const pages=manifest(JSON.parse(await get("/indexnow-manifest.json",request)));
 const urls=await sitemap(request);
 if(JSON.stringify(Object.keys(pages).sort())!==JSON.stringify(urls))throw Error("Public manifest/sitemap mismatch; refuse submission");
 return pages;
}
async function notify(key,previous,request=fetch,bootstrap=false){
 validPages(previous);
 const pages=await preflight(key,request);
 // The existing sitemap is already discovered. On first setup, notify only the recently updated homepage.
 if(bootstrap)previous=Object.fromEntries(Object.entries(pages).filter(([url])=>url!==ORIGIN+"/"));
 const pending=changed(pages,previous),batch=pending.slice(0,LIMIT);
 const state=Object.fromEntries(Object.keys(pages).filter(u=>Object.hasOwn(previous,u)).map(u=>[u,previous[u]]));
 if(!batch.length)return {state,submitted:0,remaining:0,status:0};
 const r=await request(ENDPOINT,{method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),headers:{"Content-Type":"application/json; charset=utf-8"},body:JSON.stringify({host:new URL(ORIGIN).hostname,key,urlList:batch})});
 if(![200,202].includes(r.status)){const error=Error("IndexNow submission not accepted; HTTP "+r.status);error.httpStatus=r.status;throw error;}
 for(const u of batch)state[u]=pages[u];
 return {state,submitted:batch.length,remaining:pending.length-batch.length,status:r.status};
}
async function selfTest(){
 const key="1".repeat(32),home=ORIGIN+"/",poem=ORIGIN+"/poem--sample",a="a".repeat(64),b="b".repeat(64);
 let pages={[home]:a,[poem]:b},status=200,calls=[];
 const fake=async(url,opts)=>{
  if(url===ORIGIN+"/"+key+".txt")return new Response(key);
  if(url===ORIGIN+"/indexnow-manifest.json")return new Response(JSON.stringify({version:1,pages}));
  if(url===ORIGIN+"/sitemap.xml")return new Response("<urlset>"+Object.keys(pages).map(u=>"<url><loc>"+u+"</loc></url>").join("")+"</urlset>");
  if(url===ENDPOINT){calls.push(JSON.parse(opts.body));return new Response(null,{status});}
  throw Error("Unexpected request");
 };
 const first=await notify(key,{},fake,true);assert.equal(first.submitted,1);assert.deepEqual(calls[0].urlList,[home]);assert.equal(first.state[poem],b);calls=[];
 let result=await notify(key,{},fake);assert.equal(result.submitted,2);assert.equal(calls.length,1);assert.deepEqual(calls[0].urlList,[home,poem].sort());
 result=await notify(key,result.state,fake);assert.equal(result.submitted,0);assert.equal(calls.length,1);
 pages[poem]=a;result=await notify(key,result.state,fake);assert.equal(result.submitted,1);assert.deepEqual(calls.at(-1).urlList,[poem]);
 status=429;pages[poem]=b;await assert.rejects(notify(key,result.state,fake),/429/);assert.equal(result.state[poem],a);
 status=202;result=await notify(key,result.state,fake);assert.equal(result.status,202);
 delete pages[poem];result=await notify(key,result.state,fake);assert.equal(result.submitted,0);assert.ok(!Object.hasOwn(result.state,poem));
 pages[ORIGIN+"/admin"]=a;const before=calls.length;await assert.rejects(notify(key,{},fake),/Unsafe/);assert.equal(calls.length,before);
 delete pages[ORIGIN+"/admin"];await assert.rejects(notify(key,{},async(url,opts)=>url.endsWith("/sitemap.xml")?new Response("<urlset><loc>"+poem+"</loc></urlset>"):fake(url,opts)),/mismatch/);assert.equal(calls.length,before);
 console.log("INDEXNOW_NOTIFIER_SELF_TEST_PASS");
}
if(process.argv.includes("--self-test"))await selfTest();
else{
 const path=process.env.INDEXNOW_STATE||".indexnow-state/snapshot.json";
 const hold=path+".hold";
 try{
  if(process.env.GITHUB_EVENT_NAME!=="workflow_dispatch"){
   let paused=false;try{await readFile(hold,"utf8");paused=true;}catch(e){if(e.code!=="ENOENT")throw e;}
   if(paused){console.log("INDEXNOW_PAUSED ownership or payload rejected; manual review required");process.exit(0);}
  }
  let previous={},bootstrap=false;
  try{previous=validPages(JSON.parse(await readFile(path,"utf8")));}catch(e){if(e.code!=="ENOENT")throw Error("Invalid stored notification state");bootstrap=true;}
  const result=await notify(process.env.INDEXNOW_KEY,previous,fetch,bootstrap);
  console.log("INDEXNOW_BOOTSTRAP "+bootstrap);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path+".tmp",JSON.stringify(result.state),"utf8");await rename(path+".tmp",path);
  if(process.env.GITHUB_EVENT_NAME==="workflow_dispatch"&&result.submitted>0){const {rm}=await import("node:fs/promises");await rm(hold,{force:true});}
  console.log("INDEXNOW_RESULT submitted="+result.submitted+" remaining="+result.remaining+" http="+result.status);
  if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,"state_ready=true\n",{flag:"a"});
 }catch(e){
  if([403,422].includes(e.httpStatus)){
   await mkdir(dirname(path),{recursive:true});await writeFile(hold,String(e.httpStatus),"utf8");
   if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,"state_ready=true\n",{flag:"a"});
  }
  console.error("INDEXNOW_FAIL "+(e.message||"unknown").replace(/[a-f0-9]{32,}/g,"[redacted]"));process.exitCode=1;
 }
}
