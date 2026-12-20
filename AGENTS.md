# Agent guide

Public knowledge base: JSON content in `subjects/`, guarded by four gates.

- Run `pnpm check` and `pnpm test:guardrails` before every commit.
- `schema/index.ts` is the source of truth. After editing it, run
  `pnpm schema:generate`; never edit `schema/*.schema.json` by hand.
- Never add personal data, binaries, slides or images, not even as fixtures.
  Generate binary test input in a temp directory.
- Gates 3 and 4 scan every file, code and docs included. Assemble PII test
  strings at run time instead of exempting a path.
- Write content in your own words and fill in `sourceRef` truthfully. Never
  invent a citation.
- Every text needs both `pl` and `en`.
- A new rule needs a failing case in `scripts/test-guardrails.ts`.
- Changing a document shape breaks consumers: discuss `schemaVersion` first.
- Never merge; @olortano reviews every pull request.
