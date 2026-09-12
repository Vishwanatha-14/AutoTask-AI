/**
 * AutoTask AI - Local Authentication & Security Gatekeeper
 * 
 * Provides:
 * - Per-install local API secret / token generation & persistence
 * - Local loopback protection & external request blocking
 * - Header (x-autotask-token / Authorization: Bearer) & local session verification
 * - Secure emergency stop authorization enforcement
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { IncomingMessage } from 'http';

/**
 * Local session lifetime. Sessions are HMAC-signed with a per-process key,
 * so they never survive a backend restart by design.
 */
export const SESSION_TTL_MS = 24 * 3600000;

/** Non-sensitive metadata sink for security-gate rejections (wired by server.ts). */
export type SecurityAuditSink = (entry: {
  event: string;
  path?: string;
  method?: string;
  reason?: string;
}) => void;

export class LocalAuthManager {
  private static instance: LocalAuthManager;
  private localSecret: string;
  private sessionSigningKey: string;
  private tokenPath: string;
  private auditSink: SecurityAuditSink = () => {};

  private constructor() {
    const dataDir = process.env.AUTOTASK_DATA_DIR || path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    this.tokenPath = path.join(dataDir, '.autotask_token');
    this.sessionSigningKey = crypto.randomBytes(32).toString('hex');
    this.localSecret = this.initializeLocalSecret();
  }

  public static getInstance(): LocalAuthManager {
    if (!LocalAuthManager.instance) {
      LocalAuthManager.instance = new LocalAuthManager();
    }
    return LocalAuthManager.instance;
  }

  /**
   * Registers the audit sink for gate rejections. Only non-sensitive
   * metadata (event, path, method, reason) is ever forwarded — never
   * tokens, cookies, or header values.
   */
  public setAuditSink(sink: SecurityAuditSink): void {
    if (typeof sink === 'function') {
      this.auditSink = sink;
    }
  }

