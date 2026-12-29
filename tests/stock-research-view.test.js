const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(require('node:path').resolve('packages/module-stock/src/stockResearchView.js')));
const A = { market:'US',symbol:'AAPL',assetType:'stock' };
const B = { market:'US',symbol:'MSFT',assetType:'stock' };
const row = target => ({target,latestReport:null,latestRun:null});
const index = targets => ({enabled:true,ready:true,configured:true,targets:targets.map(row)});
const deferred = () => {let resolve,reject; const promise=new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject};};
test('单标的严格POST、防重复、失败保旧、重试及迟到选择隔离',async()=>{
 const {createResearchView,researchKey}=await load();let gate=deferred();let postCalls=[];let historyFail=false;
 const view=createResearchView(async(path,opts)=>{
  if(opts?.method==='POST'){postCalls.push(JSON.parse(opts.body));return gate.promise;}
  if(path==='/stock-research')return index([A,B]);
  if(path.includes('?')){if(historyFail)throw Error('offline');return {reports:[{id:'old'}],runs:[],limit:50};}
  return {report:{id:'old',target:A}};
 });
 await view.refresh(); await view.load(A);assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'old');
 const generating=view.generate({...A,quantity:100,notes:'PRIVATE'});await view.generate(A);assert.deepEqual(postCalls,[A]);
 view.select(B);gate.reject(Object.assign(Error('failed'),{payload:{run:{status:'failed',errorCode:'RESEARCH_SOURCE_FAILED'}}}));await generating;
 assert.equal(view.getSnapshot().selected,researchKey(B));assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'old');assert.ok(view.getSnapshot().entries[researchKey(A)].generationError);
 gate=deferred();const retry=view.generate(A); gate.resolve({report:{id:'new',target:A},run:{status:'succeeded'}});await retry;
 assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'new');assert.equal(view.getSnapshot().entries[researchKey(A)].generationError,'');
 historyFail=true;await view.load(A);assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'new');assert.ok(view.getSnapshot().entries[researchKey(A)].loadError);
});
test('禁用、未持仓、已运行时不发生成请求；过期详情响应不覆盖新选择',async()=>{
 const {createResearchView,researchKey}=await load();let calls=0;const gate=deferred();
 const view=createResearchView(async(path,opts)=>{if(opts){calls++;return {}; }if(path==='/stock-research')return {...index([A]),enabled:false};if(path.includes('?'))return {reports:[{id:'first'},{id:'second'}],runs:[],limit:50};if(path.endsWith('first'))return gate.promise;return {report:{id:'second',target:A}};});
 await view.refresh();await view.generate(A);await view.generate(B);assert.equal(calls,0);
 const first=view.load(A);await new Promise(resolve=>setImmediate(resolve));await view.openReport(A,'second');gate.resolve({report:{id:'first',target:A}});await first;
 assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'second');
});
test('生成期间迟到历史/列表不能回退新报告，失败运行进入历史，运行中拒绝重复',async()=>{
 const {createResearchView,researchKey}=await load();const post=deferred(),detail=deferred(),list=deferred();let refreshes=0,posts=0;
 const view=createResearchView(async(path,opts)=>{if(opts){posts++;return post.promise;}if(path==='/stock-research'){refreshes++;return refreshes===1?index([A]):list.promise;}if(path.includes('?'))return {reports:[{id:'old'}],runs:[],limit:50};return detail.promise;});
 await view.refresh();const generating=view.generate(A);const loading=view.load(A);await new Promise(r=>setImmediate(r));const refreshing=view.refresh();
 post.resolve({report:{id:'new',target:A},run:{id:'success',status:'succeeded'}});await generating;
 detail.resolve({report:{id:'old',target:A}});list.resolve({...index([A]),targets:[{target:A,latestReport:{id:'old'},latestRun:{status:'running'}}]});await Promise.all([loading,refreshing]);
 assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'new');assert.equal(view.getSnapshot().index.targets[0].latestReport.id,'new');assert.equal(view.getSnapshot().loading,false);
 const failed=createResearchView(async(path,opts)=>{if(opts)throw Object.assign(Error('fail'),{payload:{run:{id:'failure',status:'failed'}}});if(path==='/stock-research')return index([A]);return {reports:[],runs:[],limit:50};});
 await failed.refresh();await failed.load(A);await failed.generate(A);assert.equal(failed.getSnapshot().entries[researchKey(A)].history.runs[0].id,'failure');
 const running=createResearchView(async(path,opts)=>{if(opts){posts++;return {};}return {...index([A]),targets:[{target:A,latestRun:{status:'running'}}]};});await running.refresh();await running.generate(A);assert.equal(posts,1);
});
test('刷新以服务器最近运行替换页面旧运行，保留历史报告选择',async()=>{
 const {createResearchView,researchKey}=await load();let latestRun=null;
 const view=createResearchView(async(path,opts)=>{if(opts)return {report:{id:'saved',target:A},run:{id:'own',status:'succeeded'}};return {...index([A]),targets:[{target:A,latestRun}]};});
 await view.refresh();await view.generate(A);latestRun={id:'remote',status:'failed',errorCode:'RESEARCH_RUN_INTERRUPTED'};await view.refresh();
 assert.equal(view.getSnapshot().entries[researchKey(A)].run.id,'remote');assert.equal(view.getSnapshot().entries[researchKey(A)].report.id,'saved');
});
test('报告展示区分不足/过期/不可比，不伪造昨日变化与事件；链接只许http(s)',async()=>{
 const {researchPresentation,safeResearchUrl}=await load();
 const report={target:A,stance:'insufficient',dataCutoff:'2026-10-01T20:00:00Z',horizon:'weeks',templateVersion:'v1',model:'fixture',gaps:[{code:'STALE_SOURCE'}]};
 assert.equal(researchPresentation(report,null,Date.parse('2026-10-15T00:00:00Z')).stale,true);
 assert.equal(researchPresentation(report,null).comparison,'暂无上一期，不做变化判断。');
 assert.equal(researchPresentation(report,{...report,model:'other'}).comparable,false);
 assert.equal(researchPresentation(report,{...report,dataCutoff:'2026-09-30T20:00:00Z'}).comparable,true);
 assert.match(researchPresentation(report,{...report,dataCutoff:'2026-09-30T20:00:00Z'}).comparison,/不足.*不.*方向/);
 assert.equal(safeResearchUrl('javascript:alert(1)'),null);assert.equal(safeResearchUrl('data:text/html,a'),null);assert.equal(safeResearchUrl('https://www.sec.gov/Archives/fixture'),'https://www.sec.gov/Archives/fixture');
});
test('研究视图只读初始化、保留选择与首次失败/刷新失败区分',async()=>{
 const {createResearchView}=await load(); let fail=false;
 const calls=[]; const view=createResearchView(async(path,opts)=>{calls.push([path,opts]);if(fail)throw Error('offline');return index([A,B]);});
 await view.refresh(); assert.equal(view.getSnapshot().selected,'US:AAPL:stock'); assert.equal(calls.length,1);assert.equal(calls[0][1],undefined);
 view.select(B); fail=true; await view.refresh(); assert.equal(view.getSnapshot().selected,'US:MSFT:stock');assert.equal(view.getSnapshot().index.targets.length,2);assert.ok(view.getSnapshot().error);
 const empty=createResearchView(async()=>{throw Error('offline');});await empty.refresh(); assert.equal(empty.getSnapshot().index,null);
});
