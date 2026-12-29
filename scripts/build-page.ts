// Builds the static page into docs/, which GitHub Pages serves as is.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const path = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

mkdirSync(path("docs"), { recursive: true });
await build({
  entryPoints: [path("page/main.ts")],
  outfile: path("docs/app.js"),
  bundle: true,
  format: "iife",
  target: "es2022",
  charset: "utf8",
  absWorkingDir: path("."),
});
for (const file of ["index.html", "style.css"]) copyFileSync(path(`page/${file}`), path(`docs/${file}`));
writeFileSync(path("docs/.nojekyll"), "");
console.log("Built docs/");
