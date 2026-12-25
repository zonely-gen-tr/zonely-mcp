import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import yauzl from 'yauzl';
import {transferFile} from './connection.mjs';

export const packageLimits = {
  archiveBytes:30*1024*1024, entries:1500, expandedBytes:30*1024*1024,
  fileBytes:4*1024*1024, apiFileBytes:256*1024, manifestBytes:128*1024
};
export const tableTypes = ['key64','bigint','counter','flag_on','text','text?','month?','mediumtext?'];
const object = x => !!x && typeof x==='object' && !Array.isArray(x);
const validName = x => typeof x==='string' && /^[a-z][a-z0-9_]{0,30}$/.test(x);
const reject = reason => {throw new Error(reason)};
const manifestNames = ['module.json','config.json','manifest.json','manifest/config.json'];

function tablesFor(config) {
  if (!Object.hasOwn(config,'moduleTables')) return [];
  const tables=config.moduleTables;
  if (config.public!==false || !object(tables) || !Object.keys(tables).length || Object.keys(tables).length>12)
    reject('Use public=false and 1–12 named module tables.');
  for (const [name,table] of Object.entries(tables)) {
    if (!validName(name) || !object(table) || Object.keys(table).length!==2 || !validName(table.key)
      || !object(table.columns) || Object.keys(table.columns).length>32 || table.columns[table.key]!=='key64')
      reject('Each module table needs a key64 primary key and at most 32 columns.');
    for (const [column,type] of Object.entries(table.columns)) {
      if (!validName(column) || !tableTypes.includes(type)) reject('Unsupported module table column or type.');
    }
  }
  return Object.keys(tables);
}

async function readPackage(archive) {
  const zip=await new Promise((ok,fail)=>yauzl.fromBuffer(archive,{
    lazyEntries:true,strictFileNames:true,validateEntrySizes:true
  },(err,handle)=>err?fail(err):ok(handle)));
  const seen=new Set(),files=[];
  let size=0;
  try {
    if (zip.entryCount>packageLimits.entries) reject('Too many entries in module ZIP.');
    await new Promise((resolve,fail)=>{
      zip.on('error',fail);
      zip.once('end',resolve);
      zip.on('entry',entry=>{
        (async()=>{
          const name=entry.fileName;
          if (/[:\\\x00-\x1f]/.test(name) || name.replace(/\/$/,'').split('/').some(x=>!x||x==='.'||x==='..')
            || ((entry.externalFileAttributes>>>16)&0o170000)===0o120000 || entry.isEncrypted())
            reject('Invalid module ZIP path or entry type.');
          if (seen.has(name.toLowerCase())) reject('Duplicate ZIP entry.');
          seen.add(name.toLowerCase());
          if (name.endsWith('/')) return;
          size+=entry.uncompressedSize;
          if (size>packageLimits.expandedBytes || entry.uncompressedSize>packageLimits.fileBytes
            || (entry.uncompressedSize>1048576 && entry.uncompressedSize>250*entry.compressedSize))
            reject('Module ZIP exceeds the extraction limits.');
          const stream=await new Promise((ok,no)=>zip.openReadStream(entry,(e,s)=>e?no(e):ok(s)));
          const chunks=[];
          let length=0;
          for await (const chunk of stream) {
            length+=chunk.length;
            if(length>entry.uncompressedSize) reject('Invalid module entry length.');
            chunks.push(chunk);
          }
          const content=Buffer.concat(chunks);
          if(length!==entry.uncompressedSize || crc32(content)!==entry.crc32) reject('Damaged module ZIP entry.');
          files.push({name,content});
        })().then(()=>zip.readEntry(),fail);
      });
      zip.readEntry();
    });
  } finally {zip.close()}
  return files;
}

