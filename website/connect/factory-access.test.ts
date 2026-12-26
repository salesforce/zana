import { expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createConnectApi } from './http.mjs';
import { openConnectDatabase } from './database.mjs';
import { createRegistry } from './registry.mjs';

it('ties each purpose to a live Zana session, rotates the grant and denies cross-origin requests',async()=>{
  const db=await openConnectDatabase(':memory:',{production:false});
  const origin='https://zana-ide.com',sessionSecret='fixture';
  let time=Date.now();
  try {
    await db.migrate();
    await db.query('CREATE TABLE users(id TEXT PRIMARY KEY, github_login TEXT, github_id INTEGER)');
    await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,expires_at BIGINT)');
    await db.query("INSERT INTO users VALUES('person','sample',45)");
    await db.query("INSERT INTO sessions VALUES('session','person',$1)",[time+10*86400000]);
    const api=createConnectApi({registry:createRegistry(db,{domain:'connect.example.com',accountUrl:origin}),db,sessionSecret,now:()=>time});
    const cookie='zcc_session=session.'+createHmac('sha256',sessionSecret).update('session').digest('base64url');
    const call=(path:string,headers:Record<string,string>={},method='GET')=>api.dispatch(new Request(origin+'/api/connect/factory/'+path+'/',{method,headers}));
    const verify=(s:string)=>call('verify',{authorization:'Bearer '+s});
    const signedOut=await call('dashboard');
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const page=await signedOut.text();
    expect(page).toContain('src="/zana-mark.svg"');
    expect(page).toContain('src="/artwork/zana-fairy.svg"');
    expect(page).toContain('href="/api/connect/factory/dashboard/"');
    expect(page).toContain('rel="noopener noreferrer"');
    expect(page).not.toContain('zf_');
    expect(await (await call('tasks')).text()).toContain('href="/api/connect/factory/tasks/"');
    expect((await call('tasks',{cookie},'POST')).status).toBe(403);
    expect((await call('tasks',{cookie,origin:'https://evil.test'},'POST')).status).toBe(403);
    expect((await call('unknown',{cookie})).status).toBe(404);
    expect((await call('verify',{cookie})).status).toBe(401);
    expect(await (await call('dashboard',{cookie})).text()).toContain('Autoriser');
    const issue=async(path:string)=>{
      const res=await call(path,{cookie,origin},'POST');
      expect(res.headers.get('cache-control')).toContain('no-store');
      const html=await res.text();
      expect(html).not.toContain(cookie);
      if(path==='dashboard')expect(html).toContain('https://gforce-centaur-api-acc89efd9a5a.herokuapp.com/auth/complete');
      return html.match(/zf_[\w-]{43}/)![0];
    };
    const old=await issue('dashboard'), web=await issue('dashboard'),tasks=await issue('tasks');
    expect((await verify(old)).status).toBe(401);
    expect(await (await verify(web)).json()).toMatchObject({purpose:'dashboard',id:'person',githubId:45});
    expect(await (await verify(tasks)).json()).toMatchObject({purpose:'tasks',login:'sample'});
    expect(JSON.stringify(await db.query('SELECT * FROM connect_factory_grants'))).not.toContain(web);
    time+=9*3600000;
    expect((await verify(web)).status).toBe(401);
    expect((await verify(tasks)).status).toBe(200);
    await db.query('DELETE FROM sessions');
    expect((await verify(tasks)).status).toBe(401);
  }finally{await db.close()}
});
