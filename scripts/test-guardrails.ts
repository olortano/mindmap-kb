// Proves that the gates accept good content and reject bad content.
// Every case runs on a throwaway copy of fixtures/valid in a temp directory;
// binary inputs are generated there and never exist in this repo.
import { execFile, execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { schemas } from "../schema/index.ts";
import { parseFormula } from "./lib/expression.ts";
import { scanText, type PiiRule } from "./lib/gate3-pii.ts";
import { runGates } from "./lib/gates.ts";

// A git hook exports GIT_DIR, which would redirect the sandbox repos.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SUBJECT = "subjects/classical-mechanics";
const TOPIC = `${SUBJECT}/topics/newton-second-law.json`;
const EXERCISE = `${SUBJECT}/exercises/braking-force.json`;
const GLOSSARY = `${SUBJECT}/glossary.json`;
const MAP = `${SUBJECT}/subject.json`;

const temp = mkdtempSync(join(tmpdir(), "mindmap-kb-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));

let passed = 0;
let failed = 0;
function record(name: string, problems: string[], evidence: string[] = []) {
  if (problems.length === 0) passed++;
  else failed++;
  console.log(`${problems.length === 0 ? "PASS" : "FAIL"} ${name}`);
  for (const line of evidence) console.log(`     ${line}`);
  for (const line of problems) console.log(`     !! ${line}`);
}

let sandboxes = 0;
function sandbox(edit: (dir: string) => void = () => {}): string {
  const dir = join(temp, String(sandboxes++));
  cpSync(join(ROOT, "fixtures/valid"), dir, { recursive: true });
  edit(dir);
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  // --force: a personal global gitignore must not hide a test file.
  execFileSync("git", ["add", "--all", "--force"], { cwd: dir });
  return dir;
}

function write(dir: string, file: string, content: string | Buffer) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
}

function edit(dir: string, file: string, change: (json: any) => void) {
  const json = JSON.parse(readFileSync(join(dir, file), "utf8"));
  change(json);
  write(dir, file, JSON.stringify(json));
}

function runCli(dir: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [join(ROOT, "scripts/check.ts"), "--root", dir],
      (error, stdout, stderr) =>
        resolve({
          code: error ? Number(error.code ?? 1) : 0,
          output: stdout + stderr,
        }),
    );
  });
}

// Minimal but genuine PDF bytes, including the customary binary marker.
const PDF = Buffer.from(
  "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  "latin1",
);

async function testFixtures() {
  console.log("\n# Fixtures, through the real command line\n");

  const cases = [
    {
      fixture: "pii-email.json",
      target: `${SUBJECT}/topics/pii-email.json`,
      gate: 3,
      expected: "$.body.en → email address",
    },
    {
      fixture: "pii-lecturer.json",
      target: `${SUBJECT}/topics/pii-lecturer.json`,
      gate: 3,
      expected: "$.body.pl → academic title or teaching role",
    },
    {
      fixture: "missing-source.json",
      target: `${SUBJECT}/topics/missing-source.json`,
      gate: 1,
      expected: "$.sourceRef → required field is missing",
    },
    {
      fixture: "bad-formula.json",
      target: `${SUBJECT}/exercises/bad-formula.json`,
      gate: 2,
      expected: "$.answer.formula → division by zero: (t - 1) = 0",
    },
    {
      fixture: undefined,
      target: `${SUBJECT}/topics/lecture.pdf`,
      gate: 4,
      expected: "(extension) → .pdf is a forbidden document or slides format",
    },
  ];

  const [valid, ...invalid] = await Promise.all([
    runCli(join(ROOT, "fixtures/valid")),
    ...cases.map(({ fixture, target }) =>
      runCli(
        sandbox((dir) =>
          write(
            dir,
            target,
            fixture
              ? readFileSync(join(ROOT, "fixtures/invalid", fixture))
              : PDF,
          ),
        ),
      ),
    ),
  ]);

  const validLines = valid!.output.split("\n").filter(Boolean);
  const passes = validLines.filter((line) => line.startsWith("PASS gate"));
  record(
    "fixtures/valid/ is accepted by all 4 gates (exit 0)",
    valid!.code === 0 && passes.length === 4 ? [] : validLines,
    passes,
  );

  cases.forEach(({ fixture, target, gate, expected }, index) => {
    const { code, output } = invalid[index]!;
    const lines = output.split("\n");
    const failing = lines.flatMap(
      (line) => /^FAIL gate (\d)/.exec(line)?.[1] ?? [],
    );
    const evidence = lines.filter((line) => line.includes("→"));
    const problems: string[] = [];
    if (code !== 1) problems.push(`expected exit code 1, got ${code}`);
    if (failing.join() !== String(gate)) {
      problems.push(
        `expected only gate ${gate} to fail, got [${failing}]\n${output}`,
      );
    }
    if (!evidence.some((line) => line.includes(`${target} → ${expected}`))) {
      problems.push(`expected the error "${target} → ${expected}"`);
    }
    record(
      `${fixture ? `fixtures/invalid/${fixture}` : "lecture.pdf generated in a temp dir"} is rejected by gate ${gate} only (exit ${code})`,
      problems,
      evidence.map((line) => line.trim()),
    );
  });

  const covered = cases.flatMap(({ fixture }) => fixture ?? []).sort();
  const present = readdirSync(join(ROOT, "fixtures/invalid")).sort();
  record(
    "every file in fixtures/invalid/ has an expectation above",
    covered.join() === present.join()
      ? []
      : [`present: ${present}; covered: ${covered}`],
  );
}

