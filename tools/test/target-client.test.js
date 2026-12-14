require("./setup");
const assert = require("node:assert");
const path = require("node:path");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pageHandlers = new Map(), handlers = new Map(), toServer = [], toPage = [], focus = [], binds = new Map();
let views = 0, style = 0xffff, hit = null;
globalThis.Web = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    createView: (url, opts) => { assert.equal(opts.focus, false); views++; return 3; },
    on: (id, n, f) => pageHandlers.set(n, f), emit: (id, n, d) => toPage.push(d), destroyView: () => views--,
    focusView: (id, f) => focus.push(f),
};
globalThis.Hud = { showMessage() {} };
globalThis.Key = { bind: (name, state, fn) => { if (!["lalt", "mouse1"].includes(name)) throw new Error("unknown key"); binds.set(`${name}:${state}`, fn); return true; } };
globalThis.Controls = { Style: { Fire: 1, CloseCombat: 2, Zoom: 4, Walk: 8 }, getStyle: () => style, setStyle: (s) => { style = s; } };
globalThis.Camera = { raycastFromScreen: (x, y, max) => { assert.deepEqual([x, y], [960, 540]); return hit; }, worldToScreen: (x, y, z) => ({ x: 960 + x * 10, y: 540 - z * 10, visible: true }) };
globalThis.Events = { on: (n, f) => handlers.set(n, f), emitServer: (n, d) => toServer.push([n, d]) };
require(path.join(__dirname, "..", "..", "resources", "inv-core", "client", "main.js"));

(async () => {
    hit = { type: "vehicle", networkId: 12, position: { x: 1, y: 2, z: 3 } };
    binds.get("lalt:down")();
    assert.equal(views, 1, "Alt shows the eye");
    assert.equal(style & 3, 0, "no punching or shooting while the eye is out");
    assert.deepEqual(toServer.at(-1), ["inv-core:targetAim", { type: "vehicle", networkId: 12, position: { x: 1, y: 2, z: 3 } }]);
    await sleep(300);
    assert.equal(toServer.length, 1, "same target is not resent");
    pageHandlers.get("target:ready")();
    handlers.get("inv-core:targetOptions")({ seq: 9, title: "Car", options: [{ label: "Car details (staff)" }] });
    assert.equal(toPage.at(-1).options.length, 1);
    binds.get("mouse1:down")();
    assert.deepEqual(focus.at(-1), true, "left click hands the mouse to the page");
    pageHandlers.get("target:select")({ index: 0 });
    assert.deepEqual(toServer.at(-1), ["inv-core:targetSelect", { seq: 9, index: 0 }]);
    assert.equal(views, 0, "closes after choosing");
    assert.equal(style, 0xffff, "fighting back on");

    hit = null;
    binds.get("lalt:down")();
    assert.deepEqual(toServer.at(-1), ["inv-core:targetAim", { type: "none" }]);
    binds.get("mouse1:down")();
    assert.equal(focus.at(-1), false, "no options: click does nothing");
    binds.get("lalt:up")();
    assert.equal(views, 0, "releasing Alt closes");
    // /boxes wireframes
    handlers.get("inv-core:debugBoxes")({ on: true, boxes: [{ label: "Freddy's Bar", center: { x: 0, y: 0, z: 1 }, half: { x: 1, y: 1, z: 1 }, heading: 0, color: "#e0533d" }] });
    assert.equal(views, 1, "overlay page created");
    pageHandlers.get("debug:ready")();
    toPage.length = 0;
    await sleep(80);
    const frame = toPage.at(-1);
    assert.equal(frame.lines.length, 12, "12 edges of the box");
    assert.equal(frame.labels[0][2], "Freddy's Bar");
    handlers.get("inv-core:debugBoxes")({ on: false, boxes: [] });
    assert.equal(views, 0, "overlay gone when turned off");
    console.log("CLIENT PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
