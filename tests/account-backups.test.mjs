import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createAccountBackups} from '../electron/account-backups.mjs';
import {parseAccountFile} from '../server/account-formats.mjs';

const account={id:'synthetic-native-backup',platform:'custom',name:'合成账号',url:'http://localhost:4318/',group:'合成',notes:'不含真实账号',createdAt:'2026-01-01T00:00:00.000Z'};
const snapshot={cookies:[{name:'fixture',value:'synthetic-native-cookie',domain:'localhost',path:'/',hostOnly:true,session:true,secure:false,httpOnly:false,sameSite:'lax'}],localStorage:[{origin:'http://localhost:4318',items:[{key:'fixture-draft',value:'synthetic-storage'}]}]};
async function setup(t,{response=1,canceled=false}={}){
  const directory=await mkdtemp(path.join(os.tmpdir(),'owb-account-backup-')),file=path.join(directory,'synthetic-backup.json');
  t.after(()=>rm(directory,{recursive:true,force:true}));const calls=[];
  const dialog={showMessageBox:async()=>{calls.push('warning');return{response};},showSaveDialog:async()=>{calls.push('save');return{canceled,filePath:file};},showOpenDialog:async()=>({canceled:true})};
  const service=await createAccountBackups({dataDir:directory,dialog,getWindow:()=>null,exportSession:async a=>{assert.equal(a.id,account.id);calls.push('snapshot');return structuredClone(snapshot);},now:()=> '2026-12-02T00:00:00.000Z'});
  return{directory,file,calls,service};
}

test('native account backup: original v3 fields, object storage and retained seed roundtrip without HTTP secrets',async t=>{
  const {service,file,calls}=await setup(t);const identity={version:1,seed:'0'.repeat(64),createdAt:account.createdAt};
  await service.importIdentities({[account.id]:identity});const result=await service.exportBackup([account]);
  assert.deepEqual(calls,['warning','save','snapshot']);assert.deepEqual(Object.keys(result).sort(),['exported','filePath','ok']);
  const output=JSON.parse(await readFile(file,'utf8'));assert.equal(output.format,'doubao-manager-backup');assert.equal(output.version,3);assert.equal(output.exportedAt,'2026-12-02T00:00:00.000Z');
  assert.equal(output.accounts[0].remark,account.notes);assert.equal(Object.hasOwn(output.accounts[0],'notes'),false);
  assert.deepEqual(output.sessions[account.id].localStorage,[{origin:'http://localhost:4318',items:{'fixture-draft':'synthetic-storage'}}]);
  assert.deepEqual(output.fingerprints[account.id],identity);assert.match(output.warning,/authentication cookies/);
  const imported=parseAccountFile(output);assert.equal(imported.accounts[0].notes,account.notes);assert.deepEqual(imported.fingerprints[account.id],identity);assert.equal(imported.sessions[account.id].cookies[0].value,snapshot.cookies[0].value);
  await service.close();
});

test('native account backup: both cancellations avoid snapshotting and writing',async t=>{
  const warning=await setup(t,{response:0});assert.deepEqual(await warning.service.exportBackup([account]),{canceled:true});assert.deepEqual(warning.calls,['warning']);await assert.rejects(readFile(warning.file),{code:'ENOENT'});
  const chooser=await setup(t,{canceled:true});assert.deepEqual(await chooser.service.exportBackup([account]),{canceled:true});assert.deepEqual(chooser.calls,['warning','save']);await assert.rejects(readFile(chooser.file),{code:'ENOENT'});
});

test('native account backup: malformed fingerprint file is preserved; removal only changes selected imported identities',async t=>{
  const {service,directory}=await setup(t);await service.importIdentities({[account.id]:{version:1,seed:'a'.repeat(64),createdAt:account.createdAt},second:{version:1,seed:'b'.repeat(64),createdAt:account.createdAt}});
  await assert.rejects(service.importIdentities({bad:{version:1,seed:'short',createdAt:account.createdAt}}),/格式/);
  await service.removeIdentities([account.id]);assert.equal(service.identity(account.id),null);assert.equal(service.identity('second').seed,'b'.repeat(64));
  await service.close();const filename=path.join(directory,'account-identities.json');await writeFile(filename,'{broken');
  await assert.rejects(createAccountBackups({dataDir:directory}),/原文件已保留/);assert.equal(await readFile(filename,'utf8'),'{broken');
});
