const projectId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function projectReturn(value: string): boolean {
  if (value === '/projects/') return true;
  if (!value.startsWith('/projects/?') || value.length > 4096 || value.includes('#')) return false;
  const seen = new Set<string>();
  for (const [key, field] of new URLSearchParams(value.slice('/projects/?'.length))) {
    if (seen.has(key)) return false;
    seen.add(key);
    switch (key) {
      case 'organization': case 'org': case 'project': case 'file': case 'workspace': case 'team':
        if (!projectId.test(field)) return false;
        break;
      case 'version':
        if (!/^[1-9]\d{0,2}$/.test(field)) return false;
        break;
      case 'kind':
        if (!['file', 'dir', 'people', 'teams', 'access'].includes(field)) return false;
        break;
      case 'path':
        if (field.length > 1024 || /[\\:\x00-\x1f\x7f]/u.test(field) ||
            (field && field.split('/').some(part => !part || part.startsWith('.')))) return false;
        break;
      default: return false;
    }
  }
  return true;
}

/** OAuth can return only to an allowlisted Connect screen. */
export function connectReturn(value: string | null): string {
  return value && (projectReturn(value) || /^\/connect\/google-calendar\/\?ticket=\d{13}\.[\w-]{43}$/.test(value) || value === '/connect/?link=google'
    || /^\/connect\/(?:\?(?:code|slack|browser|phone|desktop)=[A-Za-z0-9_-]{22})?$/.test(value)
    || /^\/artifacts\/(?:share\/[a-f0-9-]{36}\/)?$/.test(value)) ? value : '/dashboard';
}
export function connectReturnCookie(value: string, clear = false): string {
  return `oauth_return=${encodeURIComponent(connectReturn(value))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${clear ? 0 : 600}${process.env.PUBLIC_BASE_URL?.startsWith('http://localhost') ? '' : '; Secure'}`;
}
export function readConnectReturn(request: Request): string {
  try { return connectReturn(decodeURIComponent(request.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith('oauth_return='))?.slice(13) ?? '')); }
  catch { return '/dashboard'; }
}
