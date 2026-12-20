// Gate 1: document shape, unique IDs, references and pl/en placeholder parity.
import type { z } from "zod";
import {
  schemas,
  type DocumentKind,
  type Exercise,
  type Glossary,
  type Subject,
  type Topic,
} from "../../schema/index.ts";
import { isReservedName } from "./expression.ts";
import {
  decodeUtf8,
  formatPath,
  parseJson,
  type Finding,
  type GateResult,
  type RepoFile,
} from "./repo.ts";

type Loaded<T> = { file: string; slug: string; data: T };
type SubjectTree = {
  dir: string;
  subject?: Loaded<Subject>;
  glossary?: Loaded<Glossary>;
  topics: Loaded<Topic>[];
  exercises: Loaded<Exercise>[];
  // Slugs of files that exist, even if invalid, so that one broken document
  // is reported once and not again by everything that refers to it.
  seen: Record<"topic" | "exercise" | "glossary" | "subject", Set<string>>;
};

// fixtures/valid is held to the same rules as real content.
const CONTENT_DIRS = ["subjects/", "fixtures/valid/subjects/"];
const LAYOUT: [RegExp, DocumentKind][] = [
  [/^([^/]+)\/(subject)\.json$/, "subject"],
  [/^([^/]+)\/(glossary)\.json$/, "glossary"],
  [/^([^/]+)\/topics\/([^/]+)\.json$/, "topic"],
  [/^([^/]+)\/exercises\/([^/]+)\.json$/, "exercise"],
];

export function runGate1(files: RepoFile[]): {
  result: GateResult;
  exercises: Loaded<Exercise>[];
  invalidExercises: number;
} {
  const findings: Finding[] = [];
  const trees = new Map<string, SubjectTree>();
  let documents = 0;
  let invalidExercises = 0;

  for (const file of files) {
    const base = CONTENT_DIRS.find((dir) => file.path.startsWith(dir));
    if (!base || file.kind !== "file" || !/\.json$/i.test(file.path)) continue;
    documents++;

    const relative = file.path.slice(base.length);
    const layout = LAYOUT.find(([pattern]) => pattern.test(relative));
    if (!layout) {
      findings.push({
        file: file.path,
        path: "$",
        cause:
          "unexpected location; use <subject>/subject.json, <subject>/glossary.json, <subject>/topics/<slug>.json or <subject>/exercises/<slug>.json",
      });
      continue;
    }
    const [pattern, kind] = layout;
    const [, subjectSlug, fileSlug] = pattern.exec(relative) as unknown as [
      string,
      string,
      string,
    ];
    const dir = `${base}${subjectSlug}`;
    const tree = trees.get(dir) ?? {
      dir,
      topics: [],
      exercises: [],
      seen: {
        topic: new Set(),
        exercise: new Set(),
        glossary: new Set(),
        subject: new Set(),
      },
    };
    trees.set(dir, tree);
    tree.seen[kind].add(fileSlug);

    const data = validate(kind, file, findings);
    if (data === undefined) {
      if (kind === "exercise") invalidExercises++;
      continue;
    }
    const loaded = { file: file.path, slug: fileSlug };
    if (kind === "subject") {
      tree.subject = { ...loaded, slug: subjectSlug, data: data as Subject };
    } else if (kind === "glossary") {
      tree.glossary = { ...loaded, data: data as Glossary };
    } else if (kind === "topic") {
      tree.topics.push({ ...loaded, data: data as Topic });
    } else {
      tree.exercises.push({ ...loaded, data: data as Exercise });
    }
  }

  for (const tree of trees.values()) checkSubject(tree, findings);

  return {
    result: {
      gate: 1,
      name: "schema, IDs, references, pl/en placeholders",
      scope: `${documents} documents in ${trees.size} subject(s)`,
      findings,
    },
    exercises: [...trees.values()].flatMap((tree) => tree.exercises),
    invalidExercises,
  };
}

function validate(
  kind: DocumentKind,
  file: Extract<RepoFile, { kind: "file" }>,
  findings: Finding[],
): unknown {
  const text = decodeUtf8(file.bytes);
  const parsed =
    text === undefined
      ? { ok: false as const, cause: "not valid UTF-8" }
      : parseJson(text);
  if (!parsed.ok) {
    findings.push({ file: file.path, path: "$", cause: parsed.cause });
    return undefined;
  }
  const result = schemas[kind].safeParse(parsed.value, { reportInput: true });
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    findings.push({
      file: file.path,
      path: formatPath(issue.path),
      cause: describeIssue(issue),
    });
  }
  return undefined;
}

function describeIssue(issue: z.core.$ZodIssue): string {
  if (issue.code === "unrecognized_keys") {
    return `unknown field(s) ${issue.keys.map((key) => `"${key}"`).join(", ")}; the schema allows no additional properties`;
  }
  if (issue.input === undefined && issue.code !== "custom") {
    return "required field is missing";
  }
  return issue.message;
}

