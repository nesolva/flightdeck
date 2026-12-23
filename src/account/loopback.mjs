// Where the browser comes back to after signing in: a listener on this computer alone, for one sign-in, on a port of its own
// and gone when it ends (RFC 8252). It is not the app's server, which answers no other site.
import http from 'node:http';

const HOST = '127.0.0.1';
const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
};
const escaped = (value) => value.replace(/[&<>"]/g, (each) => `&#${each.charCodeAt(0)};`);
const pageOf = ({ language, title, text }) => `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Flightdeck</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;padding:24px}h1{font-size:22px;margin:0}p{margin:8px 0 0;opacity:.7}</style>
<h1>${escaped(title)}</h1><p>${escaped(text)}</p></html>`;

// `finish(query)`: what the browser brought, once and only with this sign-in's `state`; resolves to the page to show.
export async function listenOnce({ state, finish }) {
  let used = false;
  let port = null;
  const server = http.createServer(async (req, res) => {
    const answer = (status, body = '') => {
      res.writeHead(status, { ...HEADERS, Connection: 'close' });
      res.end(body);
    };
    const url = req.url.startsWith('/callback?') ? new URL(req.url, `http://${HOST}`) : null;
    // Anyone on this computer can call it. Without the state it is not the browser that was sent, and the sign-in goes on.
    if (req.method !== 'GET' || req.headers.host !== `${HOST}:${port}` || used || url?.searchParams.get('state') !== state) return answer(404);
    used = true;
    try {
      answer(200, pageOf(await finish(Object.fromEntries(url.searchParams))));
    } catch {
      answer(500);
    }
    return undefined;
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: HOST, port: 0, exclusive: true }, resolve);
  });
  server.on('error', () => {});
  ({ port } = server.address());
  return {
    redirect: `http://${HOST}:${port}/callback`,
    // What is being answered ends first.
    close: () => server.close(),
  };
}
