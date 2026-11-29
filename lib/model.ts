// Expected Launch Ledger model.
//
// The board ranks clean pre-token protocols by expected launch value:
// a conditional value if a token launches, multiplied by an age-hazard
// launch odds. Both parts are fitted from the sealed snapshot on every
// run. Value terms survive only when they improve held-out tests; age
// is not a value term here, it prices the odds of launch.

export interface Protocol {
  slug: string;
  name: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  gecko_id: string | null;
  symbol: string | null;
  listed_at: string | null;
}

export interface SnapshotFile {
  as_of: string;
  floor_usd: number;
  watchlist: string[];
  protocols: Protocol[];
}

export type Lane = "ranked" | "live" | "token_no_mcap" | "set_aside";
export type Verdict = "farm" | "thin" | "skip";

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  watchlist: boolean;
  tvl_usd: number;
  change_7d: number | null;
  age_days: number;
  age_known: boolean;
  implied_value_usd: number;
  conditional_value_usd: number;
  launch_odds: number;
  value_low_usd: number;
  value_high_usd: number;
  planning_low_usd: number;
  rank_low: number;
  rank_high: number;
  farm_verdict: Verdict;
  capital_usd: number;
  hold_days: number;
  cost_usd: number;
  net_usd: number;
  net_per_hour_usd: number;
  breakeven_share: number;
  farm_steps: string[];
}

const PRODUCT_CATEGORIES = new Set(["CEX", "Stablecoin Wrapper", "Canonical Bridge", "Restaked BTC"]);
const EXCHANGE_STARTS = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const FARMER_SHARE = 0.00005;
const TIME_RATE_USD = 18;
const CAPITAL_RATE = 0.045;
const BOOTSTRAP_RUNS = 200;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const round2 = (v: number): number => Math.round(v * 100) / 100;
const round4 = (v: number): number => Math.round(v * 10000) / 10000;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const percentile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!;
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function parseSnapshot(text: string): SnapshotFile {
  const raw = JSON.parse(text) as SnapshotFile;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error("snapshot is missing protocols or watchlist");
  }
  return raw;
}

