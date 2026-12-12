// Pool Scout Agent: an autonomous due-diligence agent for new Solana pools.
//
// The agent does real work with live data: it scans newly created Solana
// pools, enriches each candidate through tool calls (CoinGecko API for coin
// identity/context, GeckoTerminal for DEX-level detail), scores market
// structure, and issues a grounded verdict — watchlist, monitor, or avoid —
// with the evidence and a full tool-call trace. It never trades and never
// invents data: unknown signals stay unknown and cap the grade.
//
// Decision logic is deterministic and auditable (no LLM in the loop), so
// every answer can be traced to the exact data fetched, and when.
import { scoreToken } from './risk.mjs';
import {
  getNewPools, getToken, getTokenPools, getPoolInfo,
  getCoinGeckoCoin, searchCoins, getSolanaMintForCoin,
} from './upstream.mjs';

export const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function traceStep(trace, tool, detail, startedAt) {
  trace.push({ tool, detail, ms: Math.max(0, Date.now() - startedAt) });
}

/** Agent verdict from a scored token. Pure and unit-tested. */
export function verdictFor(risk) {
  const honeypot = risk.signals.find((s) => s.id === 'honeypot');
  if (honeypot?.status === 'bad') {
    return { action: 'avoid', label: 'Avoid — honeypot flagged' };
  }
  if (risk.score >= 55 && risk.confidence.score >= 50) {
    return { action: 'watchlist', label: 'Watchlist — structure is comparatively sound' };
  }
  if (risk.score < 40) {
    return { action: 'avoid', label: 'Avoid — weak market structure' };
  }
  return { action: 'monitor', label: 'Monitor — not enough evidence yet' };
}

/** Top grounded reasons: biggest deductions first, then strongest passes. */
export function reasonsFor(risk, limit = 4) {
  const bad = risk.signals
    .filter((s) => s.deduction > 0)
    .sort((a, b) => b.deduction - a.deduction)
    .map((s) => ({ kind: s.status === 'unknown' ? 'unknown' : 'risk', text: `${s.label}: ${s.detail}` }));
  const good = risk.signals
    .filter((s) => s.status === 'good')
    .map((s) => ({ kind: 'pass', text: `${s.label}: ${s.detail}` }));
  return [...bad.slice(0, 3), ...good.slice(0, Math.max(0, limit - Math.min(3, bad.length)))];
}

/** Full due-diligence check of one mint, with tool trace. */
export async function investigate(address, trace = [], { litePool = null } = {}) {
  let t = Date.now();
  // Lite mode (scout scans): reuse the candidate pool from new_pools instead
  // of fetching the token's full pool list — halves upstream calls so an
  // 8-candidate scan stays inside free-tier rate limits.
  const [token, pools] = litePool
    ? [await getToken(address), [{ ...litePool, baseTokenAddress: address }]]
    : await Promise.all([getToken(address), getTokenPools(address)]);
  traceStep(trace, 'geckoterminal.token+pools', `${token.symbol || address} · ${pools.length} pools`, t);

  const basePools = pools.filter((p) => p.baseTokenAddress === address);
  let marketPools = (basePools.length ? basePools : pools).filter((p) => p.reserveUsd !== null);
  if (token.totalReserveUsd) {
    const credible = marketPools.filter((p) => p.reserveUsd <= token.totalReserveUsd * 1.05);
    if (credible.length) marketPools = credible;
  }
  const largest = marketPools[0] || null;
  const poolReserveTotal = marketPools.reduce((s, p) => s + (p.reserveUsd || 0), 0);
  const totalReserveUsd = token.totalReserveUsd ?? (poolReserveTotal || null);
  const biggestReserve = marketPools.reduce((m, p) => Math.max(m, p.reserveUsd || 0), 0);
  const concentrationBase = Math.max(totalReserveUsd || 0, poolReserveTotal);
  const largestPoolSharePct = marketPools.length && concentrationBase > 0
    ? Math.min(100, (biggestReserve / concentrationBase) * 100) : null;
  const created = marketPools.map((p) => (p.createdAt ? Date.parse(p.createdAt) : NaN)).filter(Number.isFinite);
  const ageDays = created.length ? (Date.now() - Math.min(...created)) / 86400000 : null;

  t = Date.now();
  const [info, coin] = await Promise.all([
    largest ? getPoolInfo(largest.address, address) : Promise.resolve(null),
    getCoinGeckoCoin(token.coingeckoCoinId),
  ]);
  traceStep(trace, 'geckoterminal.pool_info',
    info ? `holders ${info.holdersCount ?? 'unknown'} · honeypot ${info.isHoneypot ?? 'unknown'}` : 'no pool info', t);
  traceStep(trace, 'coingecko.coin',
    coin ? `${coin.name} · rank ${coin.marketCapRank ?? 'unranked'}` : 'not listed on CoinGecko', t);

  const turnoverH24 = token.volumeH24Usd !== null && totalReserveUsd
    ? token.volumeH24Usd / totalReserveUsd : null;
  const risk = scoreToken({
    isHoneypot: info?.isHoneypot ?? null,
    totalReserveUsd,
    largestPoolSharePct,
    ageDays,
    holdersCount: info?.holdersCount ?? null,
    developerHoldingPct: info?.developerHoldingPct ?? null,
    turnoverH24,
    buysH24: largest?.buysH24 ?? null,
    sellsH24: largest?.sellsH24 ?? null,
    priceChangeH1Pct: largest?.priceChangeH1Pct ?? null,
    priceChangeH24Pct: largest?.priceChangeH24Pct ?? null,
    fdvUsd: token.fdvUsd,
    marketCapUsd: token.marketCapUsd,
    gtScore: info?.gtScore ?? null,
  });
  traceStep(trace, 'agent.score', `${risk.score}/100 grade ${risk.grade} · confidence ${risk.confidence.label} ${risk.confidence.score}%`, Date.now());

  return {
    address, token, coin, info, ageDays, totalReserveUsd,
    poolCount: marketPools.length, risk,
    verdict: verdictFor(risk), reasons: reasonsFor(risk),
  };
}