function checkSubject(tree: SubjectTree, findings: Finding[]): void {
  const { dir, subject, glossary, topics, exercises, seen } = tree;
  const report = (file: string, path: PropertyKey[], cause: string) =>
    findings.push({ file, path: formatPath(path), cause });

  if (seen.subject.size === 0) {
    report(`${dir}/subject.json`, [], "required file is missing");
  }

  for (const doc of [...(subject ? [subject] : []), ...topics, ...exercises]) {
    if (doc.data.id !== doc.slug) {
      report(
        doc.file,
        ["id"],
        `id "${doc.data.id}" must equal its ${doc === subject ? "directory" : "file"} name "${doc.slug}"`,
      );
    }
  }
  for (const group of [topics, exercises]) {
    reportDuplicates(
      group.map((doc) => doc.data.id),
      (index, id) =>
        report(group[index]!.file, ["id"], `duplicate id "${id}" in ${dir}`),
    );
  }

  const terms = glossary?.data.terms ?? [];
  reportDuplicates(
    terms.map((term) => term.id),
    (index, id) =>
      report(
        glossary!.file,
        ["terms", index, "id"],
        `duplicate glossary term id "${id}"`,
      ),
  );

  if (subject) checkMindMap(subject, seen.topic, report);

  const termIds = new Set(terms.map((term) => term.id));
  const glossaryIsBroken = seen.glossary.size > 0 && !glossary;
  for (const topic of topics) {
    topic.data.glossaryIds.forEach((id, index) => {
      if (!termIds.has(id) && !glossaryIsBroken) {
        report(
          topic.file,
          ["glossaryIds", index],
          `glossary term "${id}" does not exist in ${dir}/glossary.json`,
        );
      }
    });
    reportDuplicates(topic.data.glossaryIds, (index, id) =>
      report(topic.file, ["glossaryIds", index], `"${id}" is listed twice`),
    );
  }

  for (const exercise of exercises) {
    if (!seen.topic.has(exercise.data.topicId)) {
      report(
        exercise.file,
        ["topicId"],
        `topic "${exercise.data.topicId}" does not exist in ${dir}/topics/`,
      );
    }
    checkTemplates(exercise, report);
  }
}

type Report = (file: string, path: PropertyKey[], cause: string) => void;

function checkMindMap(
  { file, data }: Loaded<Subject>,
  topicSlugs: Set<string>,
  report: Report,
): void {
  const nodes = data.mindMap.nodes;
  const parentOf = new Map(nodes.map((node) => [node.id, node.parentId]));
  const at = (index: number, field: string) => [
    "mindMap",
    "nodes",
    index,
    field,
  ];

  reportDuplicates(
    nodes.map((node) => node.id),
    (index, id) => report(file, at(index, "id"), `duplicate node id "${id}"`),
  );
  const roots = nodes.filter((node) => node.parentId === null);
  if (roots.length !== 1) {
    report(
      file,
      ["mindMap", "nodes"],
      `must have exactly one root node (parentId: null), found ${roots.length}`,
    );
  }

  nodes.forEach((node, index) => {
    if (node.topicId !== undefined && !topicSlugs.has(node.topicId)) {
      report(
        file,
        at(index, "topicId"),
        `node "${node.id}" refers to topic "${node.topicId}", which does not exist`,
      );
    }
    if (node.parentId === null) return;
    if (!parentOf.has(node.parentId)) {
      report(
        file,
        at(index, "parentId"),
        `node "${node.id}" refers to parent "${node.parentId}", which does not exist`,
      );
      return;
    }
    const visited = new Set<string>();
    let current: string | null | undefined = node.parentId;
    while (current && current !== node.id && !visited.has(current)) {
      visited.add(current);
      current = parentOf.get(current);
    }
    if (current === node.id) {
      report(
        file,
        at(index, "parentId"),
        `node "${node.id}" is its own ancestor`,
      );
    }
  });
}

function checkTemplates(
  { file, data }: Loaded<Exercise>,
  report: Report,
): void {
  const declared = data.parameters.map((parameter) => parameter.name);
  reportDuplicates(declared, (index, name) =>
    report(
      file,
      ["parameters", index, "name"],
      `duplicate parameter "${name}"`,
    ),
  );
  declared.forEach((name, index) => {
    if (isReservedName(name)) {
      report(
        file,
        ["parameters", index, "name"],
        `"${name}" is a built-in formula function or constant; rename the parameter`,
      );
    }
  });

  for (const language of ["pl", "en"] as const) {
    if (data.title[language].includes("{{")) {
      report(file, ["title", language], "placeholders are only allowed in prompt");
    }
    const template = data.prompt[language];
    const placeholder = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g;
    const used = new Set(
      [...template.matchAll(placeholder)].map((match) => match[1]!),
    );
    const leftover = template.replace(placeholder, "");
    if (leftover.includes("{{")) {
      const excerpt = leftover.slice(leftover.indexOf("{{")).slice(0, 20);
      report(
        file,
        ["prompt", language],
        `malformed placeholder near "${excerpt}"; write {{name}} without spaces`,
      );
    }
    for (const name of used) {
      if (!declared.includes(name)) {
        report(
          file,
          ["prompt", language],
          `placeholder {{${name}}} is not a declared parameter`,
        );
      }
    }
    for (const name of new Set(declared)) {
      if (!used.has(name)) {
        report(
          file,
          ["prompt", language],
          `declared parameter {{${name}}} is missing from the "${language}" prompt`,
        );
      }
    }
  }
}

function reportDuplicates(
  values: string[],
  onDuplicate: (index: number, value: string) => void,
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) onDuplicate(index, value);
    seen.add(value);
  });
}
