// Upstream data: CoinGecko API (core) + GeckoTerminal (CoinGecko's DEX
// data product) for Solana pool-level detail CoinGecko does not expose.
// Free tiers only. The optional CoinGecko key stays server-side in .env.

const GT_BASE = 'https://api.geckoterminal.com/api/v2';
// Resolved per call, not at import time, so a key loaded from .env after
// module import is still honoured.
const cgBase = () => process.env.COINGECKO_API_KEY
  ? 'https://pro-api.coingecko.com/api/v3'
  : 'https://api.coingecko.com/api/v3';

const cache = new Map();
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

async function fetchJson(url, { headers = {}, ttlMs = 60000 } = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    let res = await fetch(url, {
      headers: { accept: 'application/json', ...headers },
      signal: ctrl.signal,
    });
    // Free-tier upstreams rate-limit bursts; one backed-off retry keeps an
    // autonomous scan reliable instead of dropping candidates silently.
    for (let attempt = 0; attempt < 2 && (res.status === 429 || res.status >= 502); attempt++) {
      await new Promise((r) => setTimeout(r, 3000 + attempt * 3000));
      res = await fetch(url, {
        headers: { accept: 'application/json', ...headers },
        signal: ctrl.signal,
      });
    }
    if (!res.ok) {
      const err = new Error(`upstream HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    cache.set(url, { at: Date.now(), data });
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function cgHeaders() {
  return process.env.COINGECKO_API_KEY
    ? { 'x-cg-pro-api-key': process.env.COINGECKO_API_KEY }
    : {};
}

export async function getToken(address) {
  const json = await fetchJson(`${GT_BASE}/networks/solana/tokens/${address}`);
  const a = json.data?.attributes || {};
  return {
    address: a.address || address,
    name: a.name || null,
    symbol: a.symbol || null,
    imageUrl: a.image_url || null,
    priceUsd: num(a.price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    totalReserveUsd: num(a.total_reserve_in_usd),
    volumeH24Usd: num(a.volume_usd?.h24),
    coingeckoCoinId: a.coingecko_coin_id || null,
  };
}

export async function getTokenPools(address) {
  // Sort by 24h volume: the default order surfaces inflated-reserve scam
  // pools (e.g. fake "MONERO / USDC" pools with billions in fake reserve)
  // ahead of the real market, which would poison flow/volatility/pool list.
  const json = await fetchJson(
    `${GT_BASE}/networks/solana/tokens/${address}/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc`,
  );
  return (json.data || []).map((raw) => {
    const a = raw.attributes || {};
    const rel = (name) => raw.relationships?.[name]?.data?.id?.replace(/^solana_/, '') || null;
    return {
      address: a.address || raw.id?.replace(/^solana_/, ''),
      name: a.name || null,
      dexId: raw.relationships?.dex?.data?.id || null,
      baseTokenAddress: rel('base_token'),
      quoteTokenAddress: rel('quote_token'),
      createdAt: a.pool_created_at || null,
      reserveUsd: num(a.reserve_in_usd),
      volumeH24Usd: num(a.volume_usd?.h24),
      priceChangeH1Pct: num(a.price_change_percentage?.h1),
      priceChangeH24Pct: num(a.price_change_percentage?.h24),
      buysH24: a.transactions?.h24?.buys ?? null,
      sellsH24: a.transactions?.h24?.sells ?? null,
      lockedLiquidityPct: num(a.locked_liquidity_percentage),
    };
  });
}

export async function getPoolInfo(poolAddress, tokenAddress) {
  try {
    const json = await fetchJson(`${GT_BASE}/networks/solana/pools/${poolAddress}/info`);
    const tokens = json.data || [];
    const match = tokens.find((t) => t.attributes?.address === tokenAddress) || tokens[0];
    if (!match) return null;
    const a = match.attributes || {};
    return {
      gtScore: num(a.gt_score),
      gtVerified: a.gt_verified ?? null,
      // GeckoTerminal reports "unknown" (string) when it cannot tell.
      // Normalize to null so downstream treats it as unknown, never safe.
      isHoneypot: a.is_honeypot === true ? true : a.is_honeypot === false ? false : null,
      holdersCount: num(a.holders?.count),
      developerHoldingPct: num(a.developer_holding_percentage),
      categories: a.categories || [],
    };
  } catch {
    return null; // labelled unknown downstream, never treated as safe
  }
}

/** CoinGecko coin detail for listed tokens: identity, links, market context. */
export async function getCoinGeckoCoin(coinId) {
  if (!coinId) return null;
  try {
    const json = await fetchJson(
      `${cgBase()}/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false`,
      { headers: cgHeaders(), ttlMs: 300000 },
    );
    return {
      id: json.id,
      name: json.name,
      symbol: json.symbol?.toUpperCase() || null,
      categories: json.categories || [],
      homepage: json.links?.homepage?.find(Boolean) || null,
      marketCapRank: json.market_cap_rank ?? null,
      athChangePct: num(json.market_data?.ath_change_percentage?.usd),
      priceChange7dPct: num(json.market_data?.price_change_percentage_7d),
      priceChange30dPct: num(json.market_data?.price_change_percentage_30d),
    };
  } catch {
    return null;
  }
}

/** CoinGecko search so consumers can type a name, not only a mint address. */
export async function searchCoins(query) {
  const json = await fetchJson(
    `${cgBase()}/search?query=${encodeURIComponent(query)}`,
    { headers: cgHeaders(), ttlMs: 120000 },
  );
  return (json.coins || []).slice(0, 8).map((c) => ({
    id: c.id,
    name: c.name,
    symbol: c.symbol,
    marketCapRank: c.market_cap_rank ?? null,
    thumb: c.thumb || null,
  }));
}

/** Resolve a CoinGecko coin id to its Solana mint, when it has one. */
export async function getSolanaMintForCoin(coinId) {
  const json = await fetchJson(
    `${cgBase()}/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
    { headers: cgHeaders(), ttlMs: 300000 },
  );
  return json.platforms?.solana || null;
}

/** Newest Solana pools — the scout's hunting ground. */
export async function getNewPools(page = 1) {
  const json = await fetchJson(
    `${GT_BASE}/networks/solana/new_pools?include=base_token,quote_token,dex&page=${page}`,
    { ttlMs: 30000 },
  );
  return (json.data || []).map((raw) => {
    const a = raw.attributes || {};
    const rel = (name) => raw.relationships?.[name]?.data?.id?.replace(/^solana_/, '') || null;
    return {
      address: a.address || raw.id?.replace(/^solana_/, ''),
      name: a.name || null,
      dexId: raw.relationships?.dex?.data?.id || null,
      baseTokenAddress: rel('base_token'),
      quoteTokenAddress: rel('quote_token'),
      createdAt: a.pool_created_at || null,
      reserveUsd: num(a.reserve_in_usd),
      volumeH24Usd: num(a.volume_usd?.h24),
      priceChangeH1Pct: num(a.price_change_percentage?.h1),
      priceChangeH24Pct: num(a.price_change_percentage?.h24),
      buysH24: a.transactions?.h24?.buys ?? null,
      sellsH24: a.transactions?.h24?.sells ?? null,
    };
  });
}
