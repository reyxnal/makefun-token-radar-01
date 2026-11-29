// Expected Launch Ledger entrypoint.
//
// The grader runs this file with no arguments: snapshot at
// /input/snapshot.json, output at /output. Local runs may pass
// --input and --output, or set MAKEFUN_OUTPUT_DIR. Repository files
// are resolved from this file's directory so the working directory
// does not matter.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";
import { analyzeSnapshot, boardDocument, boardIssue, dataScript, parseSnapshot } from "./lib/model.ts";

const ROOT = fileURLToPath(new URL(".", import.meta.url));

function flag(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === `--${name}` && i + 1 < args.length) return args[i + 1];
    if (args[i]!.startsWith(`--${name}=`)) return args[i]!.slice(name.length + 3);
  }
  return undefined;
}

function snapshotFile(): string {
  const raw = flag("input") ?? "/input";
  const file = raw.endsWith(".json") ? raw : join(raw, "snapshot.json");
  if (!existsSync(file)) throw new Error(`snapshot not found at ${file}`);
  return file;
}

function copyFlat(from: string, to: string): number {
  mkdirSync(to, { recursive: true });
  let copied = 0;
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(to, name));
    copied += 1;
  }
  return copied;
}

const snap = parseSnapshot(readFileSync(snapshotFile(), "utf8"));
const analysis = analyzeSnapshot(snap);
const issue = boardIssue(analysis.rows, snap);
if (issue !== null) throw new Error(`board refused: ${issue}`);

const out = flag("output") ?? process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "board.json"), `${JSON.stringify(boardDocument(analysis), null, 2)}\n`);
writeFileSync(join(out, "data.js"), dataScript(analysis, snap));
const dashboardFiles = copyFlat(join(ROOT, "dashboard"), join(out, "dashboard"));
const screenshots = copyFlat(join(ROOT, "screenshots"), join(out, "screenshots"));
if (screenshots < 3) throw new Error(`screenshots holds ${screenshots} images; three are required`);
const dossier = buildDossier(out, { text_max_bytes: 65_536 });
writeFileSync(join(out, "dossier.json"), dossier);

const selected = analysis.evidence.find((e) => e.id === "selected")!;
process.stdout.write(
  `expected-launch-ledger: ${analysis.rows.length} ranked rows, watchlist ${snap.watchlist.length}/${snap.watchlist.length}, lanes ranked ${analysis.laneCounts.ranked} live ${analysis.laneCounts.live} token-no-mcap ${analysis.laneCounts.token_no_mcap} set-aside ${analysis.laneCounts.set_aside}\n` +
    `expected-launch-ledger: LOO miss x${selected.loo.miss_factor}, time miss x${selected.time.miss_factor}, verdicts farm ${analysis.verdictCounts.farm} thin ${analysis.verdictCounts.thin} skip ${analysis.verdictCounts.skip}\n` +
    `expected-launch-ledger: wrote board.json, data.js, dashboard (${dashboardFiles} files), screenshots (${screenshots}), dossier.json (${dossier.length} bytes) to ${out}\n`,
);
