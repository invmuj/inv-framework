require("./setup");
const assert = require("node:assert");
const path = require("node:path");
const pageHandlers = new Map(), handlers = new Map(), toServer = [], toPage = [];
let views = 0;
const focusCalls = [];
globalThis.Web = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    createView: (url, opts) => { assert.equal(opts.width, 1920); assert.equal(opts.focus, false, "menu must not take focus"); views++; return 7; },
    on: (id, n, f) => pageHandlers.set(n, f), focusView: (id, f) => { focusCalls.push(f); return true; }, emit: (id, n, d) => toPage.push(d), destroyView: () => views--,
};
const binds = new Map(), down = new Set();
globalThis.Key = {
    bind: (name, state, fn) => { if (!["up", "down", "left", "right", "numpad8", "numpad2", "numpad4", "numpad6", "numpad5", "pageup", "pagedown", "enter", "backspace"].includes(name)) throw new Error("unknown key"); binds.set(name, fn); return true; },
    isDown: (name) => down.has(name),
};
globalThis.Events = { on: (n, f) => handlers.set(n, f), emitServer: (n, d) => toServer.push([n, d]) };
require(path.join(__dirname, "..", "..", "resources", "inv-menu", "client", "main.js"));
handlers.get("inv-menu:open")({ namespace: "shop", name: "guns", data: { elements: [{ label: "a" }, { label: "b", type: "slider", value: 2 }] }, openCount: 1, wantsChange: false });
assert.equal(toPage.length, 0, "queued until the page is ready");
pageHandlers.get("ui:ready")();
assert.equal(toPage[0].action, "openMenu");
const els = [{ label: "a" }, { label: "b", type: "slider", value: 3, selected: true }];
const roundTrip = JSON.parse(JSON.stringify({ _namespace: "shop", _name: "guns", current: els[1], elements: els }));
pageHandlers.get("menu_change")(roundTrip);
assert.equal(toServer.length, 0, "no change relay unless the server asked");
pageHandlers.get("menu_submit")(roundTrip);
assert.deepEqual(toServer[0], ["inv-menu:submit", { namespace: "shop", name: "guns", index: 1, value: 3 }]);
toPage.length = 0;
assert.ok(focusCalls.length > 0 && focusCalls.every((f) => f === false), "view gives up keyboard and mouse");
assert.ok(!binds.has("up") && !binds.has("down"), "arrow keys stay with the game (Mafia II walks with them)");
binds.get("numpad2")();
assert.deepEqual(toPage.at(-1), { action: "controlPressed", control: "DOWN" }, "arrow keys reach the page");
binds.get("enter")();
assert.equal(toPage.at(-1).control, "ENTER");
pageHandlers.get("menu_cancel")({ _namespace: "shop", _name: "guns" });
assert.deepEqual(toServer[1], ["inv-menu:cancel", { namespace: "shop", name: "guns" }]);
handlers.get("inv-menu:closeAll")();
assert.equal(views, 0);
const before = toPage.length;
binds.get("pageup")();
assert.equal(toPage.length, before, "keys do nothing with no menu open");
console.log("CLIENT PASS");
