import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { securityHeaders, isLoopbackBindAddress } from './src/server/httpHardening';

// ============================================================
// LOW sweep — headers, BIND_HOST, source maps, Firebase config.
// ============================================================

function mockRes() {
  const headers: Record<string, string> = {};
  const res: any = {
    setHeader(k: string, v: string) { headers[k] = v; },
    headers,
  };
  return res;
}

// ---- Security headers ----
{
  const res = mockRes();
  let nexted = false;
  securityHeaders({} as any, res as any, () => { nexted = true; });
  assert.equal(nexted, true, 'headers middleware passes through');
  assert.equal(res.headers['X-Content-Type-Options'], 'nosniff', 'nosniff set');
  assert.equal(res.headers['Referrer-Policy'], 'no-referrer', 'referrer policy set');
  assert.equal(res.headers['X-Frame-Options'], 'DENY', 'framing denied');
}

// ---- Production CSP must permit the Firebase Auth sign-in flow ----
// Regression: an over-strict script-src/frame-src breaks signInWithPopup
// with auth/internal-error because the SDK cannot load apis.google.com
// or its auth-handler iframe.
{
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const res = mockRes();
    securityHeaders({} as any, res as any, () => {});
    const csp: string = res.headers['Content-Security-Policy'] || '';
    assert.ok(csp.includes('https://apis.google.com'), 'gapi scripts allowed');
    assert.ok(csp.includes('https://www.gstatic.com'), 'gstatic scripts allowed');
    assert.ok(csp.includes('https://accounts.google.com'), 'google auth frames allowed');
    assert.ok(csp.includes('https://*.googleusercontent.com'), 'google profile images allowed');
    assert.ok(csp.includes('frame-ancestors \'none\''), 'framing of our app still denied');
    assert.ok(csp.includes('object-src \'none\''), 'plugins still blocked');
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
}

// ---- BIND_HOST loopback validation ----
assert.equal(isLoopbackBindAddress('127.0.0.1'), true, 'default bind is loopback');
assert.equal(isLoopbackBindAddress('localhost'), true, 'localhost bind allowed');
assert.equal(isLoopbackBindAddress('::1'), true, 'IPv6 loopback bind allowed');
assert.equal(isLoopbackBindAddress('0.0.0.0'), false, '0.0.0.0 bind rejected');
assert.equal(isLoopbackBindAddress('192.168.1.5'), false, 'LAN bind rejected');
assert.equal(isLoopbackBindAddress('example.com'), false, 'hostname bind rejected');
assert.equal(isLoopbackBindAddress(''), false, 'empty bind rejected');
assert.equal(isLoopbackBindAddress(undefined), false, 'missing bind rejected');

// ---- Production build emits no source maps (8.1) ----
{
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  assert.ok(
    typeof pkg.scripts.build === 'string' && !pkg.scripts.build.includes('sourcemap'),
    'server bundle build emits no source maps',
  );
  const viteConfig = fs.readFileSync(path.join(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.ok(viteConfig.includes('sourcemap: false'), 'frontend build disables source maps');
}

// ---- Firebase config carries public values only (M4, code side) ----
{
  const config = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8'),
  );
  const text = JSON.stringify(config);
  assert.ok(!/private[_-]?key/i.test(text), 'no private keys in web config');
  assert.ok(!/client[_-]?secret/i.test(text), 'no client secrets in web config');
  assert.ok(!/gemini/i.test(text), 'no Gemini keys in web config');
  assert.ok(config.apiKey && config.projectId && config.authDomain, 'public web config fields present');
}

// ---- Local secret material stays out of git ----
{
  assert.ok(!fs.existsSync(path.join(process.cwd(), '.env')), 'no .env file present');
  const gitignore = fs.readFileSync(path.join(process.cwd(), '.gitignore'), 'utf8');
  assert.ok(gitignore.includes('.env'), '.env ignored');
  assert.ok(gitignore.includes('/data/'), 'runtime data and token files ignored');
  assert.ok(gitignore.includes('*.db'), 'databases ignored');
}

console.log('LOW-sweep hardening tests passed.');
