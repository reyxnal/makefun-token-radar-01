// Expected Launch Ledger dashboard.
// The page recomputes expected value from each row's conditional
// value and launch odds, then shows the match count in the integrity
// strip. What the screenshots show is therefore tied to board data.

const ROWS = DATA.rows;
const LIVE = DATA.live;
const MODEL = DATA.model;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const money = (n) => "$" + Math.round(n).toLocaleString("en-US");
const money2 = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n, d = 1) => (n * 100).toFixed(d) + "%";
const expectedValue = (row) => Math.round(row.conditional_value_usd * row.launch_odds);
const launchOdds = (row) => row.launch_odds;
const farmVerdict = (row) => row.farm_verdict;

let view = "ranked";
let sortKey = "rank";
let sortDir = 1;
let selectedSlug = ROWS[0].slug;

function integrityCheck() {
  const matched = ROWS.filter((r) => Math.abs(expectedValue(r) - r.implied_value_usd) <= Math.max(2, r.implied_value_usd * 0.002)).length;
  const watch = ROWS.filter((r) => r.watchlist).length;
  const totalLanes = DATA.lanes.ranked + DATA.lanes.live + DATA.lanes.token_no_mcap + DATA.lanes.set_aside;
  return { matched, watch, totalLanes };
}

function renderHero() {
  const chk = integrityCheck();
  const selected = DATA.evidence.find((e) => e.id === "selected");
  const bestWatchNet = Math.max(...ROWS.filter((r) => r.watchlist).map((r) => r.net_per_hour_usd));
  $("asOf").textContent = DATA.as_of;
  $("integrity").innerHTML = [
    `<span><b>${chk.watch}/${DATA.watchlist.length}</b> watchlist covered</span>`,
    `<span><b>${ROWS.length}</b> ranked pre-token rows</span>`,
    `<span><b>${chk.totalLanes}</b> protocols accounted for</span>`,
    `<span><b>${chk.matched}/${ROWS.length}</b> rows recompute on this page</span>`,
    `<span><b>0</b> network calls</span>`,
  ].join("");
  $("kpis").innerHTML = [
    ["Blind value miss", `×${selected.loo.miss_factor}`, `leave-one-out, ${MODEL.comps} live comps`],
    ["Time-split miss", `×${selected.time.miss_factor}`, "older comps predict newer comps"],
    ["Farm verdicts", `${DATA.verdicts.farm} farm`, `${DATA.verdicts.thin} thin · ${DATA.verdicts.skip} skip`],
    ["Best watchlist net/hour", money2(bestWatchNet), "at the planning low"],
  ].map(([a, b, c]) => `<div class="kpi"><small>${a}</small><strong>${b}</strong><em>${c}</em></div>`).join("");
}

function renderLanes() {
  const lanes = [
    ["ranked", "Ranked pre-token", "watchlist plus clean below-floor candidates"],
    ["live", "Live-token anchors", "already trade; they fit the value curve"],
    ["token_no_mcap", "Token recorded, no mcap", "separated from the ranking"],
    ["set_aside", "Set aside", "products, versions, exchanges, house exclusions"],
  ];
  $("lanes").innerHTML = lanes.map(([key, title, sub]) => `<div class="lane ${key}"><strong>${DATA.lanes[key]}</strong>${title}<br><span>${sub}</span></div>`).join("");
  $("setAsideNote").textContent = "Set-aside reasons: " + DATA.set_aside_reasons.map((x) => `${x.reason} (${x.count})`).join("; ") + ".";
}

