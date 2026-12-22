# mindmap-kb

Public shared knowledge base for MindMap (CC-BY-SA-4.0).

Content is plain JSON in Polish and English. Every pull request must pass four
automated gates, so nothing here contains personal data, binaries, unattributed
text or formulas that break.

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to add or correct content.

## Layout

| Path | Content |
| --- | --- |
| `subjects/<slug>/subject.json` | Title, description and mind-map nodes |
| `subjects/<slug>/topics/<slug>.json` | One topic |
| `subjects/<slug>/glossary.json` | Glossary terms |
| `subjects/<slug>/exercises/<slug>.json` | One parametrized exercise |
| `schema/index.ts` | Zod schemas, the single source of truth |
| `schema/*.schema.json` | JSON Schemas (Draft 2020-12) generated from them |
| `fixtures/valid/`, `fixtures/invalid/` | Examples the gates must accept and reject |

Start from a copy of `fixtures/valid/subjects/classical-mechanics/`.

## Commands

Needs Node 24+ and pnpm.

```sh
pnpm install
pnpm check             # type check, schema freshness, then the four gates
pnpm test:guardrails   # proves that each gate rejects what it should
pnpm schema:generate   # after editing schema/index.ts
```

## The gates

Every error reads `file → path → cause`.

1. **Schema, IDs, references, placeholders.** Unknown fields are rejected. IDs
   equal file names and are unique within a subject. Mind-map, glossary and topic
   references must resolve. The `pl` and `en` prompts must both use every declared
   `{{parameter}}`, and no others.
2. **Formula dry-run.** Each formula is evaluated for every combination of
   `min`/`mid`/`max` and for 20 seeded draws. Syntax errors, `NaN`, infinity,
   division by zero, and unused or undeclared parameters fail.
3. **Personal data.** Emails, phone numbers, and academic titles or teaching
   roles followed by a name. This is pattern matching: a bare name with no title
   gets through, so reviewers still have to look. A few historical figures are
   allowed in `scripts/lib/gate3-pii.ts`.
4. **Text only.** Only `.json`, `.md`, `.ts`, `.yml` and `.yaml` files in UTF-8,
   and JSON up to 256 KB. No path is exempt.

## Sources

Every topic, glossary term and exercise needs a `sourceRef`:

- `type`: `own-words`, `textbook-citation` or `public-spec`
- `note`: where the content comes from. Placeholders such as TODO and references
  to lecture slides are rejected.
- `url`: optional, `https` only

## Exercises

A parameter takes the values `min`, `min + step`, … `max`; the step must divide
the range evenly. Use the unit `1` for dimensionless values. `tolerance` is
`absolute` (in the answer's unit) or `relative` (a fraction, so `0.01` is 1%).

Formulas support `+ - * / ^`, parentheses, the constants `pi` and `e`, and
`sqrt abs exp ln log10 log2 sin cos tan asin acos atan atan2 min max floor ceil
round`. Angles are in radians. Multiplication is always written out: `2 * x`.

## License

[CC-BY-SA-4.0](LICENSE). By contributing you agree to publish under it.
