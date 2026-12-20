import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Finding = { file: string; path: string; cause: string };

export type GateResult = {
  gate: 1 | 2 | 3 | 4;
  name: string;
  scope: string;
  findings: Finding[];
};

export type RepoFile =
  | { path: string; kind: "file"; bytes: Buffer }
  | { path: string; kind: "symlink" | "directory" };

// Everything git tracks or would add. Ignored files never reach the repo,
// but an ignored file that was force-added is tracked and so still listed.
export function listRepoFiles(root: string): RepoFile[] {
  const listing = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const paths = [...new Set(listing.split("\0").filter(Boolean))].sort();
  return paths.flatMap((path): RepoFile[] => {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (!stat) return [];
    if (stat.isSymbolicLink()) return [{ path, kind: "symlink" }];
    if (stat.isDirectory()) return [{ path, kind: "directory" }];
    return [{ path, kind: "file", bytes: readFileSync(join(root, path)) }];
  });
}

// Returns undefined for bytes that are not valid UTF-8. A BOM is kept, so
// JSON.parse rejects it.
export function decodeUtf8(bytes: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return undefined;
  }
}

export function formatPath(segments: readonly PropertyKey[]): string {
  return segments.reduce<string>((path, segment) => {
    if (typeof segment === "number") return `${path}[${segment}]`;
    const key = String(segment);
    return /^[A-Za-z_$][\w$]*$/.test(key)
      ? `${path}.${key}`
      : `${path}[${JSON.stringify(key)}]`;
  }, "$");
}

// Every string in a JSON value, object keys included.
export function* jsonStrings(
  value: unknown,
  segments: PropertyKey[] = [],
): Generator<{ path: string; text: string }> {
  if (typeof value === "string") {
    yield { path: formatPath(segments), text: value };
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      yield* jsonStrings(item, [...segments, index]);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      yield { path: `${formatPath(segments)} (key)`, text: key };
      yield* jsonStrings(item, [...segments, key]);
    }
  }
}

export function parseJson(
  text: string,
): { ok: true; value: unknown } | { ok: false; cause: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    // V8 quotes the source in some messages; keep file content out of CI logs.
    const reason = (error as Error).message.replace(
      /, (?:\.\.\.)?"[\s\S]*" is not valid JSON$/,
      "",
    );
    return { ok: false, cause: `invalid JSON: ${reason}` };
  }
}