function renderEvidence() {
  $("formula").textContent = `conditional = 10^(${MODEL.intercept} + ${MODEL.slope}·log10(TVL)) × category(k=${MODEL.category_k}) × (1 + ${MODEL.growth_weight}·clamp(change_7d,-60,120)/100); expected = conditional × odds(age, category)`;
  const rows = DATA.evidence.map((e) => `<tr class="${e.id === "selected" ? "selected" : ""}"><td>${esc(e.label)}</td><td class="num">×${e.loo.miss_factor}</td><td class="num">${pct(e.loo.within_2x, 0)}</td><td class="num">×${e.time.miss_factor}</td><td class="num">×${e.random.miss_factor}</td></tr>`).join("");
  $("evidenceTable").innerHTML = `<thead><tr><th>Model</th><th class="num">LOO miss</th><th class="num">Within 2×</th><th class="num">Time miss</th><th class="num">Random miss</th></tr></thead><tbody>${rows}</tbody>`;
  const labels = { global: "Global token rate", age: "Age only", category: "Category only", age_category: "Age × category (kept)" };
  $("oddsTable").innerHTML = `<thead><tr><th>Odds model</th><th class="num">Random Brier</th><th class="num">Time Brier</th></tr></thead><tbody>${DATA.odds_table.map((o) => `<tr class="${o.mode === "age_category" ? "selected" : ""}"><td>${labels[o.mode]}</td><td class="num">${o.random_brier}</td><td class="num">${o.time_brier}</td></tr>`).join("")}</tbody>`;
  $("oddsNote").textContent = `Odds are next-365-day hazards from ${MODEL.odds_n} dated protocols: F(age)=logistic(${MODEL.odds_b0} + ${MODEL.odds_b1}·log10(age+30)); odds=(F(age+365)-F(age))/(1-F(age)) × shrunk category ratio. Old no-token survivors get lower odds.`;
  renderChart();
}

function renderChart() {
  const w = 520;
  const h = 250;
  const pad = 34;
  const xs = LIVE.map((p) => Math.log10(p.tvl_usd));
  const ys = LIVE.map((p) => Math.log10(p.mcap_usd));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const X = (v) => pad + ((v - x0) / (x1 - x0)) * (w - pad * 2);
  const Y = (v) => h - pad - ((v - y0) / (y1 - y0)) * (h - pad * 2);
  const dots = LIVE.map((p) => `<circle class="dot" cx="${X(Math.log10(p.tvl_usd)).toFixed(1)}" cy="${Y(Math.log10(p.mcap_usd)).toFixed(1)}" r="3"><title>${esc(p.name)}</title></circle>`).join("");
  const line = `<line class="fit" x1="${X(x0)}" y1="${Y(MODEL.intercept + MODEL.slope * x0)}" x2="${X(x1)}" y2="${Y(MODEL.intercept + MODEL.slope * x1)}"/>`;
  $("chart").innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Log-log scatter of live-token market cap against TVL with fitted curve">${line}${dots}<line class="axis" x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}"/><line class="axis" x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}"/><text x="${w / 2}" y="${h - 8}" text-anchor="middle">log10 TVL</text><text x="12" y="${h / 2}" transform="rotate(-90 12 ${h / 2})" text-anchor="middle">log10 market cap</text></svg>`;
}

function fillFilters() {
  const cats = [...new Set(ROWS.map((r) => r.category).filter(Boolean))].sort();
  const chains = [...new Set(ROWS.flatMap((r) => r.chains))].sort();
  $("category").innerHTML = `<option value="">All categories</option>` + cats.map((c) => `<option>${esc(c)}</option>`).join("");
  $("chain").innerHTML = `<option value="">All chains</option>` + chains.map((c) => `<option>${esc(c)}</option>`).join("");
}

