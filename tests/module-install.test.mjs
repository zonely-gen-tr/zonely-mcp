import {makeZip,fixtureArchive} from './zip-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {installModule} from '../src/module-install.mjs';
import {workspaceCsrf,workspaceUrl} from '../src/panel-workspace.mjs';

const origin = 'https://panel.example';
const input = {file:'avatar.zip',moduleId:'avatar',theme:'Default',mode:'apply'};
const response = (code,body) => ({
  ok:()=>code>=200&&code<300,status:()=>code,json:async()=>body
});
const boot = csrf=>response(200,{status:'success',csrf});

// Only module transport is mocked. The importer still resolves and reads a file.
function fixture(t,options={}) {
  const imports=fs.mkdtempSync(path.join(os.tmpdir(),'zonely-module-'));
  const filename=path.join(imports,input.file);
  const bytes=options.bytes||fixtureArchive(!!options.legacy);
  fs.writeFileSync(filename,bytes);
  t.after(()=>{fs.unlinkSync(filename);fs.rmdirSync(imports);});
  const calls=[],posts=[];
  let row=options.initial;
  let installed=!!options.installed,metaReads=0,bootCount=0;
  const request={
    async get(url,opts) {
      const u=new URL(url);
      assert.equal(u.origin,origin);
      assert.equal(opts.maxRedirects,0);
      const action=u.searchParams.get('container');
      calls.push(action);
      if(action==='WorkspaceModulesListController'&&options.legacy)return response(404,{});
      if(action==='WorkspaceBootstrapController'){
        bootCount++;
        return options.bootstrap?options.bootstrap():boot('workspace-'+bootCount);
      }
      return response(200,{modules:row?[row]:installed?[{id:'avatar',applied:true}]:[]});
    },
    async post(url,opts) {
      const u=new URL(url);
      calls.push(u.searchParams.get('container'));
      posts.push({url:u,...opts});
      if(options.httpError)return response(options.httpError,{status:'error'});
      if(options.reject)return response(400,{status:'error',message:'Rejected'});
      installed=true;
      if(row&&!options.stale)row={...row,version:'1.1.0',applied:true};
      if(options.partial)return response(200,{status:'success',apply:{status:'partial'}});
      if(options.disconnect)throw Error('Response lost');
      return response(200,{status:'success',apply:{status:'success'}});
    }
  };
  const panel={context:{request},origin:()=>origin,exclusive:f=>f(),
    navigate:async()=>({evaluate:async()=>{metaReads++;return 'legacy-form';}})};
  const catalog=['List','Upload'].map(type=>({
    id:'templates-templatesmodules'+type.toLowerCase()+'controller',
    endpoint:'/legacy?main=Templates&container=TemplatesModules'+type+'Controller'
  }));
  const run=(changes={})=>installModule({config:{imports},panel,catalog},{...input,...changes});
  return {run,calls,posts,bytes,metaReads:()=>metaReads};
}

test('Workspace uses the current session token and reads back the applied module',async t=>{
  const f=fixture(t);
  const result=await f.run();
  assert.deepEqual(f.calls,['WorkspaceModulesListController','TemplatesModulesListController',
    'WorkspaceBootstrapController','WorkspaceModuleUploadController','WorkspaceModulesListController']);
  assert.equal(f.metaReads(),0);
  assert.equal(f.posts.length,1);
  const post=f.posts[0];
  assert.equal(post.url.origin,origin);
  assert.equal(post.url.searchParams.get('main'),'Workspace');
  assert.equal(post.maxRedirects,0);
  assert.equal(post.headers['X-CSRF-Token'],'workspace-1');
  assert.deepEqual(post.multipart,{csrf_token:'workspace-1',theme:'Default',apply:'1',
    module_zip:{name:input.file,mimeType:'application/zip',buffer:f.bytes}});
  assert.equal(result.stage,'installed');
  assert.equal(result.applied,true);
  assert.doesNotMatch(JSON.stringify(result),/workspace-1|legacy-form/);
});

test('A missing, malformed or rejected bootstrap cannot trigger an upload',async t=>{
  for(const bootstrap of [()=>boot(''),()=>boot(null),()=>boot('x\r\ny'),()=>boot('x'.repeat(1001)),
    ()=>response(200,{status:'error',csrf:'unused'}),()=>response(302,{}),()=>response(403,{}),
    ()=>{throw Error('timeout');},()=>({ok:()=>true,json:async()=>{throw Error('html');}})]){
    const f=fixture(t,{bootstrap});
    const result=await f.run();
    assert.equal(result.stage,'workspace_session_unavailable');
    assert.equal(result.submitted,false);
    assert.equal(f.posts.length,0);
    assert.equal(f.metaReads(),0);
  }
});

test('Preview and already installed modules need no token or writes',async t=>{
  const f=fixture(t,{installed:true});
  assert.equal((await f.run({mode:'preview'})).existing,true);
  assert.equal((await f.run()).stage,'already_installed');
  assert.equal(f.posts.length,0);
  assert.ok(!f.calls.includes('WorkspaceBootstrapController'));
});

