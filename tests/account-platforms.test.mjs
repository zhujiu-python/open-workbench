import test from 'node:test';
import assert from 'node:assert/strict';
import {account} from '../server/domain.mjs';

test('Account metadata supports eight observed platforms and legacy ChatGPT without guessed service URLs',()=>{
  const known={doubao:'https://www.doubao.com/chat/',jimeng:'https://jimeng.jianying.com/ai-tool/home',qianwen:'https://www.qianwen.com/',kimi:'https://www.kimi.com/',dola:'https://www.dola.com/chat/',lovart:'https://www.lovart.ai/zh/home',oiioii:'https://www.oiioii.ai/home',chatgpt:'https://chatgpt.com/'};
  for(const [platform,url] of Object.entries(known)){const created=account({platform,name:''});assert.equal(created.platform,platform);assert.equal(created.url,url);assert.equal(created.name,'');assert.equal(created.automationEnabled,true);}
  assert.throws(()=>account({platform:'custom',name:'合成账号'}),/网址/);assert.equal(account({platform:'custom',url:'https://example.test/explicit-fixture',name:'合成账号'}).url,'https://example.test/explicit-fixture');
  assert.throws(()=>account({platform:'invented-platform',url:'https://example.test/'}),/选项/);
});

test('Account automation flag is a strict boolean defaulting to true',()=>{
  assert.equal(account({name:'test'}).automationEnabled,true);assert.equal(account({name:'test',automationEnabled:false}).automationEnabled,false);
  for(const automationEnabled of ['false',0,1,null,{},[]])assert.throws(()=>account({name:'test',automationEnabled}),/布尔/);
});
