import { runGate1 } from "./gate1-schema.ts";
import { runGate2 } from "./gate2-formulas.ts";
import { runGate3 } from "./gate3-pii.ts";
import { runGate4 } from "./gate4-text-only.ts";
import { listRepoFiles, type GateResult } from "./repo.ts";

// All gates always run, so one report shows every problem.
export function runGates(root: string): GateResult[] {
  const files = listRepoFiles(root);
  const gate1 = runGate1(files);
  return [
    gate1.result,
    runGate2(gate1.exercises, gate1.invalidExercises),
    runGate3(files),
    runGate4(files),
  ];
}

// File names come from pull requests; escape control characters so that they
// cannot forge log lines or GitHub workflow commands.
const printable = (text: string) =>
  text.replace(/[\x00-\x1F\x7F-\x9F\u2028\u2029]/g, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

export function formatResult({ gate, name, scope, findings }: GateResult) {
  const status = findings.length === 0 ? "PASS" : "FAIL";
  return [
    `${status} gate ${gate}: ${name} (${scope})`,
    ...findings.map(({ file, path, cause }) =>
      printable(`     ${file} → ${path} → ${cause}`),
    ),
  ].join("\n");
}
