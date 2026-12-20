// Writes schema/*.schema.json from the Zod schemas. With --check it only
// compares, and fails when a committed file is out of date.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { schemas } from "../schema/index.ts";

const checkOnly = process.argv.includes("--check");
let stale = 0;

for (const [kind, schema] of Object.entries(schemas)) {
  const file = `schema/${kind}.schema.json`;
  const url = new URL(`../${file}`, import.meta.url);
  const { $schema, ...body } = z.toJSONSchema(schema, {
    target: "draft-2020-12",
  });
  const generated = `${JSON.stringify(
    {
      $schema,
      $id: `https://raw.githubusercontent.com/olortano/mindmap-kb/main/${file}`,
      title: kind,
      ...body,
    },
    null,
    2,
  )}\n`;

  if (!checkOnly) {
    writeFileSync(url, generated);
    console.log(`wrote ${file}`);
  } else if (!existsSync(url) || readFileSync(url, "utf8") !== generated) {
    stale++;
    console.error(
      `FAIL ${file} → $ → differs from schema/index.ts; run \`pnpm schema:generate\``,
    );
  }
}

if (checkOnly && stale === 0) {
  console.log(
    `PASS JSON Schemas match schema/index.ts (${Object.keys(schemas).join(", ")})`,
  );
}
process.exitCode = stale > 0 ? 1 : 0;
