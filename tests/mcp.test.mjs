import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createServer} from '../src/server.mjs';
import {fixtureArchive} from './zip-fixture.mjs';
import {onboardingPlan,onboardingPlans} from '../src/onboarding.mjs';
const data=name=>JSON.parse(fs.readFileSync(new URL('../data/'+name+'.json',import.meta.url),'utf8'));
const panel={documentWorkflows:data('document-workflows'),recipes:{},documentationLanguage:'tr'};
test('all localized installation guides resolve',()=>{
  const docs=data('onboarding-documents');
  assert.equal(Object.keys(docs).length,8);
  for(const guidePath of Object.keys(onboardingPlans)){
    assert.equal(Object.keys(docs[guidePath]).length,19);
    for(const language of Object.keys(docs[guidePath])){
      const plan=onboardingPlan(panel,{language,guidePath});
      assert.equal(plan.language,language);
      assert.ok(plan.document.text);
      if(['/index','/getting-started/installation','/getting-started/licenses'].includes(guidePath)){
        assert.equal(plan.siteLicense.canIssue,false);
        assert.equal(plan.siteLicense.location,'site-installer');
        assert.equal(plan.mode,'read-only-plan');
        assert.equal(plan.steps.some(step=>/trial|account_sign_in/.test(step.tool??'')),false);
      }
      assert.equal(plan.document.sha256,docs[guidePath][language].sha256);
    }
  }
});
test('MCP client lists and inspects a private package with no panel connection',async t=>{
  process.env.ZONELY_AUTO_UPDATE='0';
  const imports=fs.mkdtempSync(path.join(os.tmpdir(),'zonely-mcp-'));
  const file='avatar.zip';
  fs.writeFileSync(path.join(imports,file),fixtureArchive());
  const server=createServer({panel,config:{imports},admin:{},status:()=>({})});
  const client=new Client({name:'test',version:'1.0.0'});
  t.after(async()=>{await client.close();await server.close();fs.unlinkSync(path.join(imports,file));fs.rmdirSync(imports);});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const {tools}=await client.listTools();
  assert.equal(tools.some(t=>t.name.startsWith('zonely_trial_') || t.name==='zonely_account_sign_in'),false);
  for(const name of ['zonely_panel_open','zonely_theme_capture_previews','zonely_onboarding','zonely_connection_check']){
    assert.ok(tools.some(t=>t.name===name),name);
  }
  for(const name of ['zonely_trial_preview','zonely_trial_apply','zonely_trial_status','zonely_account_sign_in']){
    const result=await client.callTool({name,arguments:{}}).catch(error=>({isError:true,reason:error.message}));
    assert.ok(result.isError && /not found|unknown tool/i.test(result.reason??result.content[0].text),name);
  }
  const tool=tools.find(t=>t.name==='zonely_module_install');
  assert.ok(tool.inputSchema.properties.mode.enum.includes('update'));
  const call=async(name,args={})=>{
    const result=await client.callTool({name,arguments:args});
    assert.ok(!result.isError,result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await call('zonely_status')).packageVersion,JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version);
  assert.equal((await call('zonely_module_install',{file,mode:'inspect',moduleId:'avatar'})).stage,'inspected');
  assert.equal((await call('zonely_onboarding',{guidePath:'/getting-started/installation',language:'tr'})).language,'tr');
});
