// Single source of truth for every document shape. The *.schema.json files next
// to this module are generated from it by `pnpm schema:generate`.
import { z } from "zod";

export const SCHEMA_VERSION = 1;

const schemaVersion = z.literal(SCHEMA_VERSION);
const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a lowercase kebab-case slug");
const text = z.string().regex(/\S/, "must not be blank");
const localized = z.object({ pl: text, en: text }).strict();

// JSON Schema patterns carry no flags, so case-insensitivity is spelled out.
const anyCase = (word: string) =>
  word.replace(/[a-z]/g, (c) => `[${c.toUpperCase()}${c}]`);
const BANNED_WORDS = [
  "todos?",
  "tbd",
  "fixme",
  "slides?",
  "slideshow",
  "pptx?",
  "powerpoint",
].map(anyCase);
const NOTE = new RegExp(
  `^(?=[\\s\\S]*\\S)(?![\\s\\S]*(?<![A-Za-z])(?:(?:${BANNED_WORDS.join("|")})(?![A-Za-z])|${anyCase("slajd")}))`,
);

const sourceRef = z
  .object({
    type: z.enum(["own-words", "textbook-citation", "public-spec"]),
    note: z
      .string()
      .regex(
        NOTE,
        "must say where the content comes from: not blank, no TODO-style placeholder, no lecture slides",
      ),
    url: z
      .string()
      .max(2048)
      .regex(
        /^https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d+)?(?:[/?#]\S*)?$/,
        "must be an https:// URL",
      )
      .optional(),
  })
  .strict();

const mindMapNode = z
  .object({
    id: slug,
    label: localized,
    parentId: slug.nullable(),
    topicId: slug.optional(),
  })
  .strict();

export const subjectSchema = z
  .object({
    schemaVersion,
    id: slug,
    title: localized,
    description: localized,
    mindMap: z.object({ nodes: z.array(mindMapNode).min(1) }).strict(),
  })
  .strict();

export const topicSchema = z
  .object({
    schemaVersion,
    id: slug,
    title: localized,
    summary: localized,
    body: localized,
    glossaryIds: z.array(slug),
    sourceRef,
  })
  .strict();

export const glossarySchema = z
  .object({
    schemaVersion,
    terms: z
      .array(
        z
          .object({ id: slug, term: localized, definition: localized, sourceRef })
          .strict(),
      )
      .min(1),
  })
  .strict();

const parameterName = z
  .string()
  .max(32)
  .regex(
    /^[A-Za-z][A-Za-z0-9_]*$/,
    "must start with a letter and use only letters, digits and _",
  );
const parameter = z
  .discriminatedUnion(
    "type",
    [
      z
        .object({
          name: parameterName,
          type: z.literal("int"),
          min: z.int(),
          max: z.int(),
          step: z.int().positive(),
          unit: text,
        })
        .strict(),
      z
        .object({
          name: parameterName,
          type: z.literal("float"),
          min: z.number(),
          max: z.number(),
          step: z.number().positive(),
          unit: text,
        })
        .strict(),
    ],
    { error: 'must have type "int" or "float"' },
  )
  .superRefine((p, ctx) => {
    if (p.min >= p.max) {
      ctx.addIssue({
        code: "custom",
        path: ["max"],
        message: `max (${p.max}) must be greater than min (${p.min})`,
      });
      return;
    }
    const steps = (p.max - p.min) / p.step;
    if (Math.abs(steps - Math.round(steps)) > 1e-9 * Math.max(1, steps)) {
      ctx.addIssue({
        code: "custom",
        path: ["step"],
        message: `step (${p.step}) must divide the range ${p.min}..${p.max} evenly, so that max is reachable`,
      });
    }
  });

const tolerance = z.discriminatedUnion(
  "type",
  [
    z
      .object({ type: z.literal("absolute"), value: z.number().positive() })
      .strict(),
    z
      .object({ type: z.literal("relative"), value: z.number().positive().lt(1) })
      .strict(),
  ],
  { error: 'must have type "absolute" or "relative"' },
);

export const exerciseSchema = z
  .object({
    schemaVersion,
    id: slug,
    topicId: slug,
    title: localized,
    prompt: localized,
    // Capped because the dry-run evaluates all 3^n boundary combinations.
    parameters: z.array(parameter).min(1).max(6),
    answer: z
      .object({ formula: text.max(500), unit: text, tolerance })
      .strict(),
    sourceRef,
  })
  .strict();

export const schemas = {
  subject: subjectSchema,
  topic: topicSchema,
  glossary: glossarySchema,
  exercise: exerciseSchema,
};

export type DocumentKind = keyof typeof schemas;
export type Subject = z.infer<typeof subjectSchema>;
export type Topic = z.infer<typeof topicSchema>;
export type Glossary = z.infer<typeof glossarySchema>;
export type Exercise = z.infer<typeof exerciseSchema>;
export type Parameter = Exercise["parameters"][number];
