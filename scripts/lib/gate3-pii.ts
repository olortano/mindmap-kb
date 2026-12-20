// Gate 3: scans every file, its path included, for emails, phone numbers and
// lecturer names. Matches are redacted in the output, because CI logs are public.
import {
  decodeUtf8,
  jsonStrings,
  parseJson,
  type Finding,
  type GateResult,
  type RepoFile,
} from "./repo.ts";

export type PiiRule = "email" | "phone" | "lecturer";
export type PiiMatch = { rule: PiiRule; match: string; index: number };

// Names that may follow an academic title. Single surnames are listed only
// when nobody is likely to share them with a present-day lecturer.
const HISTORICAL_FULL_NAMES = [
  "Albert Einstein",
  "Alan Turing",
  "Emmy Noether",
  "Enrico Fermi",
  "Erwin Schrödinger",
  "Isaac Newton",
  "John von Neumann",
  "Ludwig Boltzmann",
  "Maria Skłodowska-Curie",
  "Marie Curie",
  "Max Planck",
  "Niels Bohr",
  "Paul Dirac",
  "Richard Feynman",
  "Richard P. Feynman",
  "Stefan Banach",
  "Werner Heisenberg",
];
const HISTORICAL_SURNAMES = [
  "Einstein",
  "Feynman",
  "Heisenberg",
  "Schrödinger",
  "Skłodowska-Curie",
];

// The two PII fixtures must stay detectable without exempting their folder:
// only these exact synthetic strings are tolerated, and only in these files.
// They are assembled from parts so that this file passes its own scan.
const PINNED_FIXTURE_PII: { file: string; rule: PiiRule; match: string }[] = [
  {
    file: "fixtures/invalid/pii-email.json",
    rule: "email",
    match: ["jan.testowy", "example.com"].join("@"),
  },
  {
    file: "fixtures/invalid/pii-lecturer.json",
    rule: "lecturer",
    match: ["prowadzący:", "dr hab.", "Jan", "Testowy"].join(" "),
  },
];

// Repetitions are bounded: an unbounded run before a missing "@" takes
// quadratic time, and one long string in a pull request would stall CI.
const AT = "(?:@|\\s{0,3}[[({]\\s{0,3}(?:at|małpa)\\s{0,3}[\\])}]\\s{0,3})";
const DOT = "(?:\\.|\\s{0,3}[[({]\\s{0,3}(?:dot|kropka)\\s{0,3}[\\])}]\\s{0,3})";
const EMAIL = new RegExp(
  `[\\p{L}\\d._%+-]{1,64}${AT}(?:[\\p{L}\\d-]{1,63}${DOT}){1,8}\\p{L}{2,24}`,
  "giu",
);

const MOBILE = "(?:45|50|51|53|57|60|66|69|72|73|78|79|88)";
const LANDLINE =
  "(?:1[2-8]|2[2-5]|29|3[2-4]|4[1-4]|46|48|52|5[4-6]|5[89]|6[1-35]|6[78]|71|7[4-7]|8[1-79]|9[145])";
const NOT_AFTER_NUMBER = "(?<![\\p{L}\\d_.,+/-]|\\d[ -])";
const NOT_BEFORE_NUMBER = "(?![\\p{L}\\d_]|[.,]\\d|[ -]\\d)";
const PHONES = [
  // International: + or 00, country code, then groups of digits
  /(?<![\p{L}\d_)}\].,])(?:\+|00)[1-9]\d{0,2}(?:[ ./-]?\(?\d{1,5}\)?){2,6}/gu,
  // Any digit run introduced by "tel.", "phone:" and the like
  /(?<!\p{L})(?:tel|telefon\p{L}*|kom|komórk\p{L}*|phone|mobile|whatsapp|faks|fax)\.?(?:\s(?:nr|no|numer|number))?\.?\s{0,3}:?\s{0,3}\(?\d[\d ()/-]{5,20}\d/giu,
  // Polish mobile: NNN NNN NNN, NNN-NNN-NNN, NNNNNNNNN
  new RegExp(
    `${NOT_AFTER_NUMBER}${MOBILE}\\d([ -]?)\\d{3}\\1\\d{3}${NOT_BEFORE_NUMBER}`,
    "gu",
  ),
  // Polish landline: NN NNN NN NN, (NN) NNN-NN-NN
  new RegExp(
    `${NOT_AFTER_NUMBER}(?:\\(${LANDLINE}\\)|${LANDLINE})[ -]\\d{3}[ -]\\d{2}[ -]\\d{2}${NOT_BEFORE_NUMBER}`,
    "gu",
  ),
  // North American: (NNN) NNN-NNNN, NNN-NNN-NNNN
  new RegExp(
    `${NOT_AFTER_NUMBER}(?:\\([2-9]\\d{2}\\) ?|[2-9]\\d{2}-)\\d{3}-\\d{4}${NOT_BEFORE_NUMBER}`,
    "gu",
  ),
];

