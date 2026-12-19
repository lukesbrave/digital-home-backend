import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkForUpdate,fetchLatestTag,parseVersion,tagFromLocation,updateCheckEnabled,updateStatus,RELEASES_URL} from './update.ts';
import {scopedRouteAllowed} from '../api/scoped-routes.ts';
import {HOME_GUIDE} from './contract.ts';

const redirect=(location:string|null,status=302)=>(async()=>new Response(null,{status,headers:location?{location}:{}})) as unknown as typeof fetch;

test('only plain published version numbers count',()=>{
 assert.deepEqual(parseVersion('v3.0.2'),[3,0,2]);assert.deepEqual(parseVersion(' 3.10.0\n'),[3,10,0]);
 for(const bad of ['3.1','v3.1.0-rc1','latest','',null,undefined,'3.1.0.4'])assert.equal(parseVersion(bad),null);
});
test('the tag is read only from this repository’s release pages',()=>{
 assert.equal(tagFromLocation(`${RELEASES_URL}/tag/v3.1.0`),'v3.1.0');
 assert.equal(tagFromLocation('/lukesbrave/digital-home-backend/releases/tag/v3.1.0'),'v3.1.0');
 for(const bad of [null,'','https://example.invalid/lukesbrave/digital-home-backend/releases/tag/v9.0.0',
  'https://github.com/someone/else/releases/tag/v9.0.0',`${RELEASES_URL}/tag/v9.0.0/../../x`,`${RELEASES_URL}/tag/nightly`,`${RELEASES_URL}`])
  assert.equal(tagFromLocation(bad),null,String(bad));
});
test('a newer release is announced with its kind, notes link and a request for the agent',()=>{
 const fix=updateStatus('3.0.2','v3.0.3');assert.equal(fix.update_available,true);assert.equal(fix.kind,'fix');
 assert.equal(fix.notes_url,`${RELEASES_URL}/tag/v3.0.3`);assert.match(fix.agent_request!,/3\.0\.3[^]*3\.0\.2[^]*separate branch/);
 assert.equal(updateStatus('3.0.2','v3.1.0').kind,'feature');assert.equal(updateStatus('3.9.9','v4.0.0').kind,'major');
 assert.equal(updateStatus('3.9.0','v3.10.0').update_available,true);
});
test('the same or an older release, or an unknown version, shows nothing',()=>{
 for(const [current,latest] of [['3.0.2','v3.0.2'],['3.1.0','v3.0.9'],['4.0.0','v3.9.9']] as const){
  const s=updateStatus(current,latest);assert.equal(s.checked,true);assert.equal(s.update_available,false);assert.equal(s.agent_request,null);
 }
 for(const [current,latest] of [[null,'v3.1.0'],['3.0.2',null],['dev','v3.1.0']] as const){
  const s=updateStatus(current,latest);assert.equal(s.checked,false);assert.equal(s.update_available,false);
 }
});
test('the check reads the redirect, sends nothing about the Home, and fails quietly',async()=>{
 let seen:{url:string;init:RequestInit}|null=null;
 const spy=(async(url:string,init:RequestInit)=>{seen={url,init};return new Response(null,{status:302,headers:{location:`${RELEASES_URL}/tag/v3.1.0`}});}) as unknown as typeof fetch;
 assert.equal(await fetchLatestTag(spy),'v3.1.0');
 assert.equal(seen!.url,`${RELEASES_URL}/latest`);assert.equal(seen!.init.redirect,'manual');assert.equal(seen!.init.body,undefined);
 assert.deepEqual(Object.keys(seen!.init.headers as object),['User-Agent']);
 assert.equal(await fetchLatestTag(redirect(null)),null);
 assert.equal(await fetchLatestTag(redirect(`${RELEASES_URL}/tag/v3.1.0`,200)),null);
 assert.equal(await fetchLatestTag((async()=>{throw new Error('offline');}) as unknown as typeof fetch),null);
});
test('switching the check off makes no request',async()=>{
 for(const v of ['off','OFF','false','0','no'])assert.equal(updateCheckEnabled(v),false);
 for(const v of [undefined,'','on','true'])assert.equal(updateCheckEnabled(v),true);
 const never=(async()=>{throw new Error('must not be called');}) as unknown as typeof fetch;
 const off=await checkForUpdate('3.0.2','off',never);assert.equal(off.checked,false);assert.equal(off.update_available,false);
 const unknown=await checkForUpdate(null,undefined,never);assert.equal(unknown.checked,false);
 const on=await checkForUpdate('3.0.2',undefined,redirect(`${RELEASES_URL}/tag/v3.1.0`));assert.equal(on.latest,'3.1.0');assert.equal(on.update_available,true);
});
test('an employee key that can read settings can read the update status, and nothing else new',()=>{
 assert.equal(scopedRouteAllowed('GET','/api/home/update',['settings:read']),true);
 assert.equal(scopedRouteAllowed('GET','/api/home/update',['leads:read']),false);
 assert.equal(scopedRouteAllowed('POST','/api/home/update',['settings:read']),false);
 assert.equal(scopedRouteAllowed('GET','/api/home/update/x',['settings:read']),false);
 assert.ok(HOME_GUIDE.routes.some(r=>r.path==='/api/home/update'&&r.method==='GET'));
});
