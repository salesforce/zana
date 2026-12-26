import { randomBytes } from 'node:crypto';
import { ConnectError, digest } from './registry.mjs';

// Only a server-configured HTTPS origin may receive dashboard grants.
function dashboardOrigin(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port === '0' ||
      (value !== url.origin && value !== url.origin + '/')) return null;
  // URL accepts wildcard hosts and other characters with special CSP meaning.
  if (!url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return url.origin;
}

const terminal = (body, status = 200, destination = null) => new Response(`<!doctype html><html lang="fr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Zana · Factory</title>
<style>*{box-sizing:border-box}
:root{color-scheme:dark;--base:#0d152b;--panel:#121e35;--border:#2b3c58;--text:#f0f7ff;--muted:#b6c9e0;--blue:#93dfff;--ink:#0d152b;--lav:#c0b9ff;--dim:#9fb5d1}
@media(prefers-color-scheme:light){:root{color-scheme:light;--base:#f5f7fc;--panel:#fff;--border:#d8e1ef;--text:#14233d;--muted:#435976;--dim:#516481;--blue:#2855a6;--ink:#fff;--lav:#684aa4}}
body{margin:0;min-height:100svh;display:flex;flex-direction:column;font:15px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:var(--text);background:radial-gradient(ellipse at 30% 45%,#6287fa0d,transparent 54%),var(--base)}
header{border-bottom:1px solid var(--border)}
.brand{display:flex;gap:10px;align-items:center;min-height:68px;margin:auto;width:min(1152px,92%);font-size:18px;letter-spacing:-.035em;font-weight:550}
.brand b{font-size:21px;letter-spacing:-.035em}.brand span{font-weight:350;color:var(--dim);margin:0 2px}
main{display:grid;place-items:center;flex:1;padding:clamp(22px,5vw,64px) 20px 10vh}
.access{display:grid;grid-template-columns:41% 1fr;width:min(100%,830px);background:var(--panel);border:1px solid var(--border);border-radius:22px;overflow:hidden;box-shadow:0 18px 70px #02061719}
.art{display:grid;place-items:center;background:radial-gradient(ellipse at 56% 38%,#263d68 0,#172641 53%,#101b30 100%);overflow:hidden;min-height:380px}
.art img{display:block;width:106%;max-width:385px;height:auto}
section{align-self:center;min-width:0;padding:clamp(26px,4vw,46px)}
.kicker{display:flex;align-items:center;gap:8px;color:var(--blue);font-weight:650;font-size:11px;letter-spacing:.12em;text-transform:uppercase}
h1{margin:14px 0;font-size:clamp(26px,3.2vw,34px);font-weight:670;line-height:1.14;letter-spacing:-.045em}
p{margin:12px 0 22px;color:var(--muted)}.note{font-size:13px;color:var(--dim);margin:-6px 0 24px}
button,a{width:100%;min-height:45px;display:flex;align-items:center;justify-content:center;gap:10px;padding:10px 14px;background:var(--blue);border:1px solid transparent;border-radius:9px;color:var(--ink);font:620 14px/1.4 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;text-decoration:none;cursor:pointer}
button:hover,a:hover{filter:brightness(1.08);box-shadow:0 0 20px #7ba8ff24}
button:focus-visible,a:focus-visible,code:focus-visible{outline:3px solid var(--lav);outline-offset:4px}
.secondary{margin-top:9px;color:var(--text);background:transparent;border-color:var(--border)}
code{display:block;font:13px/1.65 Menlo,monospace;overflow-wrap:anywhere;background:var(--base);padding:14px;border:1px solid var(--border);border-radius:9px;user-select:all}
@media(max-width:680px){.access{width:min(100%,450px);grid-template-columns:1fr}.art{min-height:0;height:145px}.art img{width:176px;align-self:center;transform:translateY(-10px)}main{padding:24px 16px 6vh}.brand{min-height:56px}.brand img{width:29px;height:29px}section{padding:25px 22px}body{font-size:14px}}
@media(max-height:480px){.art{display:none}.access{grid-template-columns:1fr;max-width:540px}main{padding:16px}section{padding:20px}}
</style></head>
<body>
<header><div class="brand"><img src="/zana-mark.svg" width="34" height="34" alt=""><b>Zana</b><span>/</span>Factory</div></header>
<main><div class="access">
  <div class="art"><img src="/artwork/zana-fairy.svg" width="590" height="580" alt=""></div>
  <section><div class="kicker"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-lock-keyhole" aria-hidden="true"><circle cx="12" cy="16" r="1"></circle><rect x="3" y="10" width="18" height="12" rx="2"></rect><path d="M7 10V7a5 5 0 0 1 10 0v3"></path></svg> Accès sécurisé</div>${body}</section>
</div></main></body></html>`, {status,headers:{
  'content-type':'text/html; charset=utf-8','cache-control':'private, no-store','referrer-policy':'strict-origin',
  'content-security-policy':`default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action ${destination ?? "'self'"}; base-uri 'none'; frame-ancestors 'none'`,
  'x-content-type-options':'nosniff'
}});

