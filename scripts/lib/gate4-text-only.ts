// Gate 4: only known text formats may enter the repo. No path is exempt.
import { basename, extname } from "node:path";
import {
  decodeUtf8,
  jsonStrings,
  parseJson,
  type Finding,
  type GateResult,
  type RepoFile,
} from "./repo.ts";

const MAX_JSON_BYTES = 256 * 1024;
const TEXT_EXTENSIONS = [".json", ".md", ".ts", ".yml", ".yaml"];
const TEXT_FILENAMES = ["LICENSE", "CODEOWNERS", ".gitignore"];

// The allowlist alone rejects these; the names only make the error clearer.
const FORBIDDEN: Record<string, string[]> = {
  "document or slides": [
    ".pdf",
    ".pptx",
    ".ppt",
    ".docx",
    ".doc",
    ".xlsx",
    ".xls",
    ".odt",
    ".odp",
    ".key",
  ],
  image: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".heic"],
  archive: [".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar"],
};

export function runGate4(files: RepoFile[]): GateResult {
  const findings: Finding[] = [];
  for (const file of files) {
    const problem = inspect(file);
    if (problem) findings.push({ file: file.path, ...problem });
  }
  return {
    gate: 4,
    name: "text-only allowlist",
    scope: `${files.length} files`,
    findings,
  };
}

function inspect(file: RepoFile): Omit<Finding, "file"> | undefined {
  if (file.kind !== "file") {
    const what =
      file.kind === "symlink" ? "symbolic link" : "nested repository";
    return { path: "(file)", cause: `${what} is not allowed` };
  }

  const extension = extname(file.path).toLowerCase();
  const category = Object.entries(FORBIDDEN).find(([, extensions]) =>
    extensions.includes(extension),
  )?.[0];
  if (category) {
    return {
      path: "(extension)",
      cause: `${extension} is a forbidden ${category} format; this repo is text-only`,
    };
  }
  if (
    !TEXT_EXTENSIONS.includes(extension) &&
    !TEXT_FILENAMES.includes(basename(file.path))
  ) {
    return {
      path: "(extension)",
      cause: `"${basename(file.path)}" is not on the text allowlist (${[...TEXT_EXTENSIONS, ...TEXT_FILENAMES].join(", ")})`,
    };
  }
  // Prose outside JSON would carry no sourceRef.
  if (
    file.path.startsWith("subjects/") &&
    file.path !== "subjects/README.md" &&
    extension !== ".json"
  ) {
    return {
      path: "(extension)",
      cause: "only .json is allowed under subjects/, because other formats cannot carry a sourceRef",
    };
  }

  if (extension === ".json" && file.bytes.length > MAX_JSON_BYTES) {
    return {
      path: "(size)",
      cause: `JSON file is ${file.bytes.length} bytes; the limit is ${MAX_JSON_BYTES} (256 KB)`,
    };
  }

  const text = decodeUtf8(file.bytes);
  if (text === undefined) {
    return { path: "(content)", cause: "content is not valid UTF-8" };
  }
  const control = /[\x00-\x08\x0B\x0C\x0E-\x1F]/.exec(text);
  if (control) {
    const code = control[0].charCodeAt(0).toString(16).padStart(2, "0");
    return {
      path: `(content) offset ${control.index}`,
      cause: `binary control character 0x${code} in a text file`,
    };
  }
  if (text.startsWith("%PDF-")) {
    return {
      path: "(content)",
      cause: `content is a PDF renamed to "${extension}"`,
    };
  }
  const parsed = extension === ".json" ? parseJson(text) : undefined;
  const units = parsed?.ok
    ? jsonStrings(parsed.value)
    : [{ path: "(content)", text }];
  for (const unit of units) {
    if (/data:[\w.+/-]+(?:;[\w=.-]+)*;base64,/i.test(unit.text)) {
      return { path: unit.path, cause: "embedded base64 file (data: URI)" };
    }
  }
  return undefined;
}
