// The server's security boundary. Closing a task deletes files through this server, so nothing reaches it unchecked.
// One check, before any routing and before any body is read.
import { timingSafeEqual } from 'node:crypto';

export const TOKEN_HEADER = 'x-flightdeck-token';
const SAFE_METHODS = new Set(['GET', 'HEAD']);

// Sent on every answer, refusals included. Never a CORS header. No framing: clicks inside a framed app would carry
// the right Origin and token. The frames inside the app are its plugins and its page results (files.mjs), which keep
// `frame-src 'self'`: a frame cannot take itself, and what it knows, to another address. Inline styles are allowed (the flap element needs them); scripts only from here.
export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; frame-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

function sameToken(given, token) {
  if (typeof given !== 'string' || !token) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  // `timingSafeEqual` throws on different lengths.
  return a.length === b.length && timingSafeEqual(a, b);
}

// Why a request is refused, or null. `headers` are Node's, with lower-case names.
export function refusal({ method, url, headers }, { port, token }) {
  const host = headers.host;
  // An exact list: a rebound DNS name reaches 127.0.0.1 but still says its own name here.
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return 'host';
  // Origin-form only: `GET http://elsewhere/ HTTP/1.1` names another host in its target.
  if (!url.startsWith('/') || url.startsWith('//')) return 'target';
  // Defence in depth for the read API: browsers say when another site (another localhost port too) is asking.
  const site = headers['sec-fetch-site'];
  if (/^\/(?:api|files|frame)\//.test(url) && site !== undefined && site !== 'same-origin' && site !== 'none') return 'site';
  // Everything but a read changes something, OPTIONS and unknown methods included.
  if (SAFE_METHODS.has(method)) return null;
  if (headers.origin !== `http://${host}`) return 'origin';
  // From the header only: a token in a query string is ignored.
  return sameToken(headers[TOKEN_HEADER], token) ? null : 'token';
}
