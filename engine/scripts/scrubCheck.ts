// NeutronTrader engine - scrub guard for the public repo.
//
// The engine holds code ported from a private project. Before anything under
// engine/ is committed, this check fails on:
//   - any Solana (base58, 32-44 chars) or EVM (0x + 40 hex) address that is not
//     on the reviewed list in scripts/scrub-allow.txt (public program ids, token
//     mints, quote placeholders, public third-party fixture data);
//   - home-directory paths, email addresses, PEM blocks, 64-number keypair
//     arrays, and literal secrets assigned to key/secret/token names;
//   - research figures in comments that read like private study results
//     ("58% up", "(n 83)", "t about 2", "18 of 51 entries", "+0.53% per trade");
//   - any address that also appears in a private file named in
//     SCRUB_PRIVATE_FILES (colon-separated paths, e.g. a wallet list or .env),
//     unless scrub-allow.txt marks it public with a leading '!' (for example a
//     labelled exchange hot wallet used as a quote placeholder).
// Usage: bun run scripts/scrubCheck.ts [--write-allow]

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const ALLOW_PATH = join(import.meta.dir, 'scrub-allow.txt');
const SKIP_DIRS = new Set(['node_modules', '.git']);
const SKIP_ROOT_DIRS = new Set(['data']); // the engine's runtime data folder; src/data/ is code and is scanned
const SCAN_EXT = /\.(ts|js|json|md|txt)$/;

export const ADDRESS_RE = /0x[0-9a-fA-F]{40}|(?<![0-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![0-9A-Za-z])/g;

export interface Finding {
  file: string;
  line: number;
  kind: string;
  text: string;
}

const RULES: ReadonlyArray<{ kind: string; re: RegExp }> = [
  { kind: 'home-path', re: /\/home\/[a-z_][a-z0-9_-]*/ },
  { kind: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.(com|net|org|io|cz|dev|app|xyz)\b/ },
  { kind: 'pem', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'keypair-array', re: /\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/ },
  { kind: 'research-figure', re: /\/\/.*(\d+(\.\d+)?% up\b|\(n \d+|\bt about \d|\b\d+ of \d+ (entries|runs|trades|rides|launches)\b|[+-]\d+(\.\d+)?% (per|a) (trade|ride)\b)/i },
  { kind: 'literal-secret', re: /(api[_-]?key|secret|private[_-]?key|token|password)\s*[:=]\s*['"`](?!0x[0-9a-fA-F]{40}['"`])[A-Za-z0-9_\-]{20,}['"`]/i },
];

export function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || (dir === ROOT && SKIP_ROOT_DIRS.has(name))) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listFiles(p));
    else if (SCAN_EXT.test(name) && !p.endsWith('scrub-allow.txt')) out.push(p);
  }
  return out;
}

export function scanText(file: string, text: string, allow: ReadonlySet<string>, privateAddrs: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      const m = line.match(rule.re);
      if (m) findings.push({ file, line: i + 1, kind: rule.kind, text: m[0] });
    }
    for (const m of line.matchAll(ADDRESS_RE)) {
      const addr = m[0];
      if (privateAddrs.has(addr.toLowerCase()) && !allow.has(`!${addr}`)) findings.push({ file, line: i + 1, kind: 'private-address', text: addr });
      else if (!allow.has(addr) && !allow.has(`!${addr}`)) findings.push({ file, line: i + 1, kind: 'unreviewed-address', text: addr });
    }
  });
  return findings;
}

function loadPrivateAddrs(): Set<string> {
  const out = new Set<string>();
  for (const p of (process.env.SCRUB_PRIVATE_FILES ?? '').split(':').filter(Boolean)) {
    if (!existsSync(p)) continue;
    for (const m of readFileSync(p, 'utf8').matchAll(ADDRESS_RE)) out.add(m[0].toLowerCase());
  }
  return out;
}

function main(): void {
  const files = listFiles(ROOT).filter((f) => !f.endsWith('scrubCheck.ts'));
  const allow = new Set(existsSync(ALLOW_PATH) ? readFileSync(ALLOW_PATH, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : []);
  if (process.argv.includes('--write-allow')) {
    const found = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(ADDRESS_RE)) found.add(m[0]);
    writeFileSync(ALLOW_PATH, `# Reviewed public addresses and address-like strings (scrubCheck.ts). One per line.\n${[...found].sort().join('\n')}\n`);
    console.log(`wrote ${found.size} entries to ${relative(ROOT, ALLOW_PATH)} - review every new line before committing`);
    return;
  }
  const privateAddrs = loadPrivateAddrs();
  const findings = files.flatMap((f) => scanText(relative(ROOT, f), readFileSync(f, 'utf8'), allow, privateAddrs));
  for (const f of findings) console.log(`${f.file}:${f.line} ${f.kind} ${f.text}`);
  if (findings.length > 0) {
    console.log(`scrub check FAILED: ${findings.length} finding(s)`);
    process.exit(1);
  }
  console.log(`scrub check passed: ${files.length} files, ${allow.size} reviewed addresses, ${privateAddrs.size} private addresses compared`);
}

if (import.meta.main) main();