  /**
   * Validates a browser/native Origin header against the localhost allowlist.
   *
   * Accepts ONLY http(s)://localhost[:port] and http(s)://127.0.0.1[:port].
   * Rejects attacker domains, substring tricks (localhost.attacker.com),
   * userinfo tricks, paths, whitespace, and malformed values via strict
   * re-serialization equality. Absent Origin is allowed (see verifyRequestOrigin).
   */
  public static isAllowedLocalOrigin(origin: unknown): boolean {
    if (typeof origin !== 'string' || origin.length === 0 || origin.length > 200) {
      return false;
    }
    if (origin.includes('@')) {
      return false;
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return false;
    }
    if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      return false;
    }
    return origin === `${url.protocol}//${url.host}`;
  }

  /**
   * Validates an HTTP Host header as loopback without any DNS resolution.
   * Accepts localhost[:port], 127.0.0.1[:port], [::1][:port]. Rejects
   * everything else, including confusion tricks (userinfo, paths,
   * whitespace, case is normalized, trailing-dot and suffix domains fail
   * the exact match).
   */
  public static isLoopbackHost(host: unknown): boolean {
    if (typeof host !== 'string') {
      return false;
    }
    const trimmed = host.trim();
    if (trimmed.length === 0 || trimmed.length > 100) {
      return false;
    }
    if (/[\s@/?#\\<>"'`]/.test(trimmed)) {
      return false;
    }
    if (trimmed.includes('[') || trimmed.includes(']')) {
      const match = trimmed.match(/^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/);
      if (!match) {
        return false;
      }
      return match[1].toLowerCase() === '::1';
    }
    const colonCount = (trimmed.match(/:/g) || []).length;
    let hostname = trimmed;
    if (colonCount === 1) {
      const parts = trimmed.split(':');
      if (!/^\d{1,5}$/.test(parts[1])) {
        return false;
      }
      hostname = parts[0];
    } else if (colonCount > 1) {
      return false;
    }
    const lower = hostname.toLowerCase();
    return lower === 'localhost' || lower === '127.0.0.1';
  }

  /**
   * Shared HTTP/WebSocket gate: present Origin must be localhost-allowlisted,
   * absent Origin is permitted for non-browser local clients (Electron, curl,
   * native components), and Host must always resolve to loopback.
   */
  public verifyRequestOrigin(req: { headers: Record<string, any> }): {
    allowed: boolean;
    reason: string;
  } {
    const origin = req.headers?.['origin'];
    if (origin !== undefined) {
      const values = Array.isArray(origin) ? origin : [origin];
      if (
        values.length !== 1 ||
        !LocalAuthManager.isAllowedLocalOrigin(values[0])
      ) {
        return { allowed: false, reason: 'FORBIDDEN_ORIGIN' };
      }
    }
    if (!LocalAuthManager.isLoopbackHost(req.headers?.['host'])) {
      return { allowed: false, reason: 'FORBIDDEN_HOST' };
    }
    return { allowed: true, reason: 'ALLOWED' };
  }

  /**
   * Express middleware enforcing Origin/Host validation on every route.
   */
  public originHostGuard = (req: Request, res: Response, next: NextFunction): void => {
    const check = this.verifyRequestOrigin(req);
    if (!check.allowed) {
      this.auditSink({
        event: 'ORIGIN_HOST_REJECTED',
        path: req.path,
        method: req.method,
        reason: check.reason,
      });
      res.status(403).json({
        error: check.reason,
        detail: 'Request origin or host is not authorized for the local AutoTask AI service.',
      });
      return;
    }
    next();
  };

  /**
   * Strong authorization for security-policy mutation. Requires the local
   * security secret via header/bearer. Loopback presence and session
   * cookies are explicitly NOT sufficient.
   */
  public authorizePolicyMutation(req: {
    headers: Record<string, any>;
  }): { authorized: boolean; reason: string } {
    const headerToken = req.headers?.['x-autotask-token'];
    const authHeader = req.headers?.['authorization'];
    const bearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    const candidate =
      typeof headerToken === 'string' && headerToken ? headerToken : bearer;
    if (this.validateToken(candidate)) {
      return { authorized: true, reason: 'local-security-secret' };
    }
    return {
      authorized: false,
      reason: 'Security policy mutation requires the local security secret.',
    };
  }

  /**
   * Detects security downgrades between policy states. Only key names are
   * reported — never values or secrets.
   */
  public static isPolicyDowngrade(
    before: Record<string, any> | undefined,
    after: Record<string, any> | undefined
  ): { downgrade: boolean; changedKeys: string[] } {
    const changedKeys: string[] = [];
    const safeBefore = before && typeof before === 'object' ? before : {};
    const safeAfter = after && typeof after === 'object' ? after : {};
    let downgrade = false;
    if (safeBefore.approvalRequired === true && safeAfter.approvalRequired === false) {
      downgrade = true;
      changedKeys.push('approvalRequired');
    }
    if (safeBefore.enabled === true && safeAfter.enabled === false) {
      downgrade = true;
      changedKeys.push('enabled');
    }
    for (const key of Object.keys(safeAfter)) {
      if (changedKeys.includes(key)) {
        continue;
      }
      try {
        if (JSON.stringify(safeBefore[key]) !== JSON.stringify(safeAfter[key])) {
          changedKeys.push(key);
        }
      } catch {
        changedKeys.push(key);
      }
    }
    return { downgrade, changedKeys };
  }

  private initializeLocalSecret(): string {
    // 1. Check environment variable first
    if (process.env.AUTOTASK_LOCAL_SECRET && process.env.AUTOTASK_LOCAL_SECRET.trim().length >= 16) {
      return process.env.AUTOTASK_LOCAL_SECRET.trim();
    }
    if (process.env.AUTOTASK_API_TOKEN && process.env.AUTOTASK_API_TOKEN.trim().length >= 16) {
      return process.env.AUTOTASK_API_TOKEN.trim();
    }

    // 2. Read from disk if already generated
    try {
      if (fs.existsSync(this.tokenPath)) {
        const stored = fs.readFileSync(this.tokenPath, 'utf8').trim();
        if (stored.length >= 32) {
          return stored;
        }
      }
    } catch {
      // Ignore read errors and regenerate
    }

    // 3. Generate high-entropy per-installation token
    const generated = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(this.tokenPath, generated, { mode: 0o600, encoding: 'utf8' });
    } catch (err) {
      console.warn('[LocalAuth] Note: Could not write token file to disk, retaining in-memory.');
    }

    return generated;
  }

  public getSecret(): string {
    return this.localSecret;
  }

  /**
   * Validate a provided token against the active local installation secret
   */
  public validateToken(candidate?: string): boolean {
    if (!candidate || typeof candidate !== 'string') return false;
    const clean = candidate.trim().replace(/^Bearer\s+/i, '');
    if (!clean) return false;

    try {
      const bufA = Buffer.from(clean, 'utf8');
      const bufB = Buffer.from(this.localSecret, 'utf8');
      if (bufA.length !== bufB.length) return false;
      return crypto.timingSafeEqual(bufA, bufB);
    } catch {
      return false;
    }
  }

  /**
   * Generates a signed session token for local web client
   */
  public generateSessionToken(): string {
    const timestamp = Date.now().toString();
    const hmac = crypto.createHmac('sha256', this.sessionSigningKey);
    hmac.update(`${timestamp}:${this.localSecret}`);
    const signature = hmac.digest('hex');
    return `${timestamp}.${signature}`;
  }

  /**
   * Verifies a session token signature
   */
  public validateSessionToken(token?: string): boolean {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;

    const [timestamp, signature] = parts;
    const timeNum = parseInt(timestamp, 10);
    if (isNaN(timeNum)) return false;

    // Reject expired session tokens (> SESSION_TTL_MS, 24 hours)
    if (Date.now() - timeNum > SESSION_TTL_MS) return false;

    try {
      const hmac = crypto.createHmac('sha256', this.sessionSigningKey);
      hmac.update(`${timestamp}:${this.localSecret}`);
      const expected = hmac.digest('hex');

      const bufA = Buffer.from(signature, 'utf8');
      const bufB = Buffer.from(expected, 'utf8');
      if (bufA.length !== bufB.length) return false;
      return crypto.timingSafeEqual(bufA, bufB);
    } catch {
      return false;
    }
  }

  /**
   * Determines if the incoming connection is loopback / localhost.
   *
   * Trust derives ONLY from the actual socket remote address. Forwarding
   * headers such as X-Forwarded-For are never consulted: a client must not
   * be able to claim loopback status by sending a spoofed header.
   */
  public isLoopback(req: Request | IncomingMessage): boolean {
    const ip = req.socket?.remoteAddress || (req as any).ip || '';
    const cleanIp = ip.replace(/^::ffff:/, '');
    return (
      cleanIp === '127.0.0.1' ||
      cleanIp === '::1' ||
      cleanIp === 'localhost' ||
      cleanIp === ''
    );
  }

  /**
   * Express middleware to verify authentication on mutating routes
   */
  public authMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    // 1. Allow health check and static assets without auth
    if (req.path === '/api/health' || req.path === '/health' || !req.path.startsWith('/api')) {
      return next();
    }

    // 2. Check for Token in headers
    const headerToken = req.headers['x-autotask-token'] as string;
    const authHeader = req.headers['authorization'] as string;
    const customBearer = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;

    if (this.validateToken(headerToken) || this.validateToken(customBearer)) {
      return next();
    }

    // 3. Check for session token in cookies or custom session header
    const cookieHeader = req.headers.cookie || '';
    const sessionMatch = cookieHeader.match(/autotask_session=([a-zA-Z0-9_.-]+)/);
    const sessionCookie = sessionMatch ? sessionMatch[1] : undefined;
    const sessionHeader = req.headers['x-autotask-session'] as string;

    if (this.validateSessionToken(sessionCookie) || this.validateSessionToken(sessionHeader)) {
      return next();
    }

    // 4. In development/local desktop loopback environment:
    // If request originates locally from loopback host, permit read/write and auto-issue session
    if (this.isLoopback(req)) {
      return next();
    }

    // 5. Reject external / unauthorized requests (metadata-only audit)
    this.auditSink({
      event: 'AUTH_REJECTED',
      path: req.path,
      method: req.method,
      reason: 'UNAUTHORIZED_LOCAL_ACCESS',
    });
    res.status(401).json({
      error: 'UNAUTHORIZED_LOCAL_ACCESS',
      detail: 'AutoTask AI local desktop server requires a valid local token (x-autotask-token) or loopback authorization.',
    });
  };

  /**
   * Verify WebSocket handshake authorization
   */
  public verifyWebSocketConnection(req: IncomingMessage): boolean {
    // Same Origin/Host policy as HTTP: cross-origin WebSocket attempts
    // are rejected before any authentication is evaluated.
    if (!this.verifyRequestOrigin(req).allowed) {
      return false;
    }

    const url = new URL(req.url || '', 'http://127.0.0.1');
    const queryToken = url.searchParams.get('token');

    if (this.validateToken(queryToken || undefined)) {
      return true;
    }

    const cookieHeader = req.headers.cookie || '';
    const sessionMatch = cookieHeader.match(/autotask_session=([a-zA-Z0-9_.-]+)/);
    if (sessionMatch && this.validateSessionToken(sessionMatch[1])) {
      return true;
    }

    if (this.isLoopback(req)) {
      return true;
    }

    return false;
  }
}

export const localAuth = LocalAuthManager.getInstance();