function filteredRows() {
  const q = $("search").value.trim().toLowerCase();
  const cat = $("category").value;
  const chain = $("chain").value;
  const verdict = $("verdict").value;
  const watchOnly = $("watchOnly").checked;
  let rows = ROWS.filter((r) => {
    if (watchOnly && !r.watchlist) return false;
    if (cat && r.category !== cat) return false;
    if (chain && !r.chains.includes(chain)) return false;
    if (verdict && farmVerdict(r) !== verdict) return false;
    if (q && !`${r.name} ${r.slug} ${r.category ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
  rows = [...rows].sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    const cmp = typeof av === "string" ? av.localeCompare(bv) : av - bv;
    return cmp * sortDir || a.rank - b.rank;
  });
  return rows;
}

function renderBoard() {
  $("tabRanked").setAttribute("aria-selected", String(view === "ranked"));
  $("tabLive").setAttribute("aria-selected", String(view === "live"));
  $("controls").style.display = view === "ranked" ? "flex" : "none";
  if (view === "live") {
    $("count").textContent = "";
    $("boardTable").innerHTML = `<thead><tr><th>Live anchor</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Mcap/TVL</th></tr></thead><tbody>${LIVE.slice(0, 40).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.category ?? "—")}</td><td class="num">${money(p.tvl_usd)}</td><td class="num">${money(p.mcap_usd)}</td><td class="num">${p.ratio}</td></tr>`).join("")}</tbody>`;
    return;
  }
  const rows = filteredRows();
  $("count").textContent = `${rows.length} of ${ROWS.length} rows`;
  const head = [
    ["rank", "Rank"], ["name", "Protocol"], ["implied_value_usd", "Expected"], ["conditional_value_usd", "If launches"], ["launch_odds", "Odds"], ["tvl_usd", "TVL"], ["change_7d", "7d"], ["farm_verdict", "Verdict"], ["net_per_hour_usd", "Net/hr"], ["rank_low", "Range"],
  ].map(([key, label]) => `<th data-sort="${key}" class="${["rank", "name"].includes(key) ? "" : "num"}">${label}${sortKey === key ? (sortDir === 1 ? " ↑" : " ↓") : ""}</th>`).join("");
  const body = rows.map((r) => `<tr data-slug="${esc(r.slug)}"><td>${r.rank}</td><td><b>${esc(r.name)}</b>${r.watchlist ? `<span class="badge">watchlist</span>` : ""}<br><span class="range">${esc(r.category ?? "Uncategorised")} · ${esc(r.chains.slice(0, 3).join(", "))}</span></td><td class="num"><b>${money(r.implied_value_usd)}</b></td><td class="num">${money(r.conditional_value_usd)}</td><td class="num">${pct(launchOdds(r), 1)}</td><td class="num">${money(r.tvl_usd)}</td><td class="num ${r.change_7d !== null && r.change_7d < 0 ? "neg" : "pos"}">${r.change_7d === null ? "—" : r.change_7d.toFixed(1) + "%"}</td><td><span class="verdict verdict-${r.farm_verdict}">${r.farm_verdict}</span></td><td class="num ${r.net_per_hour_usd < 0 ? "neg" : "pos"}">${money2(r.net_per_hour_usd)}</td><td class="num range">${r.rank_low}–${r.rank_high}</td></tr>`).join("");
  $("boardTable").innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="10">No rows match these filters.</td></tr>`}</tbody>`;
  document.querySelectorAll("#boardTable th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const key = th.dataset.sort;
    if (sortKey === key) sortDir *= -1; else { sortKey = key; sortDir = key === "name" || key === "rank" ? 1 : -1; }
    renderBoard();
  }));
  document.querySelectorAll("#boardTable tbody tr[data-slug]").forEach((tr) => tr.addEventListener("click", () => { selectedSlug = tr.dataset.slug; renderDetail(); }));
}

