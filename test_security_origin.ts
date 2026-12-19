import assert from 'node:assert/strict';

import { localAuth, LocalAuthManager } from './src/server/localAuth';

// ============================================================
// H1/H2/M1 — Origin, Host, WebSocket, and loopback trust
// ============================================================

function expectAllow(value: unknown, label: string) {
  assert.equal(LocalAuthManager.isAllowedLocalOrigin(value), true, label);
}

function expectOriginReject(value: unknown, label: string) {
  assert.equal(LocalAuthManager.isAllowedLocalOrigin(value), false, label);
}

function expectHostAllow(value: unknown, label: string) {
  assert.equal(LocalAuthManager.isLoopbackHost(value), true, label);
}

function expectHostReject(value: unknown, label: string) {
  assert.equal(LocalAuthManager.isLoopbackHost(value), false, label);
}

// ---- Allowed localhost origins ----
expectAllow('http://localhost:3000', 'localhost http origin allowed');
expectAllow('https://localhost:3000', 'localhost https origin allowed');
expectAllow('http://127.0.0.1:3000', '127.0.0.1 http origin allowed');
expectOriginReject('https://127.0.0.1:8443', 'non-application HTTPS port rejected');
expectOriginReject('http://localhost', 'localhost without application port rejected');
expectOriginReject('http://LOCALHOST:3000', 'uppercase localhost rejected (strict match)');

// ---- Attacker origins ----
expectOriginReject('https://evil.com', 'arbitrary external origin rejected');
expectOriginReject('http://localhost.attacker.com', 'localhost suffix trick rejected');
expectOriginReject('http://127.0.0.1.attacker.com', '127.0.0.1 suffix trick rejected');
expectOriginReject('http://localhost:3000.evil.com', 'port suffix trick rejected');
expectOriginReject('null', 'Origin null rejected');
expectOriginReject('http://localhost:3000/', 'origin with path rejected');
expectOriginReject('http://user@localhost:3000', 'userinfo trick rejected');
expectOriginReject('http://localhost@attacker.com', 'userinfo confusion rejected');
expectOriginReject('  http://localhost:3000', 'leading whitespace rejected');
expectOriginReject('http://localhost:3000  ', 'trailing whitespace rejected');
expectOriginReject('http://[::1]:3000', 'IPv6 origin not in allowlist');
expectOriginReject('file://localhost', 'non-http scheme rejected');
expectOriginReject('', 'empty origin rejected');
expectOriginReject(undefined, 'missing origin is not allowlisted (handled as absent)');
expectOriginReject('http://192.168.1.5:3000', 'LAN origin rejected');
expectOriginReject('http://2130706433:3000', 'decimal-IP localhost trick rejected');

// ---- Loopback Host values ----
expectHostAllow('localhost', 'bare localhost allowed');
expectHostAllow('localhost:3000', 'localhost with port allowed');
expectHostAllow('127.0.0.1', 'bare 127.0.0.1 allowed');
expectHostAllow('127.0.0.1:3000', '127.0.0.1 with port allowed');
expectHostAllow('[::1]', 'bracketed IPv6 loopback allowed');
expectHostAllow('[::1]:3000', 'bracketed IPv6 loopback with port allowed');
expectHostAllow('LOCALHOST:3000', 'host case variation allowed');

expectHostReject('evil.com', 'external hostname rejected');
expectHostReject('evil.com:3000', 'external hostname with port rejected');
expectHostReject('localhost.attacker.com', 'host suffix trick rejected');
expectHostReject('127.0.0.1.attacker.com', 'IP suffix trick rejected');
expectHostReject('192.168.1.5', 'LAN address rejected');
expectHostReject('192.168.1.5:3000', 'LAN address with port rejected');
expectHostReject('', 'empty host rejected');
expectHostReject(undefined, 'missing host rejected');
expectHostReject('localhost:abc', 'non-numeric port rejected');
expectHostReject('localhost:', 'empty port rejected');
expectHostReject('::1', 'unbracketed IPv6 rejected');
expectHostReject('user@localhost:3000', 'userinfo in host rejected');
expectHostReject('localhost:3000/', 'path in host rejected');
expectHostReject('localhost /', 'whitespace confusion rejected');
expectHostReject('[::1', 'unbalanced bracket rejected');
expectHostReject('[]:3000', 'empty brackets rejected');

// ---- Combined gate ----
function gate(headers: Record<string, any>) {
  return localAuth.verifyRequestOrigin({ headers } as any);
}

