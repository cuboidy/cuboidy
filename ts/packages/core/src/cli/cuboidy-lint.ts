#!/usr/bin/env node
import { formatDiagnostic, runLint } from './lint-runner.js';
import type { ReferenceScope } from '../package-loader.js';

// CLI shell for `cuboidy-lint <dir> [--strict] [--references=…]`. All real work lives in
// lint-runner.ts so the CLI surface (argv parsing, stdout writing,
// process.exit) can stay small and the runtime logic stays testable
// without spawning a subprocess.

interface Args {
  dir: string;
  strict: boolean;
  references: ReferenceScope;
}

const SCOPES: readonly ReferenceScope[] = ['package', 'none', 'any'];

// `{ error }`, not `null`, so a usage mistake is DIAGNOSED. Every other CLI
// here says what was wrong before printing the help; this one printed the
// help alone and left you to spot the difference, which is the least useful
// moment to be terse.
function parseArgs(
  argv: readonly string[],
): Args | { help: true } | { error: string } {
  const positional: string[] = [];
  let strict = false;
  let references: ReferenceScope = 'package';
  for (const a of argv) {
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--strict') strict = true;
    else if (a.startsWith('--references=')) {
      const v = a.slice('--references='.length);
      if (!(SCOPES as readonly string[]).includes(v)) {
        return { error: `--references must be one of ${SCOPES.join(', ')}, got "${v}"` };
      }
      references = v as ReferenceScope;
    } else if (a.startsWith('-')) return { error: `unknown flag "${a}"` };
    else positional.push(a);
  }
  if (positional.length === 0) return { error: 'expected a model directory' };
  if (positional.length > 1) {
    return { error: `expected one directory, got ${positional.length}` };
  }
  return { dir: positional[0]!, strict, references };
}

const HELP_TEXT =
  'Usage: cuboidy-lint <dir> [--strict] [--references=package|none|any]\n' +
  '\n' +
  'Lint a cuboidy model directory. Reads <dir>/cuboidy.json (REQUIRED —\n' +
  'SPEC §3) plus the geometry it references, or writes inline (§6.13),\n' +
  'then runs the structural parsers, the voxel lint rules (W01-W05,\n' +
  'H01-H02) and cross-file validation. Diagnostics in SPEC §11.7 format.\n' +
  '\n' +
  'Options:\n' +
  '  --strict      treat warnings as errors for exit code\n' +
  '  --references=package|none|any\n' +
  '                which referenced files to read, as the loader that will\n' +
  '                read the model does (SPEC §8). package (default): only\n' +
  '                inside <dir>; a reference above it is reported missing.\n' +
  '                none: the manifest alone, for a model that travels as one\n' +
  '                file. any: follow ../ too, for a model that shares a\n' +
  '                palette above its folder\n' +
  '  --help, -h    show this message\n' +
  '\n' +
  'Exit codes:\n' +
  '  0  no errors (warnings/hints may be present)\n' +
  '  1  one or more errors (or warnings under --strict)\n' +
  '  2  CLI usage error (missing required file, bad arguments)\n';

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if ('error' in parsed) {
    process.stderr.write(`cuboidy-lint: ${parsed.error}

${HELP_TEXT}`);
    return 2;
  }
  if ('help' in parsed) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  const result = await runLint(parsed.dir, {
    strict: parsed.strict,
    references: parsed.references,
  });
  for (const fd of result.diagnostics) {
    process.stdout.write(formatDiagnostic(fd) + '\n');
  }
  return result.exitCode;
}

main()
  .then((code) => process.exit(code))
  .catch((e: unknown) => {
    const msg = e instanceof Error ? e.stack ?? e.message : String(e);
    process.stderr.write(`cuboidy-lint: ${msg}\n`);
    process.exit(2);
  });
