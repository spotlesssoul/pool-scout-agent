# Pool Scout Agent

**An autonomous due-diligence agent for newly launched Solana pools.**

Built for the Superteam Earn **Long Tail hackathon — AI Agents** track.
Pool Scout scans the newest Solana pools, investigates the most promising
candidates with live market data, and files a ranked report — **watchlist**,
**monitor**, or **avoid** — with the evidence and a full tool-call trace.
You can also ask it about any token in plain language. It never trades.

**Live demo:** https://pool-scout-agent.vercel.app

## What the agent does

1. **Scout** — fetches the newest Solana pools (GeckoTerminal `new_pools`),
   deduplicates by base token, and spends its investigation budget on the
   candidates with the most real reserve.
2. **Investigate** — per candidate, tool calls fetch token/pool data,
   pool info (holders, developer holding, honeypot flag, trust score), and
   CoinGecko coin identity/context when listed.
3. **Decide** — an 11-signal market-structure score (liquidity depth and
   concentration, age, holders, developer holding, turnover, buy/sell
   balance, price stability, FDV overhang, honeypot status, trust score)
   plus a separate data-confidence score produce a verdict:
   watchlist (score ≥ 55 and confidence ≥ 50), avoid (score < 40 or
   honeypot flagged), otherwise monitor.
4. **Report** — ranked results with grounded reasons and the exact
   tool-call trace (tool, detail, latency), so every answer is auditable.

Decision logic is deterministic — no LLM in the loop — so answers are
reproducible from the fetched data. Unknown data stays unknown, costs
points, and caps the grade below A; it is never treated as safe. Scores are
market-structure risk scores at fetch time, not safety or investment scores.

## How CoinGecko API is used

CoinGecko is core to the agent's identity and context layer:

- `/search` — resolves natural-language asks ("is BONK safe?") to coins.
- `/coins/{id}` — coin identity, market-cap rank, categories, homepage,
  price-change context, and resolving a coin to its Solana mint address
  (`platforms.solana`) so the agent can scout the right pools.
- GeckoTerminal (CoinGecko's DEX data product) supplies Solana pool-level
  detail CoinGecko does not expose: new pools, reserves, transactions,
  holders, honeypot flag, developer holding.

Attribution is shown in the UI wherever data appears. The optional
CoinGecko key stays server-side (`.env` / host dashboard); the agent works
keyless on free tiers, with caching, pacing, and one backed-off retry to
stay inside free-tier rate limits. Scan reports are cached for 5 minutes
and labelled with their real finish time.

## How Solana is used

The agent works entirely on Solana market structure: newly created Solana
DEX pools, their reserves, age, holder base, and flow. No wallet connection
or signing is required, and the agent never moves funds — autonomy here is
research and reporting, by design.

## Run it

Requires Node.js ≥ 18. Zero dependencies, no build step.

```bash
cp .env.example .env   # optional; keyless works
npm start              # http://127.0.0.1:3000
npm test               # 6 unit tests (verdicts, reasons, grade cap)
```

Set `HOST=0.0.0.0` and `PORT` for a hosted demo (Vercel serverless entries
in `api/`, or any Node host).

## Agent tool API (for other agents)

- `GET /api/tools` — tool manifest
- `GET /api/scan?limit=6` — autonomous scout report with trace
- `GET /api/investigate?address=<mint>` — single-token due diligence
- `GET /api/ask?q=<question>` — natural-language ask ("scan", name, mint)
- `GET /api/health`

## What existed before / what was built for this track

New project built during the hackathon (Dec 2026) for the AI Agents track.
Reused, with disclosure: generic CoinGecko/GeckoTerminal client patterns and
the market-structure scoring module from my Consumer Apps entry
(PreSwap Shield) — different product: that is a manual consumer checker,
this is an autonomous scouting/reporting agent with candidate selection,
verdict policy, natural-language asks, a tool API, and an audit trace,
all new here.

## Limitations

- Market-structure signals only: mint/freeze authority, transfer taxes,
  proxy upgradeability, and LP-lock verification are not checked.
- Free-tier rate limits can drop candidates from a scan; dropped candidates
  appear as `agent.skip` in the trace rather than being silently omitted.
- A watchlist verdict means comparatively sound structure at fetch time,
  not that a token is safe or a good investment.

MIT license. Not financial advice.