// No Zana session cookie or signing secret crosses the account origin.
// Only an active account session can create a grant. Every use joins it again.
export async function factoryAccess({request, path, account, db, now, rate, json, factoryOrigin}) {
  if (path === '/api/connect/factory/verify' && request.method === 'GET') {
    const token = /^Bearer (zf_[\w-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!token) throw new ConnectError('sign_in_required',401);
    const [row] = await db.query(`SELECT u.id,u.github_login,u.github_id,g.purpose,g.expires_at
      FROM connect_factory_grants g JOIN sessions s ON s.id=g.session_id JOIN users u ON u.id=s.user_id
      WHERE g.hash=$1 AND g.expires_at>$2 AND s.expires_at>$2`,[digest(token),now()]);
    if (!row) throw new ConnectError('sign_in_required',401);
    return json({id:row.id,login:row.github_login,githubId:row.github_id,purpose:row.purpose,expiresAt:Number(row.expires_at)});
  }
  const purpose = /^\/api\/connect\/factory\/(dashboard|tasks)$/.exec(path)?.[1];
  if (!purpose || !['GET','POST'].includes(request.method)) throw new ConnectError('not_found',404);
  const dashboard = purpose === 'dashboard';
  const factory = dashboard ? dashboardOrigin(factoryOrigin) : null;
  if (dashboard && !factory) throw new ConnectError('factory_dashboard_unavailable', 503);
  let user;
  try { user=await account(request); }
  catch(error) {
    if (request.method!=='GET' || !(error instanceof ConnectError) || error.status!==401) throw error;
    return terminal(`<h1>Connexion requise</h1>
      <p>Connectez-vous à Zana dans le nouvel onglet, puis revenez ici pour continuer.</p>
      <a href="/connect/" target="_blank" rel="noopener noreferrer">Se connecter à Zana <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-arrow-right" aria-hidden="true"><path d="M5 12h14"></path><path d="m12 5 7 7-7 7"></path></svg></a>
      <a class="secondary" href="/api/connect/factory/${purpose}/">J’ai terminé, continuer</a>`,401);
  }
  if (request.method==='GET') return terminal(`<h1>${dashboard?'Consulter la consommation':'Connecter Zana Tasks'}</h1>
    <p>${dashboard?'Accédez au tableau de bord de la Factory en lecture seule pendant 8 heures.':'Autorisez Centaur sur Heroku à traiter les tâches de votre projet avec votre compte Zana pendant 7 jours.'}</p>
    <p class="note">Cet accès remplace le précédent pour cette session. Il prend fin dès que vous vous déconnectez de Zana.</p>
    <form method="post"><button>Autoriser <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-arrow-right" aria-hidden="true"><path d="M5 12h14"></path><path d="m12 5 7 7-7 7"></path></svg></button></form>`);
  rate('factory-grant:'+user.id);
  const token='zf_'+randomBytes(32).toString('base64url');
  const expires=now()+(dashboard?8:168)*3600000;
  await db.transaction(user.id,async query=>{
    await query('DELETE FROM connect_factory_grants WHERE hash IN (SELECT hash FROM connect_factory_grants WHERE expires_at<=$1 LIMIT 100)',[now()]);
    await query(`INSERT INTO connect_factory_grants(hash,session_id,purpose,expires_at) VALUES($1,$2,$3,$4)
      ON CONFLICT(session_id,purpose) DO UPDATE SET hash=excluded.hash,expires_at=excluded.expires_at`,
      [digest(token),user.session_id,purpose,expires]);
  });
  if (!dashboard) return terminal(`<h1>Accès Tasks</h1><p>Copiez ce jeton dans le champ « Zana session » du plugin Centaur on Heroku. Gardez-le confidentiel.</p><code tabindex="0">${token}</code>`);
  return terminal(`<h1>Accès autorisé</h1><p>Vous pouvez maintenant consulter les coûts et l’activité de la Factory en lecture seule.</p><form method="post" action="${factory}/auth/complete">
    <input type="hidden" name="grant" value="${token}"><button>Ouvrir le tableau de bord <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-arrow-right" aria-hidden="true"><path d="M5 12h14"></path><path d="m12 5 7 7-7 7"></path></svg></button></form>`, 200, factory);
}
