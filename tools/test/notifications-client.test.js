require("./setup");
const assert = require("node:assert");
const path = require("node:path");
const pageHandlers = new Map(), handlers = new Map(), toPage = [];
let views = 0, focused = null;
globalThis.Web = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    createView: (url, opts) => { assert.equal(opts.focus, false); views++; return 5; },
    focusView: (id, f) => { focused = f; },
    on: (id, n, f) => pageHandlers.set(n, f), emit: (id, n, d) => toPage.push([n, d]), destroyView: () => views--,
};
globalThis.Events = { on: (n, f) => handlers.set(n, f), emitServer() {} };
require(path.join(__dirname, "..", "..", "resources", "inv-notifications", "client", "main.js"));
handlers.get("inv-notifications:notify")({ message: "Hello", type: "info" });
assert.equal(views, 1, "page made on the first notice");
assert.equal(focused, false, "never takes the mouse");
assert.equal(toPage.length, 0, "queued until the page is ready");
pageHandlers.get("ui:ready")();
assert.deepEqual(toPage[0], ["inv-notifications:message", { action: "notify", message: "Hello", type: "info" }]);
handlers.get("inv-notifications:config")({ position: "top-left" });
assert.deepEqual(toPage.at(-1)[1], { action: "config", config: { position: "top-left" } });
handlers.get("inv-notifications:clear")({});
assert.deepEqual(toPage.at(-1)[1], { action: "clear" });
console.log("CLIENT PASS");