/**
 * Autonomous scout run: fetch the newest Solana pools, investigate the most
 * liquid candidates, and return a ranked due-diligence report.
 */
let scanCache = null; // {at, limit, report} — free-tier rate limits make
// re-scanning on every click wasteful; a 5-minute-old report is labelled
// with its real finish time in the UI.
export async function scoutScan({ limit = 4 } = {}) {
  if (scanCache && scanCache.limit >= limit && Date.now() - scanCache.at < 300000) {
    return { ...scanCache.report, cached: true };
  }
  const trace = [];
  const startedAt = new Date().toISOString();
  let t = Date.now();
  const pools = await getNewPools(1);
  traceStep(trace, 'geckoterminal.new_pools', `${pools.length} newest Solana pools`, t);

  // Candidate selection: distinct base tokens, most reserve first — the
  // agent spends its investigation budget where real money already is.
  const seen = new Set();
  const candidates = pools
    .filter((p) => p.baseTokenAddress && !seen.has(p.baseTokenAddress) && seen.add(p.baseTokenAddress))
    .sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0))
    .slice(0, Math.max(limit, 12)); // walk further if rate limits drop some
  traceStep(trace, 'agent.select', `${candidates.length} candidates by reserve`, Date.now());

  const results = [];
  for (const [i, c] of candidates.entries()) {
    if (results.length >= limit) break;
    if (i) await new Promise((r) => setTimeout(r, 2500)); // respect free-tier rate limits
    try {
      const r = await investigate(c.baseTokenAddress, trace, { litePool: c });
      results.push({ ...r, poolName: c.name, poolCreatedAt: c.createdAt, dexId: c.dexId });
    } catch (err) {
      traceStep(trace, 'agent.skip', `${c.name || c.baseTokenAddress}: ${err.message}`, Date.now());
    }
  }
  results.sort((a, b) => b.risk.score - a.risk.score);
  const summary = {
    scannedPools: pools.length,
    investigated: results.length,
    watchlist: results.filter((r) => r.verdict.action === 'watchlist').length,
    monitor: results.filter((r) => r.verdict.action === 'monitor').length,
    avoid: results.filter((r) => r.verdict.action === 'avoid').length,
  };
  traceStep(trace, 'agent.report',
    `${summary.watchlist} watchlist · ${summary.monitor} monitor · ${summary.avoid} avoid`, Date.now());
  const report = { startedAt, finishedAt: new Date().toISOString(), summary, results, trace };
  if (results.length) scanCache = { at: Date.now(), limit, report };
  return report;
}

/** Natural-language ask: "is BONK safe?", a mint address, or "scan". */
export async function askAgent(question) {
  const trace = [];
  const q = (question || '').trim();
  if (!q) return { answer: 'Ask me about a token by name or mint address, or say “scan” and I will scout the newest Solana pools.', trace };
  if (/^(scan|scout|new pools?|what'?s new)\b/i.test(q)) {
    const report = await scoutScan({ limit: 6 });
    const top = report.results[0];
    return {
      answer: `Scout run complete: ${report.summary.investigated} new tokens investigated — `
        + `${report.summary.watchlist} watchlist, ${report.summary.monitor} monitor, ${report.summary.avoid} avoid. `
        + (top ? `Best structure: ${top.token.symbol || top.address} at ${top.risk.score}/100 (grade ${top.risk.grade}).` : 'No candidates could be investigated.'),
      report, trace: report.trace,
    };
  }
  const mintMatch = q.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  let address = mintMatch && MINT_RE.test(mintMatch[0]) ? mintMatch[0] : null;
  if (!address) {
    const name = q.replace(/^(is|check|what about|how is|tell me about)\s+/i, '')
      .replace(/\b(safe|risky|good|legit|a scam|token|coin)\b/gi, '').replace(/[?.!]/g, '').trim();
    if (name.length < 2) return { answer: 'Give me a token name or a Solana mint address and I will investigate it.', trace };
    const t = Date.now();
    const hits = await searchCoins(name);
    traceStep(trace, 'coingecko.search', `“${name}” → ${hits.length} matches`, t);
    if (!hits.length) return { answer: `CoinGecko has no coin matching “${name}”. Paste a Solana mint address instead.`, trace };
    address = await getSolanaMintForCoin(hits[0].id);
    traceStep(trace, 'coingecko.resolve_mint', address ? `${hits[0].name} → ${address}` : `${hits[0].name} has no Solana mint`, Date.now());
    if (!address) return { answer: `${hits[0].name} (${hits[0].symbol}) has no Solana mint on CoinGecko, so I cannot scout its Solana pools. Paste a mint address if you have one.`, trace };
  }
  const r = await investigate(address, trace);
  const answer = `${r.token.name || r.token.symbol || address}: ${r.risk.score}/100, grade ${r.risk.grade}, `
    + `confidence ${r.risk.confidence.label} (${r.risk.confidence.score}%). Verdict: ${r.verdict.label}. `
    + r.reasons.map((x) => x.text).join(' ');
  return { answer, result: r, trace };
}