function ageDays(p: Protocol, asOf: string): number {
  if (p.listed_at === null) return 365;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`);
  return Math.max(0, Math.floor(ms / 86_400_000));
}

const recordsNoToken = (p: Protocol): boolean => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
const isLiveComp = (p: Protocol): boolean => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;

function rankableBelowFloor(p: Protocol): boolean {
  const name = p.name ?? "";
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSION_TAIL.test(name) || WRAPPED_WORD.test(name)) return false;
  return !EXCHANGE_STARTS.some((e) => name.startsWith(e));
}

function laneOf(p: Protocol, snap: SnapshotFile, watch: Set<string>): { lane: Lane; reason: string } {
  if (watch.has(p.slug)) return { lane: "ranked", reason: "house watchlist" };
  if (isLiveComp(p)) return { lane: "live", reason: "token already trades with a market cap" };
  if (!recordsNoToken(p)) return { lane: "token_no_mcap", reason: "token recorded, no market cap in snapshot" };
  if (p.tvl_usd < snap.floor_usd && rankableBelowFloor(p)) return { lane: "ranked", reason: "clean pre-token below the floor" };
  if (p.tvl_usd >= snap.floor_usd) return { lane: "set_aside", reason: "above floor but not on the house watchlist" };
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return { lane: "set_aside", reason: "product category set aside" };
  if (VERSION_TAIL.test(p.name ?? "")) return { lane: "set_aside", reason: "versioned listing set aside" };
  if (WRAPPED_WORD.test(p.name ?? "")) return { lane: "set_aside", reason: "wrapped or staked product set aside" };
  return { lane: "set_aside", reason: "exchange-linked listing set aside" };
}

interface ValueConfig {
  id: string;
  label: string;
  k: number;
  growthWeight: number;
  useCategory: boolean;
  includeAge: boolean;
  includeBreadth: boolean;
}

interface ValueFit {
  slope: number;
  intercept: number;
  r2: number;
  n: number;
  globalMedianRatio: number;
  shift: Map<string, number>;
  categoryN: Map<string, number>;
}

function fitValue(train: Protocol[], k: number): ValueFit {
  const xs = train.map((p) => Math.log10(p.tvl_usd));
  const ys = train.map((p) => Math.log10(p.mcap_usd!));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < xs.length; i += 1) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const ssTot = ys.reduce((a, y) => a + (y - my) ** 2, 0);
  const ssRes = train.reduce((a, p) => a + (Math.log10(p.mcap_usd!) - (intercept + slope * Math.log10(p.tvl_usd))) ** 2, 0);
  const byCat = new Map<string, number[]>();
  for (const p of train) {
    if (p.category === null) continue;
    const res = Math.log10(p.mcap_usd!) - (intercept + slope * Math.log10(p.tvl_usd));
    byCat.set(p.category, [...(byCat.get(p.category) ?? []), res]);
  }
  const shift = new Map<string, number>();
  const categoryN = new Map<string, number>();
  for (const [cat, rs] of byCat) {
    categoryN.set(cat, rs.length);
    shift.set(cat, rs.length < 3 ? 0 : (rs.length * median(rs)) / (rs.length + k));
  }
  return {
    slope: round4(slope),
    intercept: round4(intercept),
    r2: round4(1 - ssRes / ssTot),
    n: train.length,
    globalMedianRatio: round4(median(train.map((p) => p.mcap_usd! / p.tvl_usd))),
    shift,
    categoryN,
  };
}

function predictConditional(p: Protocol, fit: ValueFit, cfg: ValueConfig, asOf: string): number {
  let v = 10 ** (fit.intercept + fit.slope * Math.log10(p.tvl_usd));
  if (cfg.useCategory && p.category !== null) v *= 10 ** (fit.shift.get(p.category) ?? 0);
  const change = clamp(p.change_7d ?? 0, -60, 120);
  v *= 1 + (change / 100) * cfg.growthWeight;
  if (cfg.includeAge) v *= 0.6 + (Math.min(ageDays(p, asOf), 1095) / 1095) * 0.4;
  if (cfg.includeBreadth) v *= 1 + 0.05 * Math.min(Math.max(p.chains.length - 1, 0), 4);
  return v;
}

interface Score {
  med_abs_log_err: number;
  miss_factor: number;
  within_2x: number;
  mean_abs_log_err: number;
}

function scorePairs(pairs: Array<[number, number]>): Score {
  const errs = pairs.map(([pred, actual]) => Math.abs(Math.log10(pred) - Math.log10(actual)));
  const med = median(errs);
  return {
    med_abs_log_err: round4(med),
    miss_factor: round2(10 ** med),
    within_2x: round4(errs.filter((e) => e <= Math.log10(2)).length / errs.length),
    mean_abs_log_err: round4(errs.reduce((a, b) => a + b, 0) / errs.length),
  };
}

function looScore(live: Protocol[], cfg: ValueConfig, asOf: string): Score {
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < live.length; i += 1) {
    const train = [...live.slice(0, i), ...live.slice(i + 1)];
    pairs.push([predictConditional(live[i]!, fitValue(train, cfg.k), cfg, asOf), live[i]!.mcap_usd!]);
  }
  return scorePairs(pairs);
}

function splitScore(train: Protocol[], test: Protocol[], cfg: ValueConfig, asOf: string): Score {
  const fit = fitValue(train, cfg.k);
  return scorePairs(test.map((p) => [predictConditional(p, fit, cfg, asOf), p.mcap_usd!]));
}

function evaluateValue(live: Protocol[], asOf: string) {
  const dated = live.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = dated[Math.floor(dated.length / 2)]!.listed_at!;
  const timeTrain = dated.filter((p) => p.listed_at! < cut);
  const timeTest = dated.filter((p) => p.listed_at! >= cut);
  const rng = mulberry32(20261114);
  const order = live.map((_, i) => i).sort(() => rng() - 0.5);
  const randTrain = order.slice(0, Math.floor(live.length * 0.7)).map((i) => live[i]!);
  const randTest = order.slice(Math.floor(live.length * 0.7)).map((i) => live[i]!);

  const grid: ValueConfig[] = [];
  for (const k of [10, 20, 40, 80]) {
    for (const growthWeight of [0, 0.25, 0.5, 0.75]) {
      grid.push({ id: `cat${k}-g${growthWeight}`, label: `category k=${k}, growth ${growthWeight}`, k, growthWeight, useCategory: true, includeAge: false, includeBreadth: false });
    }
  }
  let selected = grid[0]!;
  let best = Number.POSITIVE_INFINITY;
  for (const cfg of grid) {
    const total = looScore(live, cfg, asOf).med_abs_log_err + splitScore(timeTrain, timeTest, cfg, asOf).med_abs_log_err;
    if (total < best) {
      best = total;
      selected = cfg;
    }
  }
  const evidenceCfgs: ValueConfig[] = [
    { id: "power", label: "Power law only", k: selected.k, growthWeight: 0, useCategory: false, includeAge: false, includeBreadth: false },
    { id: "category", label: "Power + shrunk category", k: selected.k, growthWeight: 0, useCategory: true, includeAge: false, includeBreadth: false },
    { ...selected, id: "selected", label: "Selected: category + growth" },
    { ...selected, id: "plus_age", label: "Selected + age in value", includeAge: true },
    { ...selected, id: "plus_breadth", label: "Selected + chain breadth", includeBreadth: true },
    { ...selected, id: "plus_both", label: "Selected + age + breadth", includeAge: true, includeBreadth: true },
  ];
  const evidence = evidenceCfgs.map((cfg) => ({
    id: cfg.id,
    label: cfg.label,
    loo: looScore(live, cfg, asOf),
    time: splitScore(timeTrain, timeTest, cfg, asOf),
    random: splitScore(randTrain, randTest, cfg, asOf),
  }));
  const signed: number[] = [];
  for (let i = 0; i < live.length; i += 1) {
    const train = [...live.slice(0, i), ...live.slice(i + 1)];
    signed.push(Math.log10(predictConditional(live[i]!, fitValue(train, selected.k), selected, asOf)) - Math.log10(live[i]!.mcap_usd!));
  }
  const selectedEvidence = evidence.find((e) => e.id === "selected")!;
  return {
    selected,
    evidence,
    bandFactor: round4(10 ** selectedEvidence.loo.med_abs_log_err),
    lowMultiplier: round4(10 ** percentile(signed, 0.1)),
    highMultiplier: round4(10 ** percentile(signed, 0.9)),
    timeCut: cut,
  };
}

interface OddsFit {
  b0: number;
  b1: number;
  n: number;
  globalRate: number;
  categoryRatio: Map<string, number>;
}

function fitOdds(train: Protocol[], asOf: string): OddsFit {
  let b0 = 0;
  let b1 = 0;
  const xs = train.map((p) => Math.log10(ageDays(p, asOf) + 30));
  const ys = train.map((p) => (recordsNoToken(p) ? 0 : 1));
  for (let iter = 0; iter < 60; iter += 1) {
    let g0 = 0;
    let g1 = 0;
    let h00 = 0;
    let h01 = 0;
    let h11 = 0;
    for (let i = 0; i < xs.length; i += 1) {
      const pr = 1 / (1 + Math.exp(-(b0 + b1 * xs[i]!)));
      const w = pr * (1 - pr);
      g0 += ys[i]! - pr;
      g1 += (ys[i]! - pr) * xs[i]!;
      h00 += w;
      h01 += w * xs[i]!;
      h11 += w * xs[i]! ** 2;
    }
    const det = h00 * h11 - h01 * h01;
    if (det === 0) break;
    b0 += (h11 * g0 - h01 * g1) / det;
    b1 += (-h01 * g0 + h00 * g1) / det;
  }
  const globalRate = train.filter((p) => !recordsNoToken(p)).length / train.length;
  const categoryRatio = new Map<string, number>();
  const cats = new Set(train.map((p) => p.category).filter((c): c is string => c !== null));
  for (const c of cats) {
    const xs = train.filter((p) => p.category === c);
    const rate = (xs.filter((p) => !recordsNoToken(p)).length + 20 * globalRate) / (xs.length + 20);
    categoryRatio.set(c, rate / globalRate);
  }
  return { b0: round4(b0), b1: round4(b1), n: train.length, globalRate: round4(globalRate), categoryRatio };
}

const tokenRecordedF = (age: number, fit: OddsFit): number => 1 / (1 + Math.exp(-(fit.b0 + fit.b1 * Math.log10(age + 30))));
const launchOdds = (age: number, fit: OddsFit, category: string | null): number => {
  const hazard = (tokenRecordedF(age + 365, fit) - tokenRecordedF(age, fit)) / (1 - tokenRecordedF(age, fit));
  const ratio = category === null ? 1 : (fit.categoryRatio.get(category) ?? 1);
  return clamp(hazard * ratio, 0.03, 0.6);
};

function brier(train: Protocol[], test: Protocol[], asOf: string, mode: string): number {
  const globalRate = train.filter((p) => !recordsNoToken(p)).length / train.length;
  const ageFit = fitOdds(train, asOf);
  const catRate = new Map<string, number>();
  const cats = new Set(train.map((p) => p.category).filter((c): c is string => c !== null));
  for (const c of cats) {
    const xs = train.filter((p) => p.category === c);
    catRate.set(c, (xs.filter((p) => !recordsNoToken(p)).length + 20 * globalRate) / (xs.length + 20));
  }
  const pred = (p: Protocol): number => {
    const age = ageDays(p, asOf);
    if (mode === "global") return globalRate;
    if (mode === "age") return tokenRecordedF(age, ageFit);
    if (mode === "category") return p.category === null ? globalRate : (catRate.get(p.category) ?? globalRate);
    return clamp((tokenRecordedF(age, ageFit) * (p.category === null ? globalRate : (catRate.get(p.category) ?? globalRate))) / globalRate, 0.01, 0.99);
  };
  return round4(test.reduce((a, p) => a + (pred(p) - (recordsNoToken(p) ? 0 : 1)) ** 2, 0) / test.length);
}

function evaluateOdds(snap: SnapshotFile) {
  const dated = snap.protocols.filter((p) => p.listed_at !== null && p.category !== "CEX" && !VERSION_TAIL.test(p.name ?? ""));
  const rng = mulberry32(20261114);
  const order = dated.map((_, i) => i).sort(() => rng() - 0.5);
  const randTrain = order.slice(0, Math.floor(dated.length * 0.7)).map((i) => dated[i]!);
  const randTest = order.slice(Math.floor(dated.length * 0.7)).map((i) => dated[i]!);
  const byDate = [...dated].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = byDate[Math.floor(byDate.length / 2)]!.listed_at!;
  const timeTrain = byDate.filter((p) => p.listed_at! < cut);
  const timeTest = byDate.filter((p) => p.listed_at! >= cut);
  const modes = ["global", "age", "category", "age_category"];
  const table = modes.map((mode) => ({ mode, random_brier: brier(randTrain, randTest, snap.as_of, mode), time_brier: brier(timeTrain, timeTest, snap.as_of, mode) }));
  return { dated, table, fit: fitOdds(dated, snap.as_of) };
}

function bootstrapRanges(ranked: Protocol[], live: Protocol[], dated: Protocol[], cfg: ValueConfig, asOf: string): Map<string, [number, number]> {
  const rng = mulberry32(20261129);
  const ranks = new Map<string, number[]>(ranked.map((p) => [p.slug, []]));
  for (let run = 0; run < BOOTSTRAP_RUNS; run += 1) {
    const liveSample = live.map(() => live[Math.floor(rng() * live.length)]!);
    const datedSample = dated.map(() => dated[Math.floor(rng() * dated.length)]!);
    const vf = fitValue(liveSample, cfg.k);
    const of = fitOdds(datedSample, asOf);
    const scored = ranked
      .map((p) => ({ slug: p.slug, expected: predictConditional(p, vf, cfg, asOf) * launchOdds(ageDays(p, asOf), of, p.category) }))
      .sort((a, b) => b.expected - a.expected || (a.slug < b.slug ? -1 : 1));
    scored.forEach((r, i) => ranks.get(r.slug)!.push(i + 1));
  }
  const out = new Map<string, [number, number]>();
  for (const [slug, rs] of ranks) {
    const s = [...rs].sort((a, b) => a - b);
    out.set(slug, [s[9]!, s[189]!]);
  }
  return out;
}

function chainGas(chain: string): number {
  const gas: Record<string, number> = { Ethereum: 9, Bitcoin: 6, Solana: 0.5, Polygon: 0.8, Arbitrum: 1.5, Base: 1.5, Optimism: 1.5, Binance: 1.2, Avalanche: 1.2 };
  return gas[chain] ?? 3;
}

function capitalFor(tvl: number): number {
  if (tvl < 10_000_000) return 100;
  if (tvl < 50_000_000) return 250;
  if (tvl < 200_000_000) return 500;
  return 1000;
}

function farmEconomics(expected: number, p: Protocol, odds: number, bandFactor: number) {
  const capital = capitalFor(p.tvl_usd);
  const holdDays = odds >= 0.25 ? 45 : odds >= 0.15 ? 60 : 75;
  const weeks = holdDays / 7;
  const gas = round2(3 + chainGas(p.chains[0] ?? "") + 2 + 1.5 * weeks + 3);
  const minutes = Math.round(35 + 15 * weeks + 20);
  const cost = round2(gas + (minutes / 60) * TIME_RATE_USD + capital * CAPITAL_RATE * (holdDays / 365));
  // Planning low: the median blind miss, not the P10 tail. The P10-P90
  // band is still shown on every row; verdicts should not be priced
  // as if every launch lands in the worst decile.
  const expectedLow = expected / bandFactor;
  const reward = expectedLow * FARMER_SHARE;
  const net = round2(reward - cost);
  const breakevenShare = expectedLow > 0 ? cost / expectedLow : 1;
  const netPerHour = round2(net / (minutes / 60));
  const verdict: Verdict = net > 0 && breakevenShare <= FARMER_SHARE && netPerHour >= 5 ? "farm" : breakevenShare <= 0.0001 ? "thin" : "skip";
  return { capital, holdDays, gas, minutes, cost, net, netPerHour, breakevenShare, verdict };
}

const CATEGORY_ACTION: Record<string, [string, string]> = {
  "Risk Curators": ["allocate through one of its curated vaults", "move a small slice to a second curated vault"],
  "Onchain Capital Allocator": ["deposit into one of its allocation vaults", "rebalance a small slice once"],
  "CDP Manager": ["open or adjust a managed CDP position", "top up collateral or repay a small amount"],
  "Staking Pool": ["stake through its main pool", "claim or restake one reward"],
  "Liquidity Manager": ["deposit into its managed liquidity position", "rebalance the position once"],
  "Leveraged Farming": ["open a small leveraged farm position", "adjust leverage or harvest once"],
  Indexes: ["buy its index product", "rebalance a small slice once"],
  Insurance: ["buy a small cover policy", "extend or adjust the cover once"],
  Payments: ["make a real payment through the protocol", "make a second smaller payment"],
  Privacy: ["make a small private transfer through the protocol", "make a second smaller transfer"],
  "Options Vault": ["deposit into its options vault", "roll or withdraw a small slice once"],
  Dexs: ["swap through its main pools", "make one smaller reverse swap"],
  Lending: ["supply collateral in its lending market", "borrow a small amount against that collateral"],
  Yield: ["deposit into its main yield vault", "move a small slice into a second vault"],
  "Yield Aggregator": ["deposit into its main yield route", "rebalance a small slice once"],
  CDP: ["lock collateral and mint its stablecoin", "repay a small part of the minted amount"],
  Derivatives: ["open a small hedged position", "close part of the position"],
  RWA: ["buy its tokenised real-world asset", "claim or restake one payout"],
  "Basis Trading": ["place capital in its basis trade", "adjust the hedge once"],
  "Prediction Market": ["take a small position in one market", "add a second small market position"],
  "Liquid Staking": ["stake through the protocol", "use the staking receipt once elsewhere"],
  "Liquid Restaking": ["restake through the protocol", "use the restaked receipt once elsewhere"],
  Bridge: ["bridge capital to a second chain", "bridge a small amount back"],
  "Cross Chain Bridge": ["bridge capital across chains", "bridge a small amount back"],
  Chain: ["bridge into the chain and use its core app", "make one more core-app transaction"],
  Farm: ["deposit into its main farm", "harvest or compound once"],
};

function farmSteps(p: Protocol, econ: ReturnType<typeof farmEconomics>): string[] {
  const name = p.name ?? p.slug;
  const chain = p.chains[0] ?? "its main chain";
  const gas = chainGas(chain);
  const [first, second] = CATEGORY_ACTION[p.category ?? ""] ?? ["use its main product with real capital", "make one smaller second interaction"];
  const cap = `$${econ.capital.toLocaleString("en-US")}`;
  return [
    `Prepare a clean wallet for ${name}, store the seed phrase offline, and fund about $3 of gas on ${chain}; allow 5 minutes.`,
    `Put ${cap} to work on ${chain}: ${first}. Budget $${gas.toFixed(2)} for the main transaction and about 15 minutes.`,
    `Add a second signal for $2 of gas: ${second}; allow 10 minutes and keep the position sized as planned.`,
    `Repeat a small interaction once a week for ${econ.holdDays} days, about $1.50 of gas and 10 minutes each week.`,
    `Check any points, snapshot, or eligibility page the protocol itself publishes once a week; this check is free and takes 10 minutes.`,
    `Leave the ${cap} deployed for the full ${econ.holdDays}-day hold; the capital charge in the verdict is $${round2(econ.capital * CAPITAL_RATE * (econ.holdDays / 365)).toFixed(2)}.`,
    `Before signing anything new, verify contract links from ${name}'s own site and ignore direct-message claim links; allow 10 minutes.`,
    `If a claim opens, claim only from links the protocol publishes itself and never pay a fee to claim a free allocation.`,
    `Record each transaction hash, then unwind in stages for about $3 of gas over 15 minutes if the launch window passes.`,
  ];
}

