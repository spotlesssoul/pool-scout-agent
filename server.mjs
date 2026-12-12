// Pool Scout Agent server: agent console UI + JSON tool API. Zero deps.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoutScan, askAgent, investigate, MINT_RE } from './lib/agent.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* keyless mode */ }
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };

function sendJson(res, status, body) {
  res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export const TOOLS = [
  { name: 'scout_scan', description: 'Autonomously scan the newest Solana pools and return a ranked due-diligence report (watchlist / monitor / avoid) with evidence and tool trace.', endpoint: 'GET /api/scan' },
  { name: 'investigate_token', description: 'Due-diligence check of one Solana mint: CoinGecko identity/context + GeckoTerminal DEX data, 11-signal market-structure score, verdict and reasons.', endpoint: 'GET /api/investigate?address=<mint>' },
  { name: 'ask_agent', description: 'Natural-language ask: token name, mint address, or “scan”. Answers are grounded in live CoinGecko/GeckoTerminal data with a tool trace.', endpoint: 'GET /api/ask?q=<question>' },
];

export default async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, service: 'pool-scout-agent' });
    if (url.pathname === '/api/tools') return sendJson(res, 200, { agent: 'pool-scout', tools: TOOLS });
    if (url.pathname === '/api/scan') {
      const limit = Math.min(10, Math.max(1, Number(url.searchParams.get('limit') || 4)));
      return sendJson(res, 200, await scoutScan({ limit }));
    }
    if (url.pathname === '/api/investigate') {
      const address = url.searchParams.get('address') || '';
      if (!MINT_RE.test(address)) return sendJson(res, 400, { error: 'That does not look like a Solana token address (32–44 base58 characters).' });
      const trace = [];
      const result = await investigate(address, trace);
      return sendJson(res, 200, { ...result, trace });
    }
    if (url.pathname === '/api/ask') {
      return sendJson(res, 200, await askAgent(url.searchParams.get('q') || ''));
    }
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown API route.' });

    const rel = url.pathname === '/' ? 'public/index.html' : `public${url.pathname}`;
    const filePath = normalize(join(ROOT, rel));
    if (!filePath.startsWith(join(ROOT, 'public'))) { res.writeHead(403); return res.end('Forbidden'); }
    const body = await readFile(filePath);
    res.writeHead(200, {
      ...HEADERS,
      'content-security-policy': "default-src 'self'; img-src 'self' https:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'",
      'content-type': MIME[extname(filePath)] || 'application/octet-stream',
    });
    return res.end(body);
  } catch (err) {
    if (url.pathname.startsWith('/api/')) {
      const status = err.status === 404 ? 404 : 502;
      return sendJson(res, status, { error: status === 404 ? 'Not found on Solana data sources.' : 'Market data is temporarily unavailable. Please retry in a minute.' });
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Not found');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  createServer(handler).listen(PORT, HOST, () => console.log(`Pool Scout Agent on http://${HOST}:${PORT}`));
}