const anyCase = (word: string) =>
  [...word].map((c) => `[${c.toUpperCase()}${c}]`).join("");
const oneOf = (words: string[]) => `(?:${words.map(anyCase).join("|")})`;
const GAP = "(?:\\.\\s*|\\s+)";
const TITLE_WORDS = ["profesor", "professor", "prof", "dr", "hab", "mgr", "inż", "inz"];
const TITLE = `${oneOf(TITLE_WORDS)}${GAP}`;
const TITLE_FILLER = `${oneOf(["nadzw", "zw", "uczelni", "med", "arch", "n"])}${GAP}`;
const TITLES = `${TITLE}(?:${TITLE}|${TITLE_FILLER}){0,8}`;
const ROLE = `(?:${oneOf(["prowadząc", "wykładowc"])}\\p{L}*|${oneOf(["lecturer", "instructor"])})`;
const NAME_WORD = "\\p{Lu}(?:\\p{L}+|\\.)";
const NAME = `${NAME_WORD}(?:(?:\\s*-\\s*|\\s+|(?<=\\.))(?:(?:von|van|de|der|di)\\s+)*${NAME_WORD})*`;
// The name must keep its capitals, so this regex cannot use the i flag.
const LECTURER = new RegExp(
  `(?<![\\p{L}\\d_])(?:(?<role>${ROLE}(?:(?:\\s+\\p{Ll}+){0,3}\\s*[:–—-]\\s*|\\s+))(?<roleTitles>${TITLES})?|(?<titles>${TITLES}))(?<name>${NAME})`,
  "gu",
);

// Folds look-alikes (full-width @, non-breaking spaces) and drops invisible
// characters that would split a match.
const normalize = (raw: string) =>
  raw.normalize("NFKC").replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "");

