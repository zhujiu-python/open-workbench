export const DOLA_AUTH_INTENT_CHANNEL='owb:dola-auth-intent';
function web(value){try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url:null;}catch{return null;}}
const dola=url=>Boolean(url&&(url.hostname==='dola.com'||url.hostname.endsWith('.dola.com')));
export function shouldOpenDolaBrowserLogin(from,to){
 const source=web(from),target=web(to);if(!dola(source)||!target||dola(target))return false;
 const host=target.hostname,provider=['accounts.google.com','login.microsoftonline.com','appleid.apple.com'].some(value=>host===value||host.endsWith('.'+value))||['open.weixin.qq.com','graph.qq.com'].includes(host);
 return provider||/(?:^|[./_-])(?:oauth|authorize|signin|login)(?:[./?_-]|$)/i.test(host+target.pathname);
}