export function analyzeSnapshot(snap: SnapshotFile) {
  const watch = new Set(snap.watchlist);
  const live = snap.protocols.filter(isLiveComp).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const value = evaluateValue(live, snap.as_of);
  const oddsEval = evaluateOdds(snap);
  const fit = fitValue(live, value.selected.k);
  const lanes = snap.protocols.map((p) => ({ p, ...laneOf(p, snap, watch) }));
  const ranked = lanes.filter((x) => x.lane === "ranked").map((x) => x.p);
  const ranges = bootstrapRanges(ranked, live, oddsEval.dated, value.selected, snap.as_of);
  const scored = ranked
    .map((p) => {
      const age = ageDays(p, snap.as_of);
      const conditional = predictConditional(p, fit, value.selected, snap.as_of);
      const odds = launchOdds(age, oddsEval.fit, p.category);
      return { p, age, conditional, odds, expected: conditional * odds };
    })
    .sort((a, b) => b.expected - a.expected || (a.p.slug < b.p.slug ? -1 : 1));
  const rows: BoardRow[] = scored.map((s, i) => {
    const econ = farmEconomics(s.expected, s.p, s.odds, value.bandFactor);
    const range = ranges.get(s.p.slug)!;
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name ?? s.p.slug,
      category: s.p.category,
      chains: s.p.chains,
      watchlist: watch.has(s.p.slug),
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: s.age,
      age_known: s.p.listed_at !== null,
      implied_value_usd: Math.round(s.expected),
      conditional_value_usd: Math.round(s.conditional),
      launch_odds: round4(s.odds),
      value_low_usd: Math.round(s.expected * value.lowMultiplier),
      value_high_usd: Math.round(s.expected * value.highMultiplier),
      planning_low_usd: Math.round(s.expected / value.bandFactor),
      rank_low: range[0],
      rank_high: range[1],
      farm_verdict: econ.verdict,
      capital_usd: econ.capital,
      hold_days: econ.holdDays,
      cost_usd: econ.cost,
      net_usd: econ.net,
      net_per_hour_usd: econ.netPerHour,
      breakeven_share: Math.round(econ.breakevenShare * 1_000_000) / 1_000_000,
      farm_steps: farmSteps(s.p, econ),
    };
  });
  const laneCounts: Record<Lane, number> = { ranked: 0, live: 0, token_no_mcap: 0, set_aside: 0 };
  const setAsideReasons = new Map<string, number>();
  for (const x of lanes) {
    laneCounts[x.lane] += 1;
    if (x.lane === "set_aside") setAsideReasons.set(x.reason, (setAsideReasons.get(x.reason) ?? 0) + 1);
  }
  const verdictCounts: Record<Verdict, number> = { farm: 0, thin: 0, skip: 0 };
  for (const r of rows) verdictCounts[r.farm_verdict] += 1;
  return {
    rows,
    fit,
    selected: value.selected,
    evidence: value.evidence,
    bandFactor: value.bandFactor,
    lowMultiplier: value.lowMultiplier,
    highMultiplier: value.highMultiplier,
    oddsFit: oddsEval.fit,
    oddsTable: oddsEval.table,
    laneCounts,
    setAsideReasons: [...setAsideReasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    verdictCounts,
    liveAnchors: live
      .map((p) => ({ slug: p.slug, name: p.name ?? p.slug, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, ratio: round4(p.mcap_usd! / p.tvl_usd) }))
      .sort((a, b) => b.mcap_usd - a.mcap_usd),
    categoryStats: [...fit.categoryN].map(([category, n]) => ({ category, n, shift_factor: round4(10 ** (fit.shift.get(category) ?? 0)) })).sort((a, b) => b.n - a.n),
  };
}

