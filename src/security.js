// Browser-side protection (OWASP A02 Security Misconfiguration): what a page may load and who may frame it.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const GOOGLE = 'https://accounts.google.com/gsi/';

// The exported web pages contain small inline scripts. Allow exactly those, by hash, and no others.
export function inlineScriptHashes(dir) {
  if (!dir || !existsSync(dir)) return [];
  const hashes = new Set();
  for (const file of readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.html'))) {
    for (const [, code] of readFileSync(join(dir, file), 'utf8').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      if (code) hashes.add(`'sha256-${createHash('sha256').update(code).digest('base64')}'`);
    }
  }
  return [...hashes];
}

export function securityHeaders({ webDir, production }) {
  const headers = {
    'Content-Security-Policy': [
      "default-src 'self'",
      ["script-src 'self'", `${GOOGLE}client`, ...inlineScriptHashes(webDir)].join(' '),
      `style-src 'self' 'unsafe-inline' ${GOOGLE}style`,
      `connect-src 'self' ${GOOGLE}`,
      `frame-src ${GOOGLE}`,
      "img-src 'self' data:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'"
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    // Google Sign-In needs this looser value on http://localhost.
    'Referrer-Policy': production ? 'strict-origin-when-cross-origin' : 'no-referrer-when-downgrade',
    ...(production && { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' })
  };
  return (req, res, next) => {
    res.set(headers);
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    next();
  };
}
