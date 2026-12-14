// Runs every *.test.js in its own Node process. Needs Node 22.5+ (node:sqlite). No game, no MySQL.
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const files = fs.readdirSync(__dirname).filter((f) => f.endsWith(".test.js")).sort();
let failed = 0;
for (const file of files) {
    const started = Date.now();
    const result = spawnSync(process.execPath, ["--no-warnings", path.join(__dirname, file)], { encoding: "utf8", timeout: 180000 });
    const out = `${result.stdout}${result.stderr}`;
    const ok = result.status === 0 && /PASS/.test(out);
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${file}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    if (!ok) console.log(out.split("\n").slice(-25).join("\n"));
}
console.log(failed ? `${failed} of ${files.length} failed` : `all ${files.length} passed`);
process.exit(failed ? 1 : 0);
