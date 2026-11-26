import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const COOKIE = 'aic_token';

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => {
      if (!data) return resolve({});
      const type = req.headers['content-type'] || '';
      try {
        resolve(type.includes('application/json') ? JSON.parse(data) : Object.fromEntries(new URLSearchParams(data)));
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'content-type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}

/** 画面に返す組織情報（設定ファイルから表示に必要な部分だけ） */
function publicOrg(org) {
  return {
    company: org.company,
    engines: org.engines,
    director: { id: org.director.id, name: org.director.name, engine: org.director.engine, heartbeatMinutes: org.director.heartbeatMinutes },
    departments: org.departments.map((d) => ({ id: d.id, name: d.name, mission: d.mission, members: d.members.map((m) => ({ id: m.id, name: m.name, engine: m.engine, kinds: m.kinds })) })),
    limits: org.limits,
  };
}

const LOGIN_HTML = (error) => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ログイン</title>
<style>body{font-family:system-ui,sans-serif;background:#0f1115;color:#e7e9ee;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
form{background:#171a21;padding:28px;border-radius:14px;width:min(360px,100%);box-sizing:border-box;border:1px solid #2a2f3a}
input{width:100%;padding:10px;border-radius:8px;border:1px solid #2a2f3a;background:#0f1115;color:inherit;box-sizing:border-box;margin:12px 0}
button{width:100%;padding:10px;border:0;border-radius:8px;background:#5b8cff;color:#fff;font-weight:600;cursor:pointer}.e{color:#ff6b6b;font-size:13px}</style></head>
<body><form method="post" action="/login"><h2 style="margin:0">AI Company</h2><p style="color:#9aa3b2;font-size:13px">オーナー専用ダッシュボード</p>
<input type="password" name="token" placeholder="アクセストークン" autofocus required>${error ? '<div class="e">トークンが違います</div>' : ''}<button>ログイン</button></form></body></html>`;

export function createServer({ engine, store, org, rootDir, token }) {
  const publicDir = path.join(rootDir, 'public');
  const clients = new Set();
  let pending = null;

  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
  };
  store.on('change', () => {
    if (pending) return;
    pending = setTimeout(() => { pending = null; broadcast('snapshot', store.snapshot()); }, 300);
  });
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25_000).unref();

  const authed = (req) => {
    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (bearer && safeEqual(bearer, token)) return true;
    const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=').map(decodeURIComponent)).filter((p) => p[0]));
    return cookies[COOKIE] ? safeEqual(cookies[COOKIE], token) : false;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    try {
      if (p === '/login' && req.method === 'GET') return send(res, 200, LOGIN_HTML(false), { 'content-type': 'text/html; charset=utf-8' });
      if (p === '/login' && req.method === 'POST') {
        const body = await readBody(req);
        if (!safeEqual(body.token || '', token)) return send(res, 401, LOGIN_HTML(true), { 'content-type': 'text/html; charset=utf-8' });
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        return send(res, 303, '', { location: '/', 'set-cookie': `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 30}${secure}` });
      }
      if (p === '/healthz') return send(res, 200, { ok: true });

      if (!authed(req)) {
        if (p.startsWith('/api/')) return send(res, 401, { error: 'unauthorized' });
        return send(res, 303, '', { location: '/login' });
      }

      // POST は CSRF 対策としてカスタムヘッダ必須（フォーム送信では付けられない）
      if (req.method === 'POST' && p.startsWith('/api/') && req.headers['x-aic'] !== '1') return send(res, 403, { error: 'missing header' });

      if (p === '/logout') return send(res, 303, '', { location: '/login', 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0` });
      if (p === '/api/state') return send(res, 200, { org: publicOrg(org), state: store.snapshot() });
      if (p === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`event: snapshot\ndata: ${JSON.stringify(store.snapshot())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (p === '/api/chat' && req.method === 'POST') {
        const { text } = await readBody(req);
        if (!text || !String(text).trim()) return send(res, 400, { error: 'text が空です' });
        engine.userMessage(String(text).trim().slice(0, 8000));
        return send(res, 200, { ok: true });
      }
      let m;
      if ((m = p.match(/^\/api\/approvals\/([\w-]+)$/)) && req.method === 'POST') {
        const { decision, comment } = await readBody(req);
        return send(res, 200, engine.decideApproval(m[1], decision, comment || ''));
      }
      if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/cancel$/)) && req.method === 'POST') {
        return send(res, 200, { ok: engine.cancelTask(m[1]) });
      }
      if (p === '/api/control' && req.method === 'POST') {
        const { action } = await readBody(req);
        if (action === 'pause') engine.setPaused(true);
        else if (action === 'resume') engine.setPaused(false);
        else if (action === 'heartbeat') engine.triggerHeartbeat();
        else return send(res, 400, { error: 'unknown action' });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/file') {
        const dept = org.departments.find((d) => d.id === url.searchParams.get('dept'));
        if (!dept) return send(res, 404, { error: 'dept' });
        const base = path.resolve(rootDir, 'workspace', dept.id);
        const target = path.resolve(base, url.searchParams.get('path') || '');
        if (!target.startsWith(base + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) return send(res, 404, { error: 'not found' });
        const buf = fs.readFileSync(target);
        return send(res, 200, buf.subarray(0, 2_000_000).toString('utf8'));
      }
      if (p === '/api/log') {
        const name = path.basename(url.searchParams.get('name') || '');
        const file = path.join(store.runsDir, name);
        if (!name || !fs.existsSync(file)) return send(res, 404, 'ログがありません');
        const buf = fs.readFileSync(file);
        return send(res, 200, buf.subarray(Math.max(0, buf.length - 300_000)).toString('utf8'));
      }

      // 静的ファイル
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = path.resolve(publicDir, rel);
      if (file.startsWith(publicDir + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
        return fs.createReadStream(file).pipe(res);
      }
      return send(res, 404, 'not found');
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  });
  return server;
}
