import test from 'node:test';import assert from 'node:assert/strict';import{decodeVideoMainUrl}from'../electron/video-url-codec.mjs';
// Offline vectors produced with .NET Aes.Create/CBC/PKCS7, not this decoder.
// The seed is bytes 0..31 and all URLs are inert reserved test domains.
const seed='AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',url='https://media.example.test/video.mp4?quality=1080p';
const vectors=[
 ['four-byte header','qAABAATLkVO0juTi0MD2LGOcCuqqhwkWXHJnnZpcb3yonPKh0wmZyoC1Z0H7vB78cgLtQejSF7/CKSZZB679h7ukTr0='],
 ['swapped key/IV','qAABAJdqtb5moAjnIYWn+fQWPsnMflR6+BbCjIzVSH/Ly2zR/x6//xxa9GLnjH1br9ETrhNHsliG4zkx/Pdkd3auXDA='],
 ['36-byte packet with its IV','qAABAAAAAAAAAAAAAAAAAAAAAADw8fLz9PX29/j5+vv8/f7/r1vGhWIRJk432Zw0E2Ag7exNLB0HZgcydsUTJ8TeMwOw4XIyvrzI8jA7OZZc7FBpnaFmASmc0x8t1VfHKDAXxg=='],
 ['36-byte packet with default IV','qAABAAAAAAAAAAAAAAAAAAAAAADw8fLz9PX29/j5+vv8/f7/BMuRU7SO5OLQwPYsY5wK6qqHCRZccmedmlxvfKic8qHTCZnKgLVnQfu8HvxyAu1B6NIXv8IpJlkHrv2Hu6ROvQ=='],
];
test('plain and base64 video links preserve URL semantics without a seed',()=>{assert.equal(decodeVideoMainUrl(url),url);assert.equal(decodeVideoMainUrl(' '+url+' '),url);for(const encoding of ['base64','base64url']){const token=Buffer.from(url).toString(encoding);assert.equal(decodeVideoMainUrl(token),url);assert.equal(decodeVideoMainUrl(token.replace(/=+$/,'')),url);assert.equal(decodeVideoMainUrl(token.slice(0,8)+'\n'+token.slice(8)),url);}});
for(const[name,token]of vectors)test('public URL envelope: '+name,()=>{assert.equal(decodeVideoMainUrl(token,seed),url);assert.equal(decodeVideoMainUrl(' '+token+' ',seed),url);});
test('missing, malformed or wrong seeds cannot turn encrypted tokens into URLs',()=>{for(const[,token]of vectors)for(const invalid of ['',undefined,'!notbase64','AAAA'])assert.equal(decodeVideoMainUrl(token,invalid),'');});
test('unsupported schemes, userinfo, controls and non-ASCII decoded payloads are rejected',()=>{for(const input of ['file:///C:/sensitive','javascript:alert(1)','https://user:pass@example.test/video.mp4','https://example.test/\nvideo.mp4','https://example.test\\@other.test/video.mp4','https:///example.test/video.mp4']){assert.equal(decodeVideoMainUrl(input),'');assert.equal(decodeVideoMainUrl(Buffer.from(input).toString('base64')),'');}assert.equal(decodeVideoMainUrl(Buffer.from('https://example.test/视频.mp4').toString('base64')),'');});
test('oversize and corrupt envelopes return no partial or embedded URL',()=>{for(const value of [null,{},'x'.repeat(32769),'a',Buffer.from('prefix '+url).toString('base64'),'qAABAAAA','qAAB'+'a'.repeat(201)])assert.equal(decodeVideoMainUrl(value,seed),'');const bytes=Buffer.from(vectors[0][1],'base64');bytes[bytes.length-1]^=0x80;assert.equal(decodeVideoMainUrl(bytes.toString('base64'),seed),'');});