function sensitivity(row) {
  const caps = [100, 250, 500, 1000];
  const shares = [0.000025, 0.00005, 0.0001];
  const weeks = row.hold_days / 7;
  const minutes = Math.round(35 + 15 * weeks + 20);
  const gasApprox = row.cost_usd - (minutes / 60) * DATA.economics.time_rate_usd - row.capital_usd * DATA.economics.capital_rate * (row.hold_days / 365);
  const head = `<tr><th>Capital</th>${shares.map((s) => `<th class="num">share ${(s * 100).toFixed(4)}%</th>`).join("")}</tr>`;
  const body = caps.map((cap) => {
    const cost = gasApprox + (minutes / 60) * DATA.economics.time_rate_usd + cap * DATA.economics.capital_rate * (row.hold_days / 365);
    return `<tr><td>${money(cap)}</td>${shares.map((s) => {
      const net = row.planning_low_usd * s - cost;
      return `<td class="num ${net < 0 ? "neg" : "pos"}">${money2(net)}</td>`;
    }).join("")}</tr>`;
  }).join("");
  return `<table class="mini"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function renderDetail() {
  const r = ROWS.find((x) => x.slug === selectedSlug) ?? ROWS[0];
  const oddsWidth = Math.round(r.launch_odds * 100);
  $("detail").innerHTML = `
    <p class="kicker">Detail · rank ${r.rank} · bootstrap range ${r.rank_low}–${r.rank_high}</p>
    <h2 id="detailTitle">${esc(r.name)}</h2>
    <p class="note">${esc(r.category ?? "Uncategorised")} · ${esc(r.chains.join(", "))} · ${r.watchlist ? "house watchlist" : "below-floor candidate"} · age ${r.age_days} days${r.age_known ? "" : " (listing date unknown; 365 used)"}</p>
    <div class="detail-grid">
      <div>
        <h3>Value decomposition</h3>
        <dl class="facts">
          <div><dt>Expected value</dt><dd>${money(r.implied_value_usd)}</dd></div>
          <div><dt>If launches</dt><dd>${money(r.conditional_value_usd)}</dd></div>
          <div><dt>Launch odds</dt><dd>${pct(r.launch_odds, 1)}</dd></div>
          <div><dt>Blind band P10–P90</dt><dd>${money(r.value_low_usd)} – ${money(r.value_high_usd)}</dd></div>
          <div><dt>Planning low</dt><dd>${money(r.planning_low_usd)}</dd></div>
          <div><dt>TVL</dt><dd>${money(r.tvl_usd)}</dd></div>
          <div><dt>7d change</dt><dd>${r.change_7d === null ? "not reported" : r.change_7d.toFixed(1) + "%"}</dd></div>
        </dl>
        <p class="note">Launch odds bar</p><div class="bar"><i style="width:${oddsWidth}%"></i></div>
        <h3>Farm economics</h3>
        <dl class="facts">
          <div><dt>Verdict</dt><dd>${r.farm_verdict.toUpperCase()}</dd></div>
          <div><dt>Capital / hold</dt><dd>${money(r.capital_usd)} · ${r.hold_days} days</dd></div>
          <div><dt>All-in cost</dt><dd>${money2(r.cost_usd)}</dd></div>
          <div><dt>Net at planning low</dt><dd>${money2(r.net_usd)}</dd></div>
          <div><dt>Net per hour</dt><dd>${money2(r.net_per_hour_usd)}</dd></div>
          <div><dt>Break-even share</dt><dd>${(r.breakeven_share * 100).toFixed(4)}% of FDV</dd></div>
        </dl>
        <h3>Sensitivity: net at planning low</h3>
        ${sensitivity(r)}
      </div>
      <div>
        <h3>Farm plan</h3>
        <ol>${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
        <p class="note">Verdict rule: farm only when the planning-low expected reward clears cost at a 0.005% farmer share and pays at least $5/hour; thin when break-even share is at most 0.01% of FDV.</p>
      </div>
    </div>`;
}

function applyShotState() {
  const q = new URLSearchParams(location.search);
  const shot = q.get("shot");
  if (shot === "detail") {
    selectedSlug = q.get("slug") || ROWS[0].slug;
    renderDetail();
    location.hash = "detail";
  }
  if (shot === "filtered") {
    $("verdict").value = q.get("verdict") || "farm";
    $("watchOnly").checked = q.get("watch") === "1";
    renderBoard();
    location.hash = "boardTitle";
  }
}

renderHero();
renderLanes();
renderEvidence();
fillFilters();
renderBoard();
renderDetail();
["search", "category", "chain", "verdict", "watchOnly"].forEach((id) => $(id).addEventListener("input", renderBoard));
$("tabRanked").addEventListener("click", () => { view = "ranked"; renderBoard(); });
$("tabLive").addEventListener("click", () => { view = "live"; renderBoard(); });
applyShotState();
