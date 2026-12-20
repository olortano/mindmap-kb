// Runs the four gates over a git work tree: node scripts/check.ts [--root <dir>]
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { formatResult, runGates } from "./lib/gates.ts";

const { values } = parseArgs({ options: { root: { type: "string" } } });
const root = values.root ?? fileURLToPath(new URL("..", import.meta.url));

const results = runGates(root);
for (const result of results) console.log(formatResult(result));

const problems = results.reduce((sum, r) => sum + r.findings.length, 0);
console.log(problems === 0 ? "\nAll gates passed." : `\n${problems} problem(s).`);
process.exitCode = problems === 0 ? 0 : 1;
