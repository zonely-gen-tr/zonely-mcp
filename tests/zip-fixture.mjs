import {crc32} from 'node:zlib';
export function makeZip(entries){
 const parts=[],directory=[];
 let offset=0;
 for(const [path,data] of entries){
   const b=Buffer.from(data),name=Buffer.from(path);
   const local=Buffer.alloc(30),central=Buffer.alloc(46);
   local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);
   local.writeUInt32LE(crc32(b),14);
   local.writeUInt32LE(b.length,18);local.writeUInt32LE(b.length,22);local.writeUInt16LE(name.length,26);
   central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);local.copy(central,6,4,30);
   central.writeUInt32LE(offset,42);
   parts.push(local,name,b);directory.push(central,name);
   offset+=local.length+name.length+b.length;
 }
 const cd=Buffer.concat(directory),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...parts,cd,end]);
}
export function fixtureArchive(legacy=false,override={}) {
 const cfg={id:'avatar',version:'1.1.0',public:false,visibility:'hidden',...override};
 return makeZip([[legacy?'config.json':'module.json',JSON.stringify(cfg)],
   [legacy?'templates/avatar.tpl':'site/Pages/avatar.php','<div>Test</div>']]);
}
