// 카르페 싸커 카카오 로그인 확인 서버 (Cloudflare Worker)
// 카카오 인가 코드 → 카카오에서 사용자 확인 → Firebase 로그인 토큰 발급
const ORIGINS = ['https://carpe-soccer.github.io'];
const REDIRECT = 'https://carpe-soccer.github.io/';
const cors = o => ({
  'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Vary': 'Origin'
});
const json = (o, d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json', ...cors(o) } });
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = s => b64u(new TextEncoder().encode(s));

async function firebaseToken(env, uid, claims) {
  const sa = JSON.parse(env.FIREBASE_SA);
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = b64uStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64uStr(JSON.stringify({
    iss: sa.client_email, sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now, exp: now + 3600, uid, claims
  }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head + '.' + body));
  return head + '.' + body + '.' + b64u(sig);
}

export default {
  async fetch(req, env) {
    const o = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(o) });
    const url = new URL(req.url);
    if (req.method !== 'POST' || url.pathname !== '/kakao') return json(o, { error: 'not_found' }, 404);
    if (!ORIGINS.includes(o)) return json(o, { error: 'origin' }, 403);
    let code = '';
    try { code = String((await req.json()).code || ''); } catch (e) {}
    if (!code || code.length > 512) return json(o, { error: 'bad_code' }, 400);

    const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: env.KAKAO_REST_KEY, redirect_uri: REDIRECT, code });
    if (env.KAKAO_SECRET) form.set('client_secret', env.KAKAO_SECRET);
    const tr = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body: form });
    const tk = await tr.json().catch(() => ({}));
    if (!tr.ok || !tk.access_token) return json(o, { error: 'kakao_token', detail: tk.error_code || tk.error || '' }, 401);

    const ur = await fetch('https://kapi.kakao.com/v2/user/me', { headers: { Authorization: 'Bearer ' + tk.access_token } });
    const me = await ur.json().catch(() => ({}));
    if (!ur.ok || !me.id) return json(o, { error: 'kakao_user' }, 401);
    const prof = (me.kakao_account && me.kakao_account.profile) || {};
    const name = String(prof.nickname || '').slice(0, 40);
    const pic = /^https:\/\//.test(prof.profile_image_url || '') && !prof.is_default_image ? prof.profile_image_url : '';

    const token = await firebaseToken(env, 'kakao:' + me.id, { via: 'kakao' });
    return json(o, { token, name, picture: pic });
  }
};
