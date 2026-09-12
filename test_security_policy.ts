import assert from 'node:assert/strict';

import { localAuth, LocalAuthManager, SESSION_TTL_MS } from './src/server/localAuth';

// ============================================================
// H3 — Security-policy mutation requires the local secret.
// LOW — 24h session TTL, 401 audit metadata.
// ============================================================

function authed(secret: string) {
  return { headers: { host: '127.0.0.1:3000', 'x-autotask-token': secret } } as any;
}

const secret = localAuth.getSecret();
assert.ok(secret && secret.length >= 16, 'local secret exists');

// ---- Valid secret authorizes (both header forms) ----
assert.equal(
  localAuth.authorizePolicyMutation(authed(secret)).authorized,
  true,
  'valid secret authorizes policy mutation',
);
assert.equal(
  localAuth.authorizePolicyMutation({
    headers: { host: '127.0.0.1:3000', authorization: `Bearer ${secret}` },
  } as any).authorized,
  true,
  'valid bearer secret authorizes policy mutation',
);

// ---- Attack 4: loopback/session-only must NOT authorize ----
assert.equal(
  localAuth.authorizePolicyMutation(
    { headers: { host: '127.0.0.1:3000' } } as any,
  ).authorized,
  false,
  'loopback without secret cannot mutate policy (Attack 4)',
);
assert.equal(
  localAuth.authorizePolicyMutation(
    {
      headers: {
        host: '127.0.0.1:3000',
        cookie: `autotask_session=${localAuth.generateSessionToken()}`,
      },
    } as any,
  ).authorized,
  false,
  'session cookie cannot mutate policy (Attack 4)',
);
assert.equal(
  localAuth.authorizePolicyMutation(
    { headers: { host: '127.0.0.1:3000', 'x-autotask-token': 'wrong-secret' } } as any,
  ).authorized,
  false,
  'invalid secret cannot mutate policy',
);
assert.equal(
  localAuth.authorizePolicyMutation(
    { headers: { host: 'evil.com', 'x-autotask-token': secret } } as any,
  ).authorized,
  true,
  'secret check is independent of origin layer (defense in depth)',
);

// Secret/ reason strings never echo the secret.
{
  const denied = localAuth.authorizePolicyMutation(
    { headers: { host: '127.0.0.1:3000' } } as any,
  );
  assert.ok(!JSON.stringify(denied).includes(secret.slice(0, 8)), 'denial reason leaks no secret material');
}

// ---- Downgrade detection ----
{
  const r = LocalAuthManager.isPolicyDowngrade(
    { approvalRequired: true, enabled: true },
    { approvalRequired: false, enabled: true },
  );
  assert.equal(r.downgrade, true, 'approvalRequired true->false is a downgrade');
  assert.ok(r.changedKeys.includes('approvalRequired'), 'downgrade names the key, not values');
}
{
  const r = LocalAuthManager.isPolicyDowngrade(
    { approvalRequired: true },
    { approvalRequired: true, limits: { a: 1 } },
  );
  assert.equal(r.downgrade, false, 'non-security change is not a downgrade');
}
{
  const r = LocalAuthManager.isPolicyDowngrade(undefined, { approvalRequired: false } as any);
  assert.equal(r.downgrade, false, 'no baseline means no downgrade verdict');
}

// ---- 24-hour session TTL ----
assert.equal(SESSION_TTL_MS, 24 * 3600000, 'session TTL is 24 hours');
{
  const token = localAuth.generateSessionToken();
  assert.equal(localAuth.validateSessionToken(token), true, 'fresh session token validates');
  assert.equal(localAuth.validateSessionToken('not.a.token'), false, 'malformed session rejected');
}

// ---- 401 path audits metadata only ----
{
  const captured: any[] = [];
  localAuth.setAuditSink((e) => captured.push(e));
  try {
    const res: any = {
      statusCode: 200,
      body: undefined,
      status(c: number) { this.statusCode = c; return this; },
      json(b: any) { this.body = b; return this; },
    };
    let nexted = false;
    localAuth.authMiddleware(
      {
        // Full route path so the middleware reaches the auth checks.
        path: '/api/agent/workflows',
        method: 'GET',
        headers: { host: 'evil.com', cookie: 'autotask_session=fake; x-autotask-token=hunter2' },
        socket: { remoteAddress: '203.0.113.7' },
      } as any,
      res,
      () => { nexted = true; },
    );
    assert.equal(nexted, false, 'unauthorized request blocked');
    assert.equal(res.statusCode, 401, 'unauthorized request gets 401');
    assert.equal(captured.length, 1, '401 audited exactly once');
    const logged = JSON.stringify(captured[0]);
    assert.ok(!logged.includes('hunter2') && !logged.includes('fake'), 'audit carries no tokens or cookies');
    assert.ok(logged.includes('/workflows'), 'audit carries path metadata');
  } finally {
    localAuth.setAuditSink(() => {});
  }
}

console.log('Policy-mutation/session/401 security tests passed.');
