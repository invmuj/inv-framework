// Test setup: fake mysql2 (backed by node:sqlite) and a throwaway work folder with test configs.
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const fake = path.join(__dirname, "fakes", "mysql2", "promise.js");
const original = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    if (request === "mysql2/promise") return fake;
    return original.call(this, request, ...rest);
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "inv-test-"));
const workdir = path.join(root, "server");
fs.mkdirSync(workdir);
fs.writeFileSync(path.join(root, "inv.config.json"), JSON.stringify({ db: { url: "mysql://test:test@localhost/test" }, allowlist: process.env.INV_TEST_ALLOWLIST === "1" }));
fs.writeFileSync(path.join(workdir, "queue.config.json"), JSON.stringify({ maxPlayers: 3, joinDelaySeconds: 0, priority: { ["c".repeat(32)]: 100 } }));

// Like M2O's World.players / World.vehicles: array methods and length, but no iterator (for...of throws).
function engineList(items) {
    const copy = items.slice();
    return {
        length: copy.length,
        filter: (fn) => copy.filter(fn),
        map: (fn) => copy.map(fn),
        some: (fn) => copy.some(fn),
        forEach: (fn) => copy.forEach(fn),
    };
}

module.exports = { workdir, engineList };