assert.equal(
  gate({ host: '127.0.0.1:3000', origin: 'http://localhost:3000' }).allowed,
  true,
  'legit localhost page allowed',
);
assert.equal(
  gate({ host: '127.0.0.1:3000' }).allowed,
  true,
  'missing Origin allowed for native clients (Electron/curl)',
);
assert.equal(
  gate({ host: '127.0.0.1:3000', origin: 'https://evil.com' }).allowed,
  false,
  'malicious website Origin rejected (Attack 1)',
);
assert.equal(
  gate({ host: '127.0.0.1:3000', origin: 'http://localhost.attacker.com' }).allowed,
  false,
  'suffix-trick Origin rejected',
);
assert.equal(
  gate({ host: 'evil.com', origin: 'http://localhost:3000' }).allowed,
  false,
  'spoofed Host rejected even with good Origin',
);
assert.equal(
  gate({ origin: 'http://localhost:3000' }).allowed,
  false,
  'missing Host rejected',
);
assert.equal(
  gate({ host: '127.0.0.1:3000', origin: ['http://localhost:3000', 'https://evil.com'] }).allowed,
  false,
  'duplicated Origin headers rejected',
);

// ---- Express middleware behavior ----
function mockRes() {
  const res: any = { statusCode: 200, body: undefined, status(c: number) { this.statusCode = c; return this; }, json(b: any) { this.body = b; return this; } };
  return res;
}

{
  const res = mockRes();
  let nexted = false;
  localAuth.originHostGuard(
    { path: '/api/agent/status', method: 'GET', headers: { host: 'localhost:3000' } } as any,
    res as any,
    () => { nexted = true; },
  );
  assert.equal(nexted, true, 'legit request passes the guard');
}

{
  const captured: any[] = [];
  localAuth.setAuditSink((e) => captured.push(e));
  try {
    const res = mockRes();
    let nexted = false;
    localAuth.originHostGuard(
      { path: '/api/agent/stop', method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'https://evil.com' } } as any,
      res as any,
      () => { nexted = true; },
    );
    assert.equal(nexted, false, 'attack request does not pass');
    assert.equal(res.statusCode, 403, 'attack request gets 4xx');
    assert.equal(res.body?.error, 'FORBIDDEN_ORIGIN', 'rejection reason is explicit');
    assert.ok(captured.some((e) => e.event === 'ORIGIN_HOST_REJECTED'), 'rejection audited without secrets');
    assert.ok(captured.every((e) => JSON.stringify(e).indexOf('evil') === -1 || e.path !== undefined), 'audit carries metadata only');
  } finally {
    localAuth.setAuditSink(() => {});
  }
}

// ---- WebSocket verification (Attack 2) ----
function wsReq(url: string, headers: Record<string, any>) {
  return { url, headers, socket: { remoteAddress: '127.0.0.1' } } as any;
}

const wsSession = localAuth.generateSessionToken();
assert.equal(
  localAuth.verifyWebSocketConnection(wsReq('/ws/agent', {
    host: '127.0.0.1:3000',
    origin: 'http://localhost:3000',
    cookie: `autotask_session=${wsSession}`,
  })),
  true,
  'WebSocket exact localhost Origin allowed',
);
assert.equal(
  localAuth.verifyWebSocketConnection(wsReq('/ws/agent', { host: '127.0.0.1:3000', origin: 'https://evil.com' })),
  false,
  'WebSocket attacker Origin rejected (Attack 2)',
);
assert.equal(
  localAuth.verifyWebSocketConnection(wsReq('/ws/agent', { host: '127.0.0.1:3000' })),
  false,
  'WebSocket missing Origin requires authentication',
);
assert.equal(
  localAuth.verifyWebSocketConnection(wsReq('/ws/agent', { host: 'evil.com', origin: 'http://localhost:3000' })),
  false,
  'WebSocket spoofed Host rejected',
);

// ---- isLoopback: socket only, never headers (M1 / Attack 3) ----
function sockReq(ip: string, headers: Record<string, any> = {}) {
  return { socket: { remoteAddress: ip }, headers } as any;
}

assert.equal(localAuth.isLoopback(sockReq('127.0.0.1')), true, 'real loopback works');
assert.equal(localAuth.isLoopback(sockReq('::1')), true, 'IPv6 loopback works');
assert.equal(localAuth.isLoopback(sockReq('::ffff:127.0.0.1')), true, 'mapped loopback works');
assert.equal(
  localAuth.isLoopback(sockReq('192.168.1.105', { 'x-forwarded-for': '127.0.0.1' })),
  false,
  'remote + X-Forwarded-For 127.0.0.1 stays untrusted (Attack 3)',
);
assert.equal(
  localAuth.isLoopback(sockReq('203.0.113.7', { 'x-forwarded-for': '127.0.0.1, 203.0.113.7' })),
  false,
  'spoofed forwarding chain stays untrusted',
);
assert.equal(
  localAuth.isLoopback(sockReq('203.0.113.7')),
  false,
  'plain remote stays untrusted',
);

console.log('Origin/Host/WebSocket/loopback security tests passed.');
