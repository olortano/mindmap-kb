// Gate 2: dry-runs every exercise formula over all min/mid/max combinations
// and 20 seeded draws.
import type { Exercise, Parameter } from "../../schema/index.ts";
import { FormulaError, parseFormula, type Formula } from "./expression.ts";
import type { Finding, GateResult } from "./repo.ts";

const RANDOM_DRAWS = 20;

export function runGate2(
  exercises: { file: string; data: Exercise }[],
  skipped: number,
): GateResult {
  const findings: Finding[] = [];
  let evaluations = 0;

  for (const { file, data } of exercises) {
    const report = (path: string, cause: string) =>
      findings.push({ file, path, cause });
    const source = data.answer.formula;
    const parameters = data.parameters;

    let formula: Formula;
    try {
      formula = parseFormula(source);
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      report("$.answer.formula", `${error.message} in "${source}"`);
      continue;
    }

    const declared = new Set(parameters.map((parameter) => parameter.name));
    const missing = [...formula.variables].filter((v) => !declared.has(v));
    for (const name of missing) {
      report(
        "$.answer.formula",
        `formula uses "${name}", which is not a declared parameter`,
      );
    }
    parameters.forEach(({ name }, index) => {
      if (!formula.variables.has(name)) {
        report(
          `$.parameters[${index}]`,
          `parameter "${name}" is never used in the formula "${source}"`,
        );
      }
    });
    if (missing.length > 0) continue;

    const samples = [...boundarySamples(parameters), ...seededDraws(data)];
    const failures = new Map<string, { first: string; count: number }>();
    for (const { label, values } of samples) {
      evaluations++;
      try {
        formula.evaluate(values);
      } catch (error) {
        if (!(error instanceof FormulaError)) throw error;
        const seen = failures.get(error.message);
        if (seen) {
          seen.count++;
        } else {
          const inputs = [...values].map(([k, v]) => `${k}=${v}`).join(", ");
          failures.set(error.message, {
            first: `${inputs} (${label})`,
            count: 1,
          });
        }
      }
    }
    // One root cause can produce many messages, e.g. ln(-3), ln(-2), ln(-1).
    const [firstFailure] = failures;
    if (firstFailure) {
      const [message, { first }] = firstFailure;
      const total = [...failures.values()].reduce((sum, f) => sum + f.count, 0);
      report(
        "$.answer.formula",
        `${message} at ${first} in "${source}"; ${total} of ${samples.length} samples fail`,
      );
    }
  }

  return {
    gate: 2,
    name: "numeric formula dry-run",
    scope: `${exercises.length} exercise(s), ${evaluations} evaluations${skipped ? `, ${skipped} skipped because gate 1 rejected them` : ""}`,
    findings,
  };
}

type Sample = { label: string; values: Map<string, number> };

function* boundarySamples(parameters: Parameter[]): Generator<Sample> {
  for (let code = 0; code < 3 ** parameters.length; code++) {
    const labels: string[] = [];
    const values = new Map<string, number>();
    parameters.forEach((parameter, index) => {
      const steps = stepCount(parameter);
      const [label, step] = (
        [
          ["min", 0],
          ["mid", Math.floor(steps / 2)],
          ["max", steps],
        ] as const
      )[Math.floor(code / 3 ** index) % 3]!;
      labels.push(label);
      values.set(parameter.name, valueAt(parameter, step));
    });
    yield { label: `boundary ${labels.join("/")}`, values };
  }
}

function* seededDraws({ id, parameters }: Exercise): Generator<Sample> {
  const random = seededRandom(id);
  for (let draw = 1; draw <= RANDOM_DRAWS; draw++) {
    const values = new Map(
      parameters.map((parameter) => [
        parameter.name,
        valueAt(
          parameter,
          Math.floor(random() * (stepCount(parameter) + 1)),
        ),
      ]),
    );
    yield { label: `seeded draw ${draw}`, values };
  }
}

const stepCount = ({ min, max, step }: Parameter) =>
  Math.round((max - min) / step);

// Rounds to the decimals used in the bounds, so 3 steps of 0.1 give 0.3 and
// not 0.30000000000000004. Otherwise x - 0.3 would miss its zero.
export function valueAt({ min, step }: Parameter, index: number): number {
  const decimals = Math.max(decimalPlaces(min), decimalPlaces(step));
  return Number((min + index * step).toFixed(Math.min(100, decimals)));
}

function decimalPlaces(value: number): number {
  const [mantissa = "", exponent = "0"] = String(value).split("e");
  const fraction = mantissa.split(".")[1] ?? "";
  return Math.max(0, fraction.length - Number(exponent));
}

// FNV-1a hash of the exercise id feeding mulberry32.
function seededRandom(seed: string): () => number {
  let state = 0x811c9dc5;
  for (const byte of Buffer.from(seed)) {
    state = Math.imul(state ^ byte, 0x01000193);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