export async function modulePackage(service,{file,moduleId}) {
  const filename=transferFile(service.config,service.store,{file});
  if (path.extname(filename).toLowerCase()!=='.zip') reject('Select a module ZIP.');
  const stat=fs.statSync(filename);
  if(!stat.isFile()||stat.size>packageLimits.archiveBytes)reject('Select a module ZIP up to 30 MiB.');
  const archive=fs.readFileSync(filename);
  if (archive.length>packageLimits.archiveBytes || archive.length<22 || archive.readUInt32LE(0)!==0x04034b50)
    reject('Select a valid module ZIP of up to 30 MiB.');
  let files;
  try {files=await readPackage(archive)} catch {reject('Invalid, damaged or unsafe module ZIP. Check filenames, integrity and size limits.')}
  const prefix=files[0]?.name.split('/')[0]+'/';
  if(files.every(f=>f.name.startsWith(prefix)))for(const f of files)f.name=f.name.slice(prefix.length);
  const manifests=files.filter(f=>manifestNames.includes(f.name.toLowerCase()));
  if(manifests.length!==1 || manifests[0].content.length>packageLimits.manifestBytes)
    reject('Provide exactly one module manifest up to 128 KiB.');
  const manifest=manifests[0];
  let cfg;
  try {cfg=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifest.content))}
  catch {reject('The module manifest must be UTF-8 JSON.')}
  if(!object(cfg)||cfg.id!==moduleId||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(moduleId))
    reject('The module ID must match the manifest id.');
  const modern=manifest.name.toLowerCase()==='module.json'||files.some(f=>/^(site|admin|drawers|api)\//i.test(f.name));
  if(modern&&!['module.json','config.json'].includes(manifest.name.toLowerCase()))reject('Use module.json for a Workspace module.');
  if((modern && cfg.public!==false) || (cfg.public!==undefined&&cfg.public!==false)
    || !['hidden','private'].includes(cfg.visibility??'hidden'))
    reject('Only private modules are accepted. Set public=false and visibility=hidden in the manifest.');
  const version=cfg.version??'1.0.0';
  if (typeof version!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(version)) reject('Invalid module version.');
  const tables=tablesFor(cfg);
  const apiFiles=[],hostActions=[];
  for(const f of files) {
    if(f===manifest)continue;
    const ext=path.extname(f.name).toLowerCase();
    const api=/^(api|module_api|apis)\//.test(f.name);
    if(modern && (!/^(site|admin|drawers|api)\//.test(f.name) || !/^\.(php|json|txt|md|svg|png|jpe?g|webp|gif|po|pot)$/.test(ext)))
      reject('Check the Workspace directories and file types. Legacy templates use config.json and templates/.');
    if(api) {
      if(!/^(api|module_api|apis)\/[a-zA-Z0-9_/-]+\.php$/.test(f.name)||f.content.length>packageLimits.apiFileBytes)
        reject('Use a PHP file of up to 256 KiB for each API action.');
      apiFiles.push(f.name);
    } else if ((ext==='.php'&&!/^(site|admin|drawers)\//.test(f.name)) || /<\?(?:php\b|=)/i.test(f.content.toString('latin1')))
      reject('Executable PHP is restricted to validated module API files.');
  }
  for(const [key,rule] of Object.entries(cfg.api??{})){
    if(rule?.hostBound!==true)continue;
    if(!modern || !/^[a-z][a-z0-9_-]{0,62}$/.test(key) || rule.file!=='api/'+key+'.php' ||
      !apiFiles.includes(rule.file) || rule.public!==false || rule.csrf!==true ||
      !Array.isArray(rule.methods) || rule.methods.length!==1 || rule.methods[0]!=='POST')
      reject('A host-bound API needs a matching private POST file and csrf=true.');
    hostActions.push(key);
  }
  if(files.length<2)reject('Empty module package.');
  const summary={moduleId,version,format:modern?'modern':'legacy',manifest:manifest.name,
    files:files.length,apiFiles:apiFiles.length,hostActions,tables,bytes:archive.length,
    sha256:createHash('sha256').update(archive).digest('hex'),serverValidation:'pending'};
  return {filename,archive,summary};
}