export type Analysis = ReturnType<typeof analyzeSnapshot>;

export function boardDocument(analysis: Analysis) {
  return {
    model: "expected-launch-ledger-1",
    ranking_basis: "expected launch value = conditional launch value x age-hazard launch odds",
    rows: analysis.rows,
    lanes: analysis.laneCounts,
    verdicts: analysis.verdictCounts,
  };
}

export function dataScript(analysis: Analysis, snap: SnapshotFile): string {
  const payload = {
    as_of: snap.as_of,
    floor_usd: snap.floor_usd,
    watchlist: snap.watchlist,
    rows: analysis.rows,
    live: analysis.liveAnchors,
    lanes: analysis.laneCounts,
    set_aside_reasons: analysis.setAsideReasons,
    verdicts: analysis.verdictCounts,
    model: {
      name: "expected-launch-ledger-1",
      slope: analysis.fit.slope,
      intercept: analysis.fit.intercept,
      r2: analysis.fit.r2,
      comps: analysis.fit.n,
      category_k: analysis.selected.k,
      growth_weight: analysis.selected.growthWeight,
      band_factor: analysis.bandFactor,
      low_multiplier: analysis.lowMultiplier,
      high_multiplier: analysis.highMultiplier,
      odds_b0: analysis.oddsFit.b0,
      odds_b1: analysis.oddsFit.b1,
      odds_n: analysis.oddsFit.n,
    },
    evidence: analysis.evidence,
    odds_table: analysis.oddsTable,
    category_stats: analysis.categoryStats,
    economics: { farmer_share: FARMER_SHARE, time_rate_usd: TIME_RATE_USD, capital_rate: CAPITAL_RATE },
  };
  return `const DATA = ${JSON.stringify(payload)};\n`;
}

export function boardIssue(rows: BoardRow[], snap: SnapshotFile): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows`;
  const slugs = new Set(snap.protocols.map((p) => p.slug));
  const covered = new Set(rows.map((r) => r.slug));
  for (const slug of snap.watchlist) if (!covered.has(slug)) return `watchlist slug ${slug} is missing`;
  if (rows.filter((r) => !snap.watchlist.includes(r.slug)).length < 60) return "fewer than 60 rows outside the watchlist";
  const values = new Set<number>();
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    if (!slugs.has(r.slug)) return `row ${i + 1} slug is not in the snapshot`;
    if (r.rank !== i + 1) return `row ${i + 1} rank is ${r.rank}`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `row ${i + 1} implied value is invalid`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `row ${i + 1} implied value rises`;
    values.add(r.implied_value_usd);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `row ${i + 1} farm plan length is invalid`;
    for (const step of r.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${i + 1} farm step length is ${len}`;
    }
  }
  if (values.size < 2) return "all implied values are equal";
  return null;
}
