/**
 * AutoTask AI - Local HTTP Hardening Utilities (side-effect free)
 *
 * Minimal security headers and bind-address validation for the
 * localhost desktop service. No imports with side effects, so this
 * module is safe to unit test directly.
 */

import { Request, Response, NextFunction } from 'express';

// Firebase Authentication (Google popup/iframe flow) requires these
// allowances; without them sign-in fails with auth/internal-error because
// the SDK cannot load its helper scripts or handler iframe. Everything
// else stays locked to 'self'/none.
const FIREBASE_AUTH_CSP =
  "script-src 'self' https://apis.google.com https://www.gstatic.com; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' data: https://fonts.gstatic.com; " +
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; ";

const PRODUCTION_CSP =
  "default-src 'self'; " + FIREBASE_AUTH_CSP +
  "img-src 'self' data: blob: https://*.googleusercontent.com; " +
  "connect-src 'self' ws: wss: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/**
 * Minimal security headers. The strict Content-Security-Policy applies in
 * production builds only so Vite dev-mode refresh preambles keep working.
 */
export function securityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Content-Security-Policy', PRODUCTION_CSP);
  }
  next();
}

/**
 * True only for loopback bind addresses. Used to refuse production
 * startup on externally reachable interfaces.
 */
export function isLoopbackBindAddress(host: unknown): boolean {
  if (typeof host !== 'string') {
    return false;
  }
  const lower = host.trim().toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
}
