import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getDatabasePaths } from './db';

let cachedSecret: string | null = null;

/**
 * Secret used to sign admin sessions, order links and vault access. SESSION_SECRET wins.
 * Without it, a random secret is created once and kept next to the database, so links that
 * were already emailed to customers survive a restart.
 */
export function getSigningSecret(): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv) return fromEnv;
  if (cachedSecret) return cachedSecret;
  const file = path.join(getDatabasePaths().dataDir, '.session-secret');
  try {
    cachedSecret = fs.readFileSync(file, 'utf8').trim();
  } catch {
    cachedSecret = '';
  }
  if (!cachedSecret || cachedSecret.length < 32) {
    cachedSecret = crypto.randomBytes(48).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cachedSecret, { mode: 0o600 });
  }
  return cachedSecret;
}

export function signValue(scope: string, payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(`${scope}:${encoded}`).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyValue<T extends { exp?: number }>(scope: string, token: string): T | null {
  const [encoded, sig, extra] = String(token || '').split('.');
  if (!encoded || !sig || extra !== undefined) return null;
  const expected = crypto.createHmac('sha256', getSigningSecret()).update(`${scope}:${encoded}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    return typeof payload.exp === 'number' && payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

/** Fixed-window limiter held in memory. The store runs as one process because SQLite does. */
export function rateLimit(options: { name: string; windowMs: number; max: number; message?: string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    const key = req.ip || 'unknown';
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > options.max) {
      const seconds = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(seconds));
      res.status(429).json({
        error: options.message || `Too many attempts. Try again in ${Math.max(1, Math.ceil(seconds / 60))} min.`,
        code: 'rate_limited',
      });
      return;
    }
    next();
  };
}

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), browsing-topics=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups'); // PayPal opens a popup
  if ((process.env.APP_URL || '').startsWith('https://')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Vite's dev client needs inline scripts, so the policy applies to the built site only.
  const cspMode = (process.env.CSP_MODE || 'enforce').toLowerCase();
  if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== undefined && cspMode !== 'off') {
    // PayPal's SDK adds a few inline scripts. It signs them with the nonce the page hands over.
    const nonce = crypto.randomBytes(16).toString('base64');
    res.locals.cspNonce = nonce;
    const ancestors = process.env.FRAME_ANCESTORS?.trim() || "'self'";
    res.setHeader(
      cspMode === 'report-only' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
      [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}' https://www.paypal.com https://*.paypal.com https://*.paypalobjects.com`,
        "style-src 'self' 'unsafe-inline' https://*.paypal.com https://*.paypalobjects.com",
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob:",
        "font-src 'self' data: https://*.paypalobjects.com",
        "connect-src 'self' https://*.paypal.com https://*.paypalobjects.com",
        "frame-src 'self' https://*.paypal.com",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self' https://*.paypal.com",
        `frame-ancestors ${ancestors}`,
      ].join('; '),
    );
  }
  if (req.path.startsWith('/api/')) res.setHeader('X-Robots-Tag', 'noindex');
  next();
}

export function isLoopbackRequest(req: Request): boolean {
  const addr = req.socket.remoteAddress || '';
  const local = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  return local && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && !req.headers.forwarded;
}

let setupCode: string | null = null;

/** One-time code shown in the server log so a stranger cannot claim a freshly deployed admin. */
export function getSetupCode(): string {
  if (!setupCode) setupCode = crypto.randomBytes(6).toString('hex');
  return setupCode;
}
