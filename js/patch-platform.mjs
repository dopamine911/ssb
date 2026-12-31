// Applies ssb's fixes to SST's components: node patch-platform.mjs <platform dir> <revision>
// Raise the revision in setup.sh and project.blood whenever a fix or build.mjs changes.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [platform, revision] = process.argv.slice(2);
const marker = join(platform, "ssb-revision");
if (existsSync(marker) && readFileSync(marker, "utf8") === revision) process.exit(0);

// AWS refuses overlapping changes to one function, and creating its URL also adds a permission.
const file = join(platform, "src/components/aws/function.ts");
const ordered = "{ parent, dependsOn: [fnUrl] },";
let source = readFileSync(file, "utf8");
if (!source.includes(ordered)) {
  let count = 0;
  source = source.replace(/(new lambda\.Permission\((?:(?!new lambda\.)[\s\S])*?)\{ parent \},/g, (_, before) => {
    count++;
    return before + ordered;
  });
  if (count !== 6) throw new Error(`expected 6 function URL permissions in ${file}, found ${count}`);
  writeFileSync(file, source);
}
writeFileSync(marker, revision);
