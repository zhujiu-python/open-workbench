import test from 'node:test';
import assert from 'node:assert/strict';
import {DOLA_AUTH_INTENT_CHANNEL,shouldOpenDolaBrowserLogin} from '../electron/dola-auth-popup.mjs';

// These are candidate policy contracts. The popup-to-external-login binding is
// inferred from source predicates, not an observed original application route.
test('Dola popup policy: supported provider destinations and generic web OAuth routes',()=>{
 const source='https://www.dola.com/chat/';
 for(const target of ['https://accounts.google.com/o/oauth2/auth','https://login.microsoftonline.com/common/oauth2/v2.0/authorize','https://appleid.apple.com/auth/authorize','https://open.weixin.qq.com/connect/qrconnect','https://graph.qq.com/oauth2.0/authorize','https://login.live.com/oauth20_authorize.srf','https://www.facebook.com/login/','https://synthetic.invalid/auth/authorize'])assert.equal(shouldOpenDolaBrowserLogin(source,target),true,target);
 assert.equal(DOLA_AUTH_INTENT_CHANNEL,'owb:dola-auth-intent');
});

test('Dola popup policy: source ownership, intra-Dola and ordinary links do not select external login',()=>{
 for(const source of ['https://www.example.invalid/chat','https://dola.com.evil.invalid','https://accounts.google.com/','not a URL'])assert.equal(shouldOpenDolaBrowserLogin(source,'https://accounts.google.com/o/oauth2/auth'),false,source);
 for(const target of ['https://www.dola.com/chat/','https://login.dola.com/oauth/authorize','https://dola.com/','https://example.invalid/help','https://accounts.google.com.evil.invalid/help'])assert.equal(shouldOpenDolaBrowserLogin('https://www.dola.com/chat/',target),false,target);
 assert.equal(shouldOpenDolaBrowserLogin('https://accounts.google.com/','https://www.dola.com/chat/'),false);
});

test('Dola popup policy: non-web protocols and URL credentials are refused',()=>{
 for(const target of ['javascript:alert(1)','data:text/html,synthetic','file:///C:/synthetic','mailto:synthetic@example.invalid','https://user:secret@accounts.google.com/auth/authorize','not a URL'])assert.equal(shouldOpenDolaBrowserLogin('https://www.dola.com/chat/',target),false,target);
 for(const source of ['file:///C:/dola.com','javascript:synthetic','https://user:secret@www.dola.com/chat/'])assert.equal(shouldOpenDolaBrowserLogin(source,'https://accounts.google.com/auth'),false,source);
});

test('Dola popup policy: HTTP is a web predicate input, but cannot substitute the runtime HTTPS intent gate',()=>{
 // This primitive classifies links; runtime separately requires an owned Dola
 // main frame and HTTPS isDolaPage origin before accepting its 5-second intent.
 assert.equal(shouldOpenDolaBrowserLogin('http://www.dola.com/chat/','https://accounts.google.com/auth'),true);
 assert.equal(shouldOpenDolaBrowserLogin('https://www.dola.com/chat/','http://accounts.google.com/auth'),true);
});
