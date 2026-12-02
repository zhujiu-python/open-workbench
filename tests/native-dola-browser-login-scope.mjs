// Isolate defaultSession rejection from account CookieStore initialization.
// No Cookie API is called on defaultSession, and no browser/page is opened.
import {app,session} from 'electron';
import assert from 'node:assert/strict';
import {writeFile, mkdir} from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createDolaBrowserLogin} from '../electron/dola-browser-login.mjs';
const directory=path.resolve(process.env.OWB_DOLA_LOGIN_DIR??'');if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-dola-login-native-'))throw Error('Launcher-owned TEMP required.');const dataDir=path.join(directory,'scope-profile');app.setPath('userData',dataDir);app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{let runtime;try{await mkdir(dataDir,{recursive:true});runtime=await createDolaBrowserLogin({dataDir,sessionForAccount:()=>session.defaultSession,verifyRestoredSession:async()=>assert.fail('must not verify'),withAccountGuard:async(_account,fn)=>fn(),prepareAccountNetwork:async()=>assert.fail('must reject scope first')});await assert.rejects(runtime.start({id:'default_rejected',platform:'dola'},{attemptId:'scope-only'}),error=>error.code==='DOLA_LOGIN_ACCOUNT_SCOPE');await runtime.close();await writeFile(path.join(directory,'result.json'),JSON.stringify({ok:true,checks:['real Electron defaultSession is rejected before browser discovery, network preparation or cookie access; its CookieStore is never inspected or flushed']},null,2));}catch(error){await writeFile(path.join(directory,'result.json'),JSON.stringify({ok:false,error:error.stack},null,2));}finally{await runtime?.close().catch(()=>{});writeFileSync(path.join(directory,'cleanup-stage.txt'),'scope-app-quit');app.quit();}});
