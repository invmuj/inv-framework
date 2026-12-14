const { engineList } = require("./setup");
const assert = require("node:assert");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..", "..", "resources");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const handlers = new Map();
const clientHandlers = new Map();
let current = null;
const exportsByRes = new Map();
class Vector3 { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }
globalThis.Vector3 = Vector3;
globalThis.Events = {
    on(n, f) { (handlers.get(n) || handlers.set(n, []).get(n)).push(f); },
    emit(n, ...a) { for (const f of handlers.get(n) || []) f(...a); },
    onClient(n, f) { (clientHandlers.get(n) || clientHandlers.set(n, []).get(n)).push(f); },
};
const trigger = (n, ...a) => (handlers.get(n) || []).map((f) => f(...a));
const fromClient = (p, n, data) => (clientHandlers.get(n) || []).forEach((f) => f(p, data));
globalThis.Exports = {
    register(n, v) { (exportsByRes.get(current) || exportsByRes.set(current, {}).get(current))[n] = v; },
    get(r, n) { const v = (exportsByRes.get(r) || {})[n]; if (!v) throw new Error(`no export ${r}.${n}`); return v; },
};
const time = { hour: 12, minute: 0 };
const worldCalls = [];
const players = [];
const vehicles = [];
globalThis.World = {
    get players() { return engineList(players); },
    get vehicles() { return engineList(vehicles); },
    getTime: () => ({ ...time }),
    setTime: (h, m) => { time.hour = h; time.minute = m; worldCalls.push(["setTime", h, m]); },
    setWeather: (t) => worldCalls.push(["setWeather", t]),
    setRainIntensity: (v) => worldCalls.push(["rain", v]),
    setTimeScale: (v) => worldCalls.push(["scale", v]),
    setBlackout: (v) => worldCalls.push(["blackout", v]),
    getPlayersWithinRange: (x, y, z, r) => players.filter((p) => Math.hypot(p.position.x - x, p.position.y - y, p.position.z - z) <= r),
};
const broadcast = [];
globalThis.Chat = { sendToPlayer: (p, t) => p.messages.push(t), sendToAll: (t) => broadcast.push(t) };
globalThis.Door = { getCatalog: () => [], getState: () => ({}), setState: () => true, reset: () => true };
globalThis.Lift = { getCatalog: () => [] };
let entSeq = 100;
const apList = [];
const mk = (kind, extra = {}) => ({ id: ++entSeq, kind, destroyed: false, destroy() { this.destroyed = true; }, setText(t) { this.text = t; }, setScale() {}, ...extra });
globalThis.ActionPoint = { create: (x, y, z, r) => { const a = mk("ap", { position: { x, y, z } }); apList.push(a); return a; } };
globalThis.TextLabel = { create: (x, y, z, text) => mk("label", { text }) };
globalThis.Blip = { create: () => mk("blip") };
globalThis.Marker = { create: () => mk("marker") };
globalThis.Vehicle = { spawn: (model, pos) => { const v = { id: ++entSeq, model, position: pos, repaired: 0, destroyed: false, repair() { this.repaired++; }, destroy() { this.destroyed = true; vehicles.splice(vehicles.indexOf(this), 1); }, setVirtualWorld() {} }; vehicles.push(v); return v; } };
globalThis.fetch = async () => {};

