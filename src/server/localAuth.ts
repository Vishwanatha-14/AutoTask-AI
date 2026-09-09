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

export class LocalAuthManager {
  private static instance: LocalAuthManager;
  private localSecret: string;
  private sessionSigningKey: string;
  private tokenPath: string;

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

    // Reject expired session tokens (> 7 days)
    if (Date.now() - timeNum > 7 * 86400000) return false;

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
   * Determines if incoming IP is loopback / localhost
   */
  public isLoopback(req: Request | IncomingMessage): boolean {
    const ip = req.socket?.remoteAddress || (req as any).ip || '';
    const cleanIp = ip.replace(/^::ffff:/, '');
    return (
      cleanIp === '127.0.0.1' ||
      cleanIp === '::1' ||
      cleanIp === 'localhost' ||
      cleanIp === '' ||
      // In containerized/proxy environments where loopback proxy is active
      req.headers['x-forwarded-for'] === '127.0.0.1'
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

    // 5. Reject external / unauthorized requests
    res.status(401).json({
      error: 'UNAUTHORIZED_LOCAL_ACCESS',
      detail: 'AutoTask AI local desktop server requires a valid local token (x-autotask-token) or loopback authorization.',
    });
  };

  /**
   * Verify WebSocket handshake authorization
   */
  public verifyWebSocketConnection(req: IncomingMessage): boolean {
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
