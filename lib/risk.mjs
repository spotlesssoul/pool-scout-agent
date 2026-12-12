// Pure, deterministic risk scoring for PreSwap Shield.
// Every deduction is explained; missing data is never treated as safe.

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

function signal(id, label, status, deduction, detail, value = null) {
  return { id, label, status, deduction, detail, value };
}

/**
 * Score a token from normalized market/pool data.
 * Input fields are all optional except pools; unknown fields add an
 * uncertainty deduction and are labelled "unknown", never "safe".
 */
export function scoreToken(input = {}) {
  const signals = [];
  let score = 100;

  const add = (item) => {
    signals.push(item);
    score -= item.deduction;
  };

  // 1. Honeypot flag is a hard stop.
  if (input.isHoneypot === true) {
    add(signal('honeypot', 'Honeypot check', 'critical', 70,
      'GeckoTerminal flags this token as a honeypot. Do not swap into it.'));
  } else if (input.isHoneypot === false) {
    add(signal('honeypot', 'Honeypot check', 'good', 0,
      'No honeypot flag reported by GeckoTerminal. This is one signal, not a guarantee.'));
  } else {
    add(signal('honeypot', 'Honeypot check', 'unknown', 6,
      'Honeypot status is not available for this token, so it cannot be cleared.'));
  }

  // 2. Total liquidity depth.
  const liquidity = input.totalReserveUsd;
  if (!finite(liquidity)) {
    add(signal('liquidity', 'Liquidity depth', 'unknown', 10,
      'Total liquidity could not be verified.'));
  } else if (liquidity < 1000) {
    add(signal('liquidity', 'Liquidity depth', 'critical', 35,
      'Under $1,000 of liquidity. Even a small swap can move the price violently, and exiting may be impossible.',
      liquidity));
  } else if (liquidity < 10000) {
    add(signal('liquidity', 'Liquidity depth', 'warning', 22,
      'Only $1k–$10k of liquidity. Slippage and rug risk are both high.', liquidity));
  } else if (liquidity < 50000) {
    add(signal('liquidity', 'Liquidity depth', 'warning', 12,
      '$10k–$50k of liquidity. Trade only in small size and expect slippage.', liquidity));
  } else if (liquidity < 250000) {
    add(signal('liquidity', 'Liquidity depth', 'ok', 5,
      '$50k–$250k of liquidity. Reasonable for small consumer swaps.', liquidity));
  } else {
    add(signal('liquidity', 'Liquidity depth', 'good', 0,
      'Over $250k of liquidity across tracked pools.', liquidity));
  }

  // 3. Liquidity concentration in the largest pool.
  const concentration = input.largestPoolSharePct;
  if (!finite(concentration)) {
    add(signal('concentration', 'Liquidity concentration', 'unknown', 4,
      'Pool concentration could not be measured.'));
  } else if (concentration >= 95) {
    add(signal('concentration', 'Liquidity concentration', 'warning', 10,
      'Almost all liquidity sits in one pool. If that pool is pulled, there is no exit.',
      concentration));
  } else if (concentration >= 80) {
    add(signal('concentration', 'Liquidity concentration', 'warning', 6,
      'Most liquidity sits in a single pool.', concentration));
  } else {
    add(signal('concentration', 'Liquidity concentration', 'good', 0,
      'Liquidity is spread across more than one pool.', concentration));
  }

  // 4. Token age (earliest tracked pool).
  const ageDays = input.ageDays;
  if (!finite(ageDays)) {
    add(signal('age', 'Token age', 'unknown', 5,
      'Launch date could not be verified from tracked pools.'));
  } else if (ageDays < 1) {
    add(signal('age', 'Token age', 'critical', 18,
      'Launched less than a day ago. Most launch rugs happen in this window.', ageDays));
  } else if (ageDays < 7) {
    add(signal('age', 'Token age', 'warning', 12,
      'Less than a week old. Survival is not yet demonstrated.', ageDays));
  } else if (ageDays < 30) {
    add(signal('age', 'Token age', 'warning', 6,
      'Less than a month old.', ageDays));
  } else {
    add(signal('age', 'Token age', 'good', 0,
      'Tracked pools are over a month old.', ageDays));
  }

  // 5. Holder count.
  const holders = input.holdersCount;
  if (!finite(holders)) {
    add(signal('holders', 'Holder base', 'unknown', 5,
      'Holder count is not available.'));
  } else if (holders < 100) {
    add(signal('holders', 'Holder base', 'critical', 14,
      'Fewer than 100 holders. A handful of wallets control this market.', holders));
  } else if (holders < 1000) {
    add(signal('holders', 'Holder base', 'warning', 8,
      'Under 1,000 holders.', holders));
  } else if (holders < 10000) {
    add(signal('holders', 'Holder base', 'ok', 3,
      '1k–10k holders.', holders));
  } else {
    add(signal('holders', 'Holder base', 'good', 0,
      'Over 10,000 holders.', holders));
  }

  // 6. Developer holding.
  const devPct = input.developerHoldingPct;
  if (!finite(devPct)) {
    add(signal('developer', 'Developer holding', 'unknown', 3,
      'Developer holding is not available, so dump risk from the developer wallet cannot be cleared.'));
  } else if (finite(devPct)) {
    if (devPct >= 20) {
      add(signal('developer', 'Developer holding', 'critical', 16,
        'The developer wallet holds a large share and could dump at any time.', devPct));
    } else if (devPct >= 10) {
      add(signal('developer', 'Developer holding', 'warning', 9,
        'Developer holding is material.', devPct));
    } else if (devPct > 0) {
      add(signal('developer', 'Developer holding', 'ok', 3,
        'Developer holds a small share.', devPct));
    } else {
      add(signal('developer', 'Developer holding', 'good', 0,
        'No developer holding reported.', devPct));
    }
  }

  // 7. Turnover: 24h volume relative to liquidity.
  const turnover = input.turnoverH24;
  if (!finite(turnover)) {
    add(signal('turnover', 'Trading activity', 'unknown', 4,
      '24h volume relative to liquidity could not be measured.'));
  } else if (turnover < 0.01) {
    add(signal('turnover', 'Trading activity', 'warning', 10,
      'Almost no trading in 24h. The quoted price may be stale and exits illiquid.', turnover));
  } else if (turnover < 0.05) {
    add(signal('turnover', 'Trading activity', 'warning', 6,
      'Very quiet trading relative to liquidity.', turnover));
  } else if (turnover > 10) {
    add(signal('turnover', 'Trading activity', 'warning', 8,
      'Extreme churn: volume is many times the liquidity. Common in wash-traded launches.', turnover));
  } else if (turnover > 5) {
    add(signal('turnover', 'Trading activity', 'warning', 4,
      'Unusually hot trading relative to liquidity.', turnover));
  } else {
    add(signal('turnover', 'Trading activity', 'good', 0,
      'Trading activity looks proportionate to liquidity.', turnover));
  }

  // 8. Buy/sell balance in the largest pool, 24h.
  const buys = input.buysH24;
  const sells = input.sellsH24;
  if (finite(buys) && finite(sells) && buys + sells >= 20) {
    const sellShare = sells / (buys + sells);
    if (sellShare >= 0.75) {
      add(signal('flow', 'Buy/sell balance', 'warning', 8,
        'Sells dominate the last 24h in the main pool.', sellShare * 100));
    } else if (sellShare <= 0.25) {
      add(signal('flow', 'Buy/sell balance', 'warning', 4,
        'Buys dominate heavily. One-sided flow in a young token often reverses hard.',
        sellShare * 100));
    } else {
      add(signal('flow', 'Buy/sell balance', 'good', 0,
        'Buy and sell flow is reasonably balanced.', sellShare * 100));
    }
  } else {
    add(signal('flow', 'Buy/sell balance', 'unknown', 3,
      'Too few trades in 24h to judge buy/sell balance.'));
  }

  // 9. Short-term price violence.
  const changeH1 = input.priceChangeH1Pct;
  const changeH24 = input.priceChangeH24Pct;
  const worstMove = Math.max(
    finite(changeH1) ? Math.abs(changeH1) : 0,
    finite(changeH24) ? Math.abs(changeH24) / 2 : 0,
  );
  if (!finite(changeH1) && !finite(changeH24)) {
    add(signal('volatility', 'Price stability', 'unknown', 4,
      'Recent price movement is not available.'));
  } else if (worstMove >= 50) {
    add(signal('volatility', 'Price stability', 'critical', 14,
      'Extreme recent price movement. You can lose half your swap to volatility alone.',
      worstMove));
  } else if (worstMove >= 25) {
    add(signal('volatility', 'Price stability', 'warning', 8,
      'Very large recent price movement.', worstMove));
  } else if (worstMove >= 10) {
    add(signal('volatility', 'Price stability', 'warning', 4,
      'Elevated recent price movement.', worstMove));
  } else {
    add(signal('volatility', 'Price stability', 'good', 0,
      'Recent price movement is comparatively calm.', worstMove));
  }

  // 10. FDV vs market cap: unlock/overhang proxy when both are known.
  const fdv = input.fdvUsd;
  const mcap = input.marketCapUsd;
  if (!(finite(fdv) && finite(mcap) && mcap > 0)) {
    add(signal('fdv', 'FDV overhang', 'unknown', 2,
      'FDV versus market cap could not be verified, so supply overhang is unknown.'));
  } else if (finite(fdv) && finite(mcap) && mcap > 0) {
    const ratio = fdv / mcap;
    if (ratio >= 5) {
      add(signal('fdv', 'FDV overhang', 'warning', 8,
        'Fully diluted value is many times the market cap. Large future supply overhang.', ratio));
    } else if (ratio >= 2) {
      add(signal('fdv', 'FDV overhang', 'warning', 4,
        'FDV is at least double the market cap.', ratio));
    } else {
      add(signal('fdv', 'FDV overhang', 'good', 0,
        'FDV and market cap are reasonably close.', ratio));
    }
  }

  // 11. GeckoTerminal trust score, when reported.
  const gtScore = input.gtScore;
  if (!finite(gtScore)) {
    add(signal('gtscore', 'GeckoTerminal score', 'unknown', 3,
      'GeckoTerminal trust score is not available for this token.'));
  } else if (finite(gtScore)) {
    if (gtScore < 30) {
      add(signal('gtscore', 'GeckoTerminal score', 'warning', 8,
        'Low GeckoTerminal trust score.', gtScore));
    } else if (gtScore < 60) {
      add(signal('gtscore', 'GeckoTerminal score', 'ok', 3,
        'Mid-range GeckoTerminal trust score.', gtScore));
    } else {
      add(signal('gtscore', 'GeckoTerminal score', 'good', 0,
        'Strong GeckoTerminal trust score.', gtScore));
    }
  }

  score = clamp(Math.round(score), 0, 100);

  // A honeypot flag caps the grade regardless of other signals.
  if (input.isHoneypot === true) score = Math.min(score, 10);

  // Confidence is separate from risk: it only measures data completeness.
  // A token can look low-risk on the signals we have and still deserve low
  // confidence because key signals are missing.
  const unknownSignals = signals.filter((s) => s.status === 'unknown');
  const unknownCount = unknownSignals.length;
  const knownCount = signals.length - unknownCount;
  const confidenceScore = signals.length
    ? Math.round((knownCount / signals.length) * 100)
    : 0;
  const confidence = {
    score: confidenceScore,
    label: confidenceScore >= 90 ? 'High' : confidenceScore >= 70 ? 'Medium' : 'Low',
    knownCount,
    totalCount: signals.length,
  };

  // Grade cap: grade A must mean the important checks actually ran and the
  // market was not moving violently. Missing critical data or extreme
  // volatility caps the result at B (84) no matter how good the rest looks.
  // This is what stops a volatile meme token or a thinly-covered token from
  // reading as "A = safe".
  const criticalUnknown = unknownSignals
    .filter((s) => ['honeypot', 'liquidity', 'age', 'holders'].includes(s.id))
    .map((s) => s.label.toLowerCase());
  const capReasons = [];
  if (criticalUnknown.length) {
    capReasons.push(`critical data unknown (${criticalUnknown.join(', ')})`);
  }
  if (worstMove >= 25) {
    capReasons.push('extreme recent price movement');
  }
  const uncappedScore = score;
  const gradeCapApplied = capReasons.length > 0 && score >= 85;
  if (gradeCapApplied) score = 84;
  const gradeCap = {
    applied: gradeCapApplied,
    maxGrade: capReasons.length ? 'B' : null,
    reasons: capReasons,
    uncappedScore,
  };

  const grade = score >= 85 ? 'A'
    : score >= 70 ? 'B'
    : score >= 55 ? 'C'
    : score >= 40 ? 'D'
    : 'E';

  const verdict = score >= 85
    ? 'Lower market-structure risk on tracked signals at fetch time. Still verify the contract address before swapping — this is not a safety guarantee.'
    : score >= 70
      ? 'Moderate market-structure risk. Small size only, and re-check the warnings below.'
      : score >= 55
        ? 'Elevated market-structure risk. Most consumer swappers should skip or use throwaway size.'
        : score >= 40
          ? 'High market-structure risk. The warnings below are the kind that precede total losses.'
          : 'Extreme market-structure risk. Do not swap into this token based on current data.';

  return {
    score,
    grade,
    verdict,
    signals,
    unknownCount,
    confidence,
    gradeCap,
    // Shown next to the grade in the UI so an A is never read as "safe".
    scoreLabel: 'Market-structure risk score at the time the data was fetched — not a safety score and not an investment-quality score.',
  };
}