export function scanText(raw: string): PiiMatch[] {
  const text = normalize(raw);
  // Digit runs inside links are identifiers (DOI, ISBN), not phone numbers.
  const withoutUrls = text.replace(/https?:\/\/[^\s"'<>]+/g, (url) =>
    " ".repeat(url.length),
  );
  const matches: PiiMatch[] = [];

  for (const { 0: match, index } of text.matchAll(EMAIL)) {
    matches.push({ rule: "email", match, index });
  }

  const taken: [number, number][] = [];
  for (const pattern of PHONES) {
    for (const { 0: match, index } of withoutUrls.matchAll(pattern)) {
      const digits = match.replace(/\D/g, "");
      const end = index + match.length;
      if (
        digits.length < 7 ||
        (/^(?:\+|00)/.test(match) && (digits.length < 9 || digits.length > 17)) ||
        /^\+\d+\.\d+$/.test(match) || // a signed decimal
        /0{6}$/.test(digits) || // a round number: 600 000 000
        /^[01]+$/.test(digits) || // a binary number
        taken.some(([from, to]) => index < to && end > from)
      ) {
        continue;
      }
      taken.push([index, end]);
      matches.push({ rule: "phone", match, index });
    }
  }

  for (const found of text.matchAll(LECTURER)) {
    const { role, roleTitles, titles, name } = found.groups!;
    const words = name!
      .split(/[\s-]+/)
      .filter(
        (word) =>
          !word.endsWith(".") && !TITLE_WORDS.includes(word.toLowerCase()),
      );
    const roleWithoutColon = role && !roleTitles && !/[:–—-]\s*$/.test(role);
    if (
      words.length < (roleWithoutColon ? 2 : 1) ||
      isHistoricalFigure(name!) ||
      (words.length === 1 && isDifferential(titles, text, found.index))
    ) {
      continue;
    }
    matches.push({ rule: "lecturer", match: found[0], index: found.index });
  }
  return matches;
}

function isHistoricalFigure(name: string): boolean {
  const normalized = name.replace(/\s+/g, " ");
  const startsWith = (known: string) =>
    normalized === known || normalized.startsWith(`${known} `);
  return (
    HISTORICAL_SURNAMES.some(startsWith) ||
    HISTORICAL_FULL_NAMES.some(
      (known) =>
        startsWith(known) ||
        startsWith(known.replace(/^(\p{Lu})\p{L}+/u, "$1.")),
    )
  );
}

// "W = ∫ F dr. Praca..." is the differential dr, not a doctor called Praca.
function isDifferential(
  titles: string | undefined,
  text: string,
  index: number,
): boolean {
  if (!titles || !/^dr\.?\s*$/.test(titles)) return false;
  const before = text.slice(Math.max(0, index - 200), index);
  const clause = before.split(/[.;:!?\n]/).at(-1)!;
  return /[∫∮=]|\\o?int/.test(clause);
}

export function redact({ rule, match }: PiiMatch): string {
  if (rule === "phone") return `***${match.replace(/\D/g, "").slice(-2)}`;
  if (rule === "email") return `${match[0]}***@***`;
  return match.replace(/(\p{Lu})\p{L}+(?=[\s-]|$)/gu, "$1***");
}

const DESCRIPTION: Record<PiiRule, string> = {
  email: "email address",
  phone: "phone number",
  lecturer: "academic title or teaching role followed by a personal name",
};

export function runGate3(files: RepoFile[]): GateResult {
  const findings: Finding[] = [];
  const pinsSeen = new Set<(typeof PINNED_FIXTURE_PII)[number]>();

  for (const file of files) {
    for (const { path, found } of scanFile(file)) {
      const pin = PINNED_FIXTURE_PII.find(
        (known) =>
          known.file === file.path &&
          known.rule === found.rule &&
          known.match === found.match,
      );
      if (pin) {
        pinsSeen.add(pin);
        continue;
      }
      findings.push({
        file: file.path,
        path,
        cause: `${DESCRIPTION[found.rule]} "${redact(found)}"; personal data is not allowed`,
      });
    }
  }

  for (const pin of PINNED_FIXTURE_PII) {
    if (files.some((file) => file.path === pin.file) && !pinsSeen.has(pin)) {
      findings.push({
        file: pin.file,
        path: "$",
        cause: `expected the synthetic ${DESCRIPTION[pin.rule]} of this fixture, but the scanner no longer finds it`,
      });
    }
  }

  return {
    gate: 3,
    name: "personal data scan",
    scope: `${files.length} files${pinsSeen.size ? `, ${pinsSeen.size} pinned synthetic fixture strings` : ""}`,
    findings,
  };
}

function scanFile(file: RepoFile): { path: string; found: PiiMatch }[] {
  const results = scanText(file.path).map((found) => ({
    path: "(file name)",
    found,
  }));
  const text = file.kind === "file" ? decodeUtf8(file.bytes) : undefined;
  if (text === undefined) return results;

  const parsed = file.path.toLowerCase().endsWith(".json")
    ? parseJson(text)
    : undefined;
  if (parsed?.ok) {
    for (const unit of jsonStrings(parsed.value)) {
      for (const found of scanText(unit.text)) {
        results.push({ path: unit.path, found });
      }
    }
  }
  // JSON is also scanned as plain text: JSON.parse silently drops all but the
  // last of two equal keys, so PII could hide in the first.
  const decoded = results.map(({ found }) => found);
  const normalized = normalize(text);
  for (const found of scanText(text)) {
    const alreadyReported = decoded.some(
      (other) =>
        other.rule === found.rule &&
        (other.match.includes(found.match) || found.match.includes(other.match)),
    );
    if (alreadyReported) continue;
    const line = normalized.slice(0, found.index).split("\n").length;
    results.push({ path: `line ${line}`, found });
  }
  return results;
}