test('A rejected write is never replayed automatically and the next attempt refreshes CSRF',async t=>{
  const f=fixture(t,{reject:true});
  assert.equal((await f.run()).stage,'upload_rejected');
  assert.equal(f.posts.length,1);
  assert.equal(f.calls.at(-1),'WorkspaceModulesListController');
  await f.run();
  assert.deepEqual(f.posts.map(r=>r.multipart.csrf_token),['workspace-1','workspace-2']);
});

test('Readback resolves a lost response without a second upload',async t=>{
  const f=fixture(t,{disconnect:true});
  assert.equal((await f.run()).stage,'installed');
  assert.equal(f.posts.length,1);
});

test('Legacy panels keep the existing form field and hidden archive',async t=>{
  const f=fixture(t,{legacy:true});
  assert.equal((await f.run()).stage,'installed');
  assert.equal(f.metaReads(),1);
  assert.ok(!f.calls.includes('WorkspaceBootstrapController'));
  assert.deepEqual(f.posts[0].multipart,{'csrf-token':'legacy-form',domain:'panel.example',
    visibility:'hidden',theme:'Default',archive:{name:input.file,mimeType:'application/zip',buffer:f.bytes}});
});

test('Template operations preserve query parameters and reject redirects',async()=>{
  const url=new URL(workspaceUrl(origin,'FileRead',{path:'Default/one page.tpl'}));
  assert.equal(url.searchParams.get('container'),'WorkspaceFileReadController');
  assert.equal(url.searchParams.get('path'),'Default/one page.tpl');
  await assert.rejects(workspaceCsrf({get:async()=>response(302,{status:'success',csrf:'unused'})},origin));
});
const privateRow={id:'avatar',public:false,engine:'modern',ownerDomain:'panel.example',canManage:true,version:'1.0.0',applied:true,theme:'Default'};
async function updateArgs(f) {
  const prev=await f.run({mode:'preview'});
  assert.equal(prev.stage,'preview');
  assert.equal(f.posts.length,0);
  return {mode:'update',expectedVersion:prev.currentVersion,expectedSha256:prev.package.sha256};
}
test('preview binds a single private update to its version and bytes',async t=>{
  const f=fixture(t,{initial:privateRow});
  const changes=await updateArgs(f);
  assert.equal((await f.run()).stage,'version_conflict');
  assert.equal((await f.run({...changes,expectedSha256:'a'.repeat(64)})).stage,'preview_required');
  assert.equal((await f.run({...changes,expectedVersion:'0.9.0'})).stage,'version_conflict');
  assert.equal(f.posts.length,0);
  assert.equal((await f.run(changes)).stage,'updated');
  assert.equal((await f.run(changes)).stage,'version_conflict');
  assert.equal(f.posts.length,1);
});
test('foreign, shared, managed, incompatible and newer modules remain intact',async t=>{
  for(const [diff,stage] of [[{public:true},'not_private_workspace_module'],[{sharedPublic:true},'not_private_workspace_module'],
    [{ownerDomain:'other.example'},'not_private_workspace_module'],[{canManage:false},'not_private_workspace_module'],
    [{catalogRepo:'example'},'not_private_workspace_module'],[{theme:'Another'},'theme_conflict'],[{version:'1.2.0'},'newer_version_required']]){
    const f=fixture(t,{initial:{...privateRow,...diff}});
    assert.equal((await f.run(await updateArgs(f))).stage,stage);
    assert.equal(f.posts.length,0);
  }
});
test('activation does not send another ZIP',async t=>{
  const f=fixture(t,{initial:{...privateRow,version:'1.1.0',applied:false}});
  assert.equal((await f.run()).stage,'activation_required');
  const changes={mode:'activate',expectedVersion:'1.1.0'};
  assert.equal((await f.run(changes)).stage,'activated');
  assert.equal((await f.run(changes)).stage,'already_installed');
  assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].url.searchParams.get('container'),'WorkspaceModuleApplyController');
  assert.deepEqual(f.posts[0].multipart,{module:'avatar',theme:'Default',csrf_token:'workspace-1'});
});
test('unsuccessful and unverified updates are not retried',async t=>{
  for(const [opts,stage] of [[{partial:true},'apply_incomplete'],[{stale:true},'apply_incomplete'],
      [{disconnect:true},'outcome_unknown'],[{httpError:413},'upload_too_large'],[{httpError:415},'upload_admission_rejected'],[{httpError:403},'session_or_permission_required']]){
    const f=fixture(t,{initial:privateRow,...opts});
    const r=await f.run(await updateArgs(f));
    assert.equal(r.stage,stage);
    assert.equal(r.applied,false);
    assert.equal(f.posts.length,1);
  }
});
test('preflight refuses invalid packages without opening a session',async t=>{
  const damaged=fixtureArchive();damaged[damaged.indexOf('Test')]=65;
  for(const bytes of [fixtureArchive(false,{id:'unexpected'}),fixtureArchive(false,{public:true}),
    fixtureArchive(false,{moduleTables:{users:{}}}),fixtureArchive(false,{api:{save:{hostBound:true}}}),
    makeZip([['module.json','{}'],['module.json','{}']]),damaged,Buffer.alloc(55)]){
    const f=fixture(t,{bytes});
    await assert.rejects(()=>f.run({mode:'inspect'}));
    assert.deepEqual(f.calls,[]);
  }
});
