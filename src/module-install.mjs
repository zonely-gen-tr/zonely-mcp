import path from 'node:path';
import {modulePackage} from './module-package.mjs';
import {compareVersions,stableVersion} from './version.mjs';
import {workspaceUrl,workspaceCsrf} from './panel-workspace.mjs';
import {checkModuleAdminRoute,verifyModuleAdminPage} from './module-admin-page.mjs';

function matchesTheme(row,theme) {
  const value=row?.theme||row?.appliedTheme;
  return !value||value===theme;
}

export async function installModule(service,input){
  const {moduleId,theme,mode='preview',adminPage,expectedVersion,expectedSha256}=input;
  if(!['inspect','preview','apply','update','activate'].includes(mode))throw Error('Choose a supported module operation.');
  const {filename,archive,summary}=await modulePackage(service,input);
  const result={moduleId,theme,package:summary,submitted:false};
  if(mode==='inspect')return {...result,stage:'inspected'};
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(theme||''))throw Error('Choose an installed theme.');
  if((expectedSha256&&expectedSha256!==summary.sha256)||
    (mode==='update'&&expectedSha256!==summary.sha256))return {...result,stage:'preview_required'};
  const {panel}=service;
  return panel.exclusive(async()=>{
    const adminRoute=adminPage ? await checkModuleAdminRoute(panel,moduleId) : null;
    if(adminRoute?.stage==='admin_route_missing')
      return {stage:adminRoute.stage,moduleId,theme,submitted:false,admin:adminRoute};
    const page=await panel.navigate('panel:site:page:main.templates');
    const origin=panel.origin();
    const endpoint=id=>{
      const operation=service.catalog.find(item=>item.id===id);
      const url=new URL(operation?.endpoint??'',origin);
      if(!operation||url.origin!==origin)throw Error('The registered module endpoint is unavailable');
      return url.href;
    };
    const workspaceList=workspaceUrl(origin,'ModulesList');
    const legacyList=service.catalog?.some(o=>o.id==='templates-templatesmoduleslistcontroller')?endpoint('templates-templatesmoduleslistcontroller'):null;
    const readList=async url=>{
      const response=await panel.context.request.get(url,{maxRedirects:0,timeout:10000});
      const data=await response.json().catch(()=>null);
      return {httpStatus:response.status(),modules:response.ok()&&(!data?.status||data.status==='success')&&(!data?.domain||data.domain===new URL(origin).hostname)&&Array.isArray(data?.modules)?data.modules:null};
    };
    const workspace=await readList(workspaceList);
    const useWorkspace=Array.isArray(workspace.modules);
    if(!useWorkspace&&![404,405].includes(workspace.httpStatus))
      return {stage:'workspace_unavailable',moduleId,theme,httpStatus:workspace.httpStatus,installed:null};
    const engine=useWorkspace?'workspace':'templates';
    const listUrl=useWorkspace?workspaceList:legacyList;
    if(!listUrl||(!useWorkspace&&(summary.format==='modern'||summary.tables.length||mode==='update'||mode==='activate')))
      return {...result,stage:'workspace_required'};
    const initial=useWorkspace?workspace:await readList(legacyList);
    if(!initial.modules)throw Error('The site did not return its installed module list');
    const find=modules=>{
      const rows=modules.filter(item=>item.id===moduleId||item.localId===moduleId||item.module_id===moduleId);
      if(rows.length>1)throw Error('More than one installed module has this ID.');
      return rows[0];
    };
    const before=find(initial.modules);
    const adminResult=async()=>adminRoute ? {
      admin:await verifyModuleAdminPage(panel,adminRoute,adminPage).catch(()=>({
        ...adminRoute,stage:'admin_verification_unavailable',verified:false}))
    } : {};
    const currentVersion=before?.version==null?null:String(before.version);
    const info={...result,engine,currentVersion,existing:!!before};
    const active=before?.applied===true&&matchesTheme(before,theme);
    if(mode==='preview')return {...info,stage:'preview',bytes:archive.length,serverValidation:'pending',
      applied:active,currentTheme:before?.theme||before?.appliedTheme||null,...(adminRoute?{admin:adminRoute}:{})};
    if(mode==='apply'&&before){
      const mismatch=currentVersion!==null&&currentVersion!==summary.version;
      return {...info,stage:mismatch?'version_conflict':!matchesTheme(before,theme)?'theme_conflict':
        active?'already_installed':'activation_required',installed:true,applied:!mismatch&&active,
        ...(active&&!mismatch?await adminResult():{})};
    }
    if(mode==='update'||mode==='activate'){
      if(!before||!currentVersion||expectedVersion!==currentVersion)return {...info,stage:'version_conflict'};
      if(!matchesTheme(before,theme))return {...info,stage:'theme_conflict'};
      if(before.engine!=='modern'||summary.format!=='modern'||before.public!==false||before.sharedPublic||
        before.protected||before.canManage!==true||before.catalogRepo||before.ownerDomain!==new URL(origin).hostname)
        return {...info,stage:'not_private_workspace_module'};
      if(mode==='update'){
        if(!stableVersion.test(summary.version)||!stableVersion.test(currentVersion)||compareVersions(summary.version,currentVersion)<=0)
          return {...info,stage:'newer_version_required'};
      }else{
        if(currentVersion!==summary.version)return {...info,stage:'version_conflict'};
        if(active)return {...info,stage:'already_installed',installed:true,applied:true,...await adminResult()};
      }
    }
    if(!before&&useWorkspace&&legacyList){
      const catalog=await readList(legacyList);
      if(catalog.modules&&find(catalog.modules))return {...info,stage:'module_id_conflict',installed:false};
      if(!catalog.modules&&![404,405].includes(catalog.httpStatus))
        return {...info,stage:'catalog_unavailable'};
    }

    const request=panel.context.request;
    const token=useWorkspace
      ? await workspaceCsrf(request,origin).catch(()=>null)
      : await page.evaluate(()=>document.querySelector('meta[name="csrf-token"]')?.content||
        document.querySelector('input[name="csrf-token"]')?.value||'');
    if(useWorkspace&&!token)
      return {stage:'workspace_session_unavailable',engine,moduleId,theme,installed:false,submitted:false};
    if(!token)return {...info,stage:'session_unavailable'};
    const zip={name:path.basename(filename),mimeType:'application/zip',buffer:archive};
    const response=await request.post(useWorkspace?workspaceUrl(origin,mode==='activate'?'ModuleApply':'ModuleUpload'):endpoint('templates-templatesmodulesuploadcontroller'),{
      maxRedirects:0,timeout:35000,
      headers:{'X-Requested-With':'XMLHttpRequest',...(token?{'X-CSRF-Token':token}:{})},
      multipart:mode==='activate'?{module:moduleId,theme,csrf_token:token}:useWorkspace
        ? {module_zip:zip,apply:'1',theme,csrf_token:token}
        : {archive:zip,domain:new URL(origin).hostname,visibility:'hidden',theme,...(token?{'csrf-token':token}:{})}
    }).catch(()=>null);
    const outcome=await response?.json().catch(()=>null);
    let installed;
    try{const result=await readList(listUrl);if(!result.modules)throw Error('Module readback unavailable');installed=find(result.modules);}
    catch{return {stage:'readback_unavailable',engine,moduleId,theme,installed:null,applied:null,
      ...(response?{httpStatus:response.status()}:{}),message:'Check installed modules before retrying the upload'};}
    const status=response?.status();
    const reported=mode==='activate'?outcome:outcome?.apply;
    const confirmed=!!installed&&installed.applied===true&&matchesTheme(installed,theme)
      && (installed.version==null ? mode==='apply' : String(installed.version)===summary.version)
      && (!installed.appliedVersion||String(installed.appliedVersion)===summary.version)
      && (!installed.engine||installed.engine===summary.format);
    let stage;
    if(status===413)stage='upload_too_large';
    else if(status===415)stage='upload_admission_rejected';
    else if(status===401||status===403)stage='session_or_permission_required';
    else if(reported?.status==='partial'||reported?.status==='error')stage='apply_incomplete';
    else if(response&&(!response.ok()||outcome?.status==='error'||outcome?.status==='partial'))stage='upload_rejected';
    else if(!installed)stage=!response?'outcome_unknown':'readback_missing';
    else if(!confirmed)stage='apply_incomplete';
    else if(mode!=='apply'&&reported?.status!=='success')stage='outcome_unknown';
    else if(reported?.theme&&reported.theme!==theme)stage='theme_conflict';
    else stage=mode==='activate'?'activated':mode==='update'?'updated':'installed';
    const applied=['installed','activated','updated'].includes(stage);
    const hints={upload_too_large:'Check the PHP and web server upload limits.',
      upload_admission_rejected:'The site rejected the ZIP format. Check the Workspace upload support.',
      apply_incomplete:'Check the installed version, target theme and application result before retrying.',
      outcome_unknown:'Review the current state before any new write.'};
    return {stage,engine,moduleId,theme,submitted:true,installed:!!installed,applied,
      version:installed?.version??null,previousVersion:currentVersion,
      ...(status?{httpStatus:status}:{}),...(hints[stage]?{message:hints[stage]}:{}),
      ...(applied?await adminResult():{})};
  });
}