type Mutation = [
  name: string,
  gate: 1 | 2 | 3 | 4,
  cause: RegExp,
  mutate: (dir: string) => void,
];

function testMutations() {
  const node = (id: string, parentId: string | null) => ({
    id,
    parentId,
    label: { pl: id, en: id },
  });
  const formula =
    (source: string, parameters?: object[]) => (dir: string) =>
      edit(dir, EXERCISE, (json) => {
        json.answer.formula = source;
        if (!parameters) return;
        json.parameters = parameters;
        const prompt = parameters
          .map((p) => `{{${(p as { name: string }).name}}}`)
          .join(" ");
        json.prompt = { pl: prompt, en: prompt };
      });
  const range = (name: string, type: string, min: number, max: number, step: number) =>
    ({ name, type, min, max, step, unit: "1" });
  const note = (text: string) => (dir: string) =>
    edit(dir, TOPIC, (json) => (json.sourceRef.note = text));
  const body = (text: string) => (dir: string) =>
    edit(dir, TOPIC, (json) => (json.body.en = text));
  const email = ["jan.testowy", "example.com"].join("@");

  const mutations: Mutation[] = [
    ["invalid JSON", 1, /invalid JSON/, (d) => write(d, TOPIC, "{")],
    ["schemaVersion 2", 1, /expected 1/, (d) => edit(d, TOPIC, (j) => (j.schemaVersion = 2))],
    ["missing schemaVersion", 1, /required field is missing/, (d) => edit(d, GLOSSARY, (j) => delete j.schemaVersion)],
    ["extra personal-data field", 1, /unknown field\(s\) "author"/, (d) => edit(d, TOPIC, (j) => (j.author = "x"))],
    ["extra nested field", 1, /unknown field\(s\) "page"/, (d) => edit(d, TOPIC, (j) => (j.sourceRef.page = 1))],
    ["glossary term without sourceRef", 1, /required field is missing/, (d) => edit(d, GLOSSARY, (j) => delete j.terms[0].sourceRef)],
    ["exercise without sourceRef", 1, /required field is missing/, (d) => edit(d, EXERCISE, (j) => delete j.sourceRef)],
    ["unknown sourceRef type", 1, /own-words/, (d) => edit(d, TOPIC, (j) => (j.sourceRef.type = "lecture"))],
    ["blank note", 1, /where the content comes from/, note(" \n ")],
    ["note: TODO", 1, /where the content comes from/, note("todo: find the source")],
    ["note: lecture slides", 1, /where the content comes from/, note("Based on lecture_slides, week 3")],
    ["note: slajdy", 1, /where the content comes from/, note("Na podstawie SLAJDÓW z wykładu")],
    ["http:// url", 1, /https/, (d) => edit(d, TOPIC, (j) => (j.sourceRef.url = "http://example.com"))],
    ["missing English text", 1, /required field is missing/, (d) => edit(d, TOPIC, (j) => delete j.title.en)],
    ["id differs from file name", 1, /must equal its file name/, (d) => edit(d, TOPIC, (j) => (j.id = "other"))],
    ["missing subject.json", 1, /required file is missing/, (d) => rmSync(join(d, MAP))],
    ["JSON outside the layout", 1, /unexpected location/, (d) => write(d, `${SUBJECT}/notes/x.json`, "{}")],
    ["duplicate glossary term id", 1, /duplicate glossary term id/, (d) => edit(d, GLOSSARY, (j) => j.terms.push(j.terms[0]))],
    ["unknown glossary reference", 1, /glossary term "nope" does not exist/, (d) => edit(d, TOPIC, (j) => j.glossaryIds.push("nope"))],
    ["exercise for an unknown topic", 1, /topic "nope" does not exist/, (d) => edit(d, EXERCISE, (j) => (j.topicId = "nope"))],
    ["mind-map node with an unknown topic", 1, /refers to topic "nope"/, (d) => edit(d, MAP, (j) => (j.mindMap.nodes[2].topicId = "nope"))],
    ["mind-map node with an unknown parent", 1, /refers to parent "nope"/, (d) => edit(d, MAP, (j) => (j.mindMap.nodes[2].parentId = "nope"))],
    ["duplicate mind-map node id", 1, /duplicate node id/, (d) => edit(d, MAP, (j) => j.mindMap.nodes.push(node("dynamics", "mechanics")))],
    ["second mind-map root", 1, /exactly one root/, (d) => edit(d, MAP, (j) => j.mindMap.nodes.push(node("second", null)))],
    ["mind-map cycle", 1, /its own ancestor/, (d) => edit(d, MAP, (j) => j.mindMap.nodes.push(node("a", "b"), node("b", "a")))],
    ["placeholder missing in English", 1, /missing from the "en" prompt/, (d) => edit(d, EXERCISE, (j) => (j.prompt.en = j.prompt.en.replace("{{t}}", "two")))],
    ["undeclared placeholder", 1, /\{\{x\}\} is not a declared parameter/, (d) => edit(d, EXERCISE, (j) => (j.prompt.pl += " {{x}}"))],
    ["malformed placeholder", 1, /malformed placeholder/, (d) => edit(d, EXERCISE, (j) => (j.prompt.pl += " {{ m }}"))],
    ["duplicate parameter", 1, /duplicate parameter "m"/, (d) => edit(d, EXERCISE, (j) => j.parameters.push(j.parameters[0]))],
    ["parameter shadowing a constant", 1, /built-in/, formula("2 * sqrt", [range("sqrt", "int", 1, 5, 1)])],
    ["min above max", 1, /must be greater than min/, (d) => edit(d, EXERCISE, (j) => (j.parameters[0].min = 9000))],
    ["step that misses max", 1, /evenly/, (d) => edit(d, EXERCISE, (j) => (j.parameters[0].step = 700))],
    ["int parameter with a fractional step", 1, /int/, (d) => edit(d, EXERCISE, (j) => (j.parameters[0].step = 0.5))],
    ["zero tolerance", 1, />0/, (d) => edit(d, EXERCISE, (j) => (j.answer.tolerance.value = 0))],

    ["syntax error", 2, /parse error at column 12/, formula("m * v / t +")],
    ["implicit multiplication", 2, /parse error/, formula("2m * v / t")],
    ["JavaScript in a formula", 2, /parse error/, formula("m * v / t; process.exit()")],
    ["function off the allowlist", 2, /unknown function "constructor"/, formula("constructor(m) * v / t")],
    ["wrong number of arguments", 2, /takes 1 argument/, formula("sqrt(m, v) / t")],
    ["undeclared parameter", 2, /uses "g", which is not a declared/, formula("m * v / t + g")],
    ["unused parameter", 2, /"t" is never used/, formula("m * v")],
    ["NaN", 2, /sqrt\(-.*gives NaN/, formula("sqrt(t - m) * v")],
    ["Infinity", 2, /gives Infinity/, formula("exp(m) * v / t")],
    ["division by zero hidden by a second division", 2, /division by zero: x = 0/, formula("1 / (1 / x)", [range("x", "int", 0, 4, 1)])],
    ["zero only at min/max of two parameters", 2, /division by zero.*boundary/, formula("1 / (a + b)", [range("a", "int", -5, 1, 1), range("b", "int", -1, 5, 1)])],
    ["zero at a decimal midpoint", 2, /division by zero.*boundary mid/, formula("1 / (x - 0.3)", [range("x", "float", 0, 0.6, 0.1)])],
    ["zero found only by seeded draws", 2, /division by zero.*seeded draw/, formula("1 / (x - 1)", [range("x", "int", 0, 4, 1)])],

    ["email with an escaped @", 3, /email address/, (d) => write(d, TOPIC, readFileSync(join(d, TOPIC), "utf8").replace("A net force", email.replace("@", "\\u0040")))],
    ["email in a duplicate JSON key", 3, /line 2 → email address/, (d) => write(d, TOPIC, readFileSync(join(d, TOPIC), "utf8").replace("{", `{\n"id": "${email}",`))],
    ["email in Markdown", 3, /line 3 → email address/, (d) => write(d, "README.md", `# Title\n\nWrite to ${email}\n`)],
    ["email in a file name", 3, /\(file name\) → email address/, (d) => write(d, `${email}.md`, "text")],
    ["phone number in a topic", 3, /phone number/, body(["600", "100", "200"].join(" "))],

    ["slides (.pptx)", 4, /\.pptx is a forbidden document/, (d) => write(d, "deck.pptx", "x")],
    ["old Word file (.doc)", 4, /\.doc is a forbidden document/, (d) => write(d, "notes.doc", "x")],
    ["spreadsheet (.xlsx)", 4, /\.xlsx is a forbidden document/, (d) => write(d, "data.xlsx", "x")],
    ["upper-case .PDF", 4, /\.pdf is a forbidden document/, (d) => write(d, "SCAN.PDF", PDF)],
    ["PNG image", 4, /\.png is a forbidden image/, (d) => write(d, "a.png", "x")],
    ["SVG image", 4, /\.svg is a forbidden image/, (d) => write(d, "a.svg", "<svg/>")],
    ["ZIP archive", 4, /\.zip is a forbidden archive/, (d) => write(d, "a.zip", "x")],
    ["unknown extension", 4, /not on the text allowlist/, (d) => write(d, "a.bin", "x")],
    ["PDF renamed to .md", 4, /not valid UTF-8/, (d) => write(d, "a.md", PDF)],
    ["ASCII-only PDF renamed to .md", 4, /PDF renamed/, (d) => write(d, "a.md", "%PDF-1.4\n")],
    ["NUL byte in text", 4, /control character 0x00/, (d) => write(d, "a.md", "a\0b")],
    ["non-UTF-8 JSON", 4, /not valid UTF-8/, (d) => write(d, "a.json", Buffer.from('"\xB1"', "latin1"))],
    ["JSON over 256 KB", 4, /limit is 262144/, (d) => write(d, "a.json", `"${"x".repeat(256 * 1024)}"`)],
    ["image embedded as a data: URI", 4, /embedded base64/, body(`data:image/png${";base64,"}AAAA`)],
    ["Markdown next to content", 4, /cannot carry a sourceRef/, (d) => write(d, `${SUBJECT}/notes.md`, "text")],
    ["symbolic link", 4, /symbolic link/, (d) => symlinkSync("/etc/hosts", join(d, "a.md"))],
  ];

  console.log("\n# One defect at a time, each must fail exactly one gate\n");
  for (const [name, gate, cause, mutate] of mutations) {
    const failing = runGates(sandbox(mutate)).filter((r) => r.findings.length);
    const lines = failing.flatMap((r) =>
      r.findings.map((f) => `gate ${r.gate}: ${f.file} → ${f.path} → ${f.cause}`),
    );
    const ok =
      failing.length === 1 &&
      failing[0]!.gate === gate &&
      lines.some((line) => cause.test(line));
    record(
      `gate ${gate}: ${name}`,
      ok ? [] : [`expected gate ${gate} with ${cause}, got:`, ...lines],
    );
  }

  const limit = sandbox((d) =>
    write(d, "a.json", `"${"x".repeat(256 * 1024 - 2)}"`),
  );
  record(
    "JSON of exactly 256 KB is accepted",
    runGates(limit).flatMap((r) => r.findings.map((f) => f.cause)),
  );
}

// PII samples are assembled at run time, because gate 3 scans this file too.
function testPiiScanner() {
  console.log("\n# PII scanner: what it must and must not flag\n");
  const person = "Jan Testowy";
  const digits = (separator: string, ...groups: string[]) =>
    groups.join(separator);
  const flagged: [PiiRule, string][] = [
    ["email", `jan.testowy${"@"}uczelnia.example.pl`],
    ["email", `jan${"\uFF20"}example.com`],
    ["email", `jan ${"(at)"} example ${"(dot)"} com`],
    ["email", `jan${"[małpa]"}example.pl`],
    ["phone", `+48 ${digits(" ", "600", "100", "200")}`],
    ["phone", `+48${digits("", "600", "100", "200")}`],
    ["phone", `0048 ${digits(" ", "600", "100", "200")}`],
    ["phone", digits("-", "600", "100", "200")],
    ["phone", digits("", "600", "100", "200")],
    ["phone", digits("\u00A0", "600", "100", "200")],
    ["phone", digits(" ", "22", "600", "10", "20")],
    ["phone", digits(" ", "(22)", "600", "10", "20")],
    ["phone", `tel. ${digits("", "600", "1002")}`],
    ["phone", `+44 ${digits(" ", "20", "7946", "0958")}`],
    ["phone", `+1 ${digits(" ", "(555)", "010-0199")}`],
    ["lecturer", `dr ${person}`],
    ["lecturer", `dr. ${"Testowy"}`],
    ["lecturer", `dr\u00A0${person}`],
    ["lecturer", `dr hab. ${person}`],
    ["lecturer", `Prof. dr hab. inż. ${person}`],
    ["lecturer", `dr hab. n. med. ${person}`],
    ["lecturer", `mgr ${"Anna Testowa-Nowa"}`],
    ["lecturer", `MGR INŻ. ${person.toUpperCase()}`],
    ["lecturer", `inż.${person}`],
    ["lecturer", `prof. ${"J. Testowy"}`],
    ["lecturer", `prowadzący: ${person}`],
    ["lecturer", `Prowadząca zajęcia – ${"Anna Testowa"}`],
    ["lecturer", `Prowadzący ${person}`],
    ["lecturer", `wykładowca: ${"Testowy"}`],
    ["lecturer", `Wykładowca:\n${person}`],
    ["lecturer", `Lecturer: ${person}`],
    ["lecturer", `prof. ${"Stefan Testowy"}`],
    ["lecturer", `dr ${"Banach"}`],
    ["lecturer", `Δv = 2 m/s, dr ${person}`],
  ];
  const clean = [
    "Prędkość światła wynosi 299 792 458 m/s.",
    "Elektrownia ma moc 600 000 000 W.",
    "Populacja: 1 600 100 200 osób",
    "N = 6.02214076e23, k = 0.001234567890, q = +1.602176634",
    "ISBN 978-83-01-12345-6, s. 120-135",
    "https://doi.org/10.1000/600100200",
    "x+123456789012",
    "Kod binarny: 0010110101 oraz 0011 0101 1100 1010",
    "Tytuł zawodowy MGR INŻ. nadaje uczelnia",
    "pnpm@12.30.1 and actions/checkout@v7",
    "s(t) = sin(at) dt. Koniec",
    "prof. Albert Einstein, dr Feynman, prof. S. Banach",
    "prof. Maria Skłodowska-Curie",
    "W = ∫ F dr. Praca jest skalarem.",
    "dV = 4πr² dr. Objętość rośnie.",
    "Inżynieria Środowiska i Drgania",
    "Wykładowca prowadzi zajęcia. Student słucha.",
    "Halliday, Resnick, Walker, Fundamentals of Physics",
  ];
  const missed = flagged.filter(
    ([rule, text]) => !scanText(text).some((match) => match.rule === rule),
  );
  const size = 256 * 1024;
  const hostile = ["x", "a.", "dr ", "prof. n. ", "A. ", "0048 ", "(", "wykładowca "]
    .map((unit) => unit.repeat(size / unit.length))
    .concat(["tel", "dr", "wykładowca", "a@"].map((s) => s + " ".repeat(size)));
  record(
    `scans ${hostile.length} hostile 256 KB strings without stalling`,
    hostile.flatMap((text) => {
      const start = performance.now();
      scanText(text);
      const ms = Math.round(performance.now() - start);
      return ms < 2000 ? [] : [`"${text.slice(0, 12)}…" took ${ms} ms`];
    }),
  );
  record(
    `flags ${flagged.length} emails, phone numbers and lecturer names`,
    missed.map(([rule, text]) => `missed ${rule}: ${text}`),
  );
  record(
    `accepts ${clean.length} constants, citations, formulas and historical figures`,
    clean.flatMap((text) =>
      scanText(text).map((m) => `false ${m.rule} "${m.match}" in: ${text}`),
    ),
  );
}

function testFormulas() {
  console.log("\n# Formula evaluation\n");
  const expected: [string, number][] = [
    ["2 + 3 * 4", 14],
    ["(2 + 3) * 4", 20],
    ["10 - 4 - 3", 3],
    ["8 / 2 / 2", 2],
    ["2 ^ 3 ^ 2", 512],
    ["-2 ^ 2", -4],
    ["2 ^ -1", 0.5],
    ["2 * -x", -6],
    ["1.5e3 + 1E-1", 1500.1],
    ["sqrt(x * 12) + abs(-1)", 7],
    ["max(1, min(x, 5))", 3],
    ["sin(pi / 2) + ln(e)", 2],
    ["atan2(1, 1) * 4 - pi", 0],
  ];
  record(
    `${expected.length} formulas follow the usual precedence and functions`,
    expected.flatMap(([source, value]) => {
      const actual = parseFormula(source).evaluate(new Map([["x", 3]]));
      return Math.abs(actual - value) < 1e-12
        ? []
        : [`${source} = ${actual}, expected ${value}`];
    }),
  );
}

function testJsonSchemas() {
  console.log("\n# Generated JSON Schemas (Draft 2020-12)\n");
  const ajv = new Ajv2020({ allErrors: true });
  const load = (file: string) =>
    JSON.parse(readFileSync(join(ROOT, file), "utf8"));

  const openObjects: string[] = [];
  const findOpenObjects = (value: any, path: string) => {
    if (value === null || typeof value !== "object") return;
    if (value.type === "object" && value.additionalProperties !== false) {
      openObjects.push(path);
    }
    for (const key of Object.keys(value)) {
      findOpenObjects(value[key], `${path}/${key}`);
    }
  };
  const validators = Object.fromEntries(
    Object.keys(schemas).map((kind) => {
      const schema = load(`schema/${kind}.schema.json`);
      findOpenObjects(schema, kind);
      return [kind, ajv.compile(schema)];
    }),
  );
  record("every object forbids additional properties", openObjects);

  const documents: [string, string, boolean][] = [
    ["subject", `fixtures/valid/${MAP}`, true],
    ["topic", `fixtures/valid/${TOPIC}`, true],
    ["glossary", `fixtures/valid/${GLOSSARY}`, true],
    ["exercise", `fixtures/valid/${EXERCISE}`, true],
    ["topic", "fixtures/invalid/missing-source.json", false],
  ];
  record(
    "an independent validator (Ajv) accepts fixtures/valid and rejects missing-source.json",
    documents.flatMap(([kind, file, valid]) =>
      validators[kind]!(load(file)) === valid
        ? []
        : [`${file}: expected ${valid ? "valid" : "invalid"}`],
    ),
  );

  const topic = load(`fixtures/valid/${TOPIC}`);
  const withNote = (note: string) => ({
    ...topic,
    sourceRef: { ...topic.sourceRef, note },
  });
  record(
    "the note rule survives generation (TODO and slides rejected, landslide allowed)",
    [
      ...["TODO", "from the Slides", " "].filter((note) =>
        validators.topic!(withNote(note)),
      ),
      ...["Landslide Hazards, chapter 2"].filter(
        (note) => !validators.topic!(withNote(note)),
      ),
    ].map((note) => `wrong verdict for note "${note}"`),
  );
}

await testFixtures();
testMutations();
testPiiScanner();
testFormulas();
testJsonSchemas();

console.log(`\n${passed} passed, ${failed} failed.`);
process.exitCode = failed === 0 ? 0 : 1;
