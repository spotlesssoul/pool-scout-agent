const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const usd = (v) => (v === null || v === undefined ? 'unknown'
  : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${Number(v).toFixed(0)}`);

function setBusy(msg) {
  const st = $('#status');
  st.hidden = !msg;
  st.textContent = msg || '';
  $('#ask-btn').disabled = !!msg;
  $('#scan-btn').disabled = !!msg;
}

function renderTrace(trace) {
  const box = $('#trace');
  if (!trace?.length) { box.hidden = true; return; }
  box.hidden = false;
  $('#trace-list').innerHTML = trace.map((t) =>
    `<li>${esc(t.tool)} — ${esc(t.detail)} <span>(${t.ms} ms)</span></li>`).join('');
}

function rowHtml(r) {
  const age = r.ageDays === null ? 'age unknown'
    : r.ageDays < 1 ? `${Math.max(1, Math.round(r.ageDays * 24))}h old` : `${r.ageDays.toFixed(1)}d old`;
  return `<article class="agent-row ${esc(r.verdict.action)}">
    <div class="agent-head">
      <span class="sym">${esc(r.token.symbol || '?')} <small>${esc(r.token.name || '')}</small></span>
      <span class="score">${r.risk.score}/100 · ${esc(r.risk.grade)}</span>
    </div>
    <p class="meta"><strong>${esc(r.verdict.label)}</strong> · confidence ${esc(r.risk.confidence.label)}
      ${r.risk.confidence.score}% (${r.risk.confidence.knownCount}/11 checks) · liquidity ${usd(r.totalReserveUsd)}
      · ${r.poolCount} pools · ${age}${r.coin?.marketCapRank ? ` · CoinGecko #${r.coin.marketCapRank}` : ' · not on CoinGecko'}</p>
    <p class="meta">${esc(r.address)}</p>
    <ul>${r.reasons.map((x) => `<li>${esc(x.text)}</li>`).join('')}</ul>
  </article>`;
}

function renderReport(report) {
  const box = $('#report');
  box.hidden = false;
  const s = report.summary;
  box.innerHTML = `<div class="card"><h2>Scout report</h2>
    <p>Scanned ${s.scannedPools} newest Solana pools, investigated ${s.investigated} candidates:
    <strong>${s.watchlist} watchlist</strong> · ${s.monitor} monitor · ${s.avoid} avoid.
    Run finished ${esc(new Date(report.finishedAt).toLocaleString())}.</p></div>`
    + report.results.map(rowHtml).join('');
}

async function run(path, busyMsg) {
  setBusy(busyMsg);
  $('#answer').hidden = true;
  try {
    const res = await fetch(path);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    setBusy('');
  }
}

$('#scan-btn').addEventListener('click', async () => {
  try {
    const report = await run('/api/scan?limit=6', '🛰️ Agent is scouting the newest Solana pools… (free-tier data, up to ~30s)');
    renderReport(report);
    renderTrace(report.trace);
  } catch (err) {
    $('#answer').hidden = false;
    $('#answer').textContent = `Scout run failed: ${err.message}`;
  }
});

$('#ask-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#ask-input').value.trim();
  if (!q) return;
  try {
    const data = await run(`/api/ask?q=${encodeURIComponent(q)}`, '🛰️ Agent is investigating…');
    const box = $('#answer');
    box.hidden = false;
    box.innerHTML = `<h2>Agent answer</h2><p>${esc(data.answer)}</p>`;
    if (data.report) renderReport(data.report);
    else if (data.result) { $('#report').hidden = false; $('#report').innerHTML = rowHtml(data.result); }
    renderTrace(data.trace);
  } catch (err) {
    $('#answer').hidden = false;
    $('#answer').textContent = `Agent could not answer: ${err.message}`;
  }
});

document.querySelectorAll('[data-q]').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  $('#ask-input').value = a.dataset.q;
  $('#ask-form').requestSubmit();
}));
