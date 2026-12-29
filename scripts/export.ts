// Writes expected/results.json. The regression test compares against this file, so
// only run this when a change in results is intended, and review the diff.
import { mkdirSync, writeFileSync } from "node:fs";
import { buildExport } from "../src/export.ts";

mkdirSync(new URL("../expected/", import.meta.url), { recursive: true });
writeFileSync(new URL("../expected/results.json", import.meta.url), JSON.stringify(buildExport(), null, 2) + "\n");
console.log("Wrote expected/results.json");