function load(res) { current = res; require(path.join(ROOT, res, "server", "main.js")); current = null; }
function makePlayer(id, nickname, accountId, pos) {
    return {
        id, nickname, accountId, messages: [], emitted: [], kicked: null, ping: 30, health: 50, weapons: [],
        position: new Vector3(...pos), virtualWorld: 0,
        kick(r) { this.kicked = r; }, emit(n, payload) { this.emitted.push([n, JSON.parse(payload)]); },
        setNametagVisible(v) { this.nametag = v; }, setNametagHealthVisible(v) { this.nametagHealth = v; },
        getHealth() { return this.health; }, setHealth(v) { this.health = v; }, restoreHealth() { this.health = 100; }, kill() { this.health = 0; },
        getVehicle() { return null; }, setVirtualWorld(w) { this.virtualWorld = w; },
        giveWeapon(id, ammo) { this.weapons.push(id); }, getWeapons() { return this.weapons.map((id) => ({ id })); }, removeWeapon(id) { this.weapons = this.weapons.filter((w) => w !== id); }, getCurrentWeapon() { return 22; },
    };
}
const lastEmit = (p, n) => [...p.emitted].reverse().find(([name]) => name === n)?.[1];
async function cmd(p, line) { const [c, ...a] = line.replace(/^\//, "").split(" "); p.messages = []; await Promise.all(trigger("playerCommand", p, c, a)); await sleep(30); return p.messages; }
function conn(accountId, nickname) {
    return { accountId, nickname, rejected: null, updates: [], decided: false,
        reject(r) { this.rejected = r; this.decided = true; }, update(m) { this.updates.push(m); }, isPending() { return !this.decided; } };
}

(async () => {
    process.chdir(require("./setup").workdir);
    for (const r of ["inv-data", "inv-core", "inv-menu"]) load(r);
    for (const r of ["inv-data", "inv-core", "inv-menu"]) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(100);
    const menu = Exports.get("inv-menu", "menu");
    const A = "a".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [0, 0, 0]); players.push(p1);
    trigger("playerConnect", p1); await sleep(50);
    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);

    const picks = [], changes = [];
    const secret = { price: 75 };
    const h = menu.open("inv-test", p1, "shop", "guns", {
        title: "Harry's", elements: [
            { label: "Pistols", type: "separator" },
            { label: "<b>Colt</b>", value: secret, rightLabel: "$45" },
            { label: "Rounds", type: "slider", min: 0, max: 50, step: 10 },
            { label: "Case", type: "slider", options: ["none", "leather"] },
            { label: "Gift wrap", type: "checkbox" },
            { label: "Tommy gun", value: "tommy", disabled: true },
        ],
    }, { onSubmit: (p, e, m) => picks.push(e), onChange: (p, e) => changes.push(e.value) });
    const sent = lastEmit(p1, "inv-menu:open");
    assert.equal(sent.data.elements[1].value, undefined, "object values stay on the server");
    assert.equal(sent.data.elements[1].selected, true, "first selectable row selected");
    assert.equal(sent.wantsChange, true);
    assert.equal(sent.openCount, 1);

    const pick = (data) => fromClient(p1, "inv-menu:submit", { namespace: "shop", name: "guns", ...data });
    pick({ index: 1 }); await sleep(20);
    assert.equal(picks.at(-1), h.data.elements[1]);
    assert.equal(picks.at(-1).value.price, 75, "handler gets the server copy, price included");
    await sleep(160); pick({ index: 0 }); await sleep(20);
    await sleep(160); pick({ index: 5 }); await sleep(20);
    await sleep(160); pick({ index: 99 }); await sleep(20);
    assert.equal(picks.length, 1, "separator, disabled and missing rows refused");
    await sleep(160); pick({ index: 2, value: 55 }); await sleep(20);
    await sleep(160); pick({ index: 2, value: 25 }); await sleep(20);
    assert.equal(picks.length, 1, "slider value off-range or off-step refused");
    await sleep(160); pick({ index: 2, value: 30 }); await sleep(20);
    assert.equal(picks.at(-1).value, 30);
    await sleep(160); pick({ index: 4, value: "yes" }); await sleep(20);
    assert.equal(picks.length, 2, "checkbox needs a boolean (schema)");
    fromClient(p1, "inv-menu:change", { namespace: "shop", name: "guns", index: 3, value: 1 }); await sleep(20);
    assert.deepEqual(changes, [1]);

    const sub = menu.open("inv-test", p1, "shop", "confirm", { title: "Sure?", elements: [{ label: "Yes", value: "y" }] }, { onSubmit: (p, e, m) => { picks.push(e); m.close(); } });
    assert.equal(lastEmit(p1, "inv-menu:open").openCount, 2);
    await sleep(160); pick({ index: 1 }); await sleep(20);
    assert.equal(picks.length, 2, "only the top menu takes picks");
    await sleep(160); fromClient(p1, "inv-menu:submit", { namespace: "shop", name: "confirm", index: 0 }); await sleep(30);
    assert.equal(picks.at(-1).value, "y");
    assert.equal(lastEmit(p1, "inv-menu:close").openCount, 1);
    assert.equal(sub.isOpen(), false);

    fromClient(p1, "inv-menu:cancel", { namespace: "shop", name: "guns" }); await sleep(20);
    assert.equal(h.isOpen(), false, "cancel without handler closes");
    assert.equal(menu.escape("<script>"), "&lt;script&gt;");

    // text boxes (esx_menu_dialog)
    const typed = [];
    const dlg = menu.dialog("inv-test", p1, "shop", "qty", { title: "How many?", label: "Rounds", value: "10", numeric: true }, {
        onSubmit: (p, value, h) => { if (Number(value) > 50) return h.error("Too many."); typed.push(value); h.close(); },
    });
    assert.deepEqual(lastEmit(p1, "inv-menu:dialog").data, { title: "How many?", label: "Rounds", value: "10", placeholder: "", maxLength: 64, numeric: true });
    await sleep(320); fromClient(p1, "inv-menu:dialogSubmit", { namespace: "shop", name: "qty", value: "ten" }); await sleep(20);
    assert.equal(lastEmit(p1, "inv-menu:dialogError").text, "Numbers only.");
    await sleep(320); fromClient(p1, "inv-menu:dialogSubmit", { namespace: "shop", name: "qty", value: "99" }); await sleep(20);
    assert.equal(lastEmit(p1, "inv-menu:dialogError").text, "Too many.", "handlers can refuse and keep it open");
    assert.equal(dlg.isOpen(), true);
    await sleep(320); fromClient(p1, "inv-menu:dialogSubmit", { namespace: "shop", name: "qty", value: " 25 " }); await sleep(20);
    assert.deepEqual(typed, ["25"]);
    assert.equal(dlg.isOpen(), false);
    menu.dialog("inv-test", p1, "shop", "name", { title: "Name" }, { onSubmit: () => typed.push("x") });
    await sleep(320); fromClient(p1, "inv-menu:submit", { namespace: "shop", name: "name", index: 0 }); await sleep(20);
    assert.equal(typed.length, 1, "a dialog doesn't take menu picks");
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "shop", name: "name" }); await sleep(20);
    assert.equal(menu.isOpen(p1, "shop", "name"), false, "Esc closes it");

    let out = await cmd(p1, "/menudemo");
    assert.equal(lastEmit(p1, "inv-menu:open").name, "demo");
    menu.open("inv-test", p1, "x", "y", { elements: [{ label: "a" }] });
    trigger("resourceStop", "inv-test");
    assert.equal(menu.isOpen(p1, "x", "y"), false, "menus close with their resource");
    assert.equal(menu.isOpen(p1, "inv-menu", "demo"), true);
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error("FAIL", err); process.exit(1); });
