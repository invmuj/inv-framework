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
    for (const r of ["inv-data", "inv-core", "inv-notifications"]) load(r);
    for (const r of ["inv-data", "inv-core", "inv-notifications"]) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(150);
    const notify = Exports.get("inv-notifications", "notify");
    const A = "a".repeat(32), B = "b".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [0, 0, 0]), p2 = makePlayer(2, "Joe", B, [500, 0, 0]);
    players.push(p1, p2);
    trigger("playerConnect", p1); trigger("playerConnect", p2); await sleep(80);
    assert.deepEqual(lastEmit(p1, "inv-notifications:config"), { position: "top-right", sounds: false, duration: 4500, max: 5 }, "settings sent on join, sounds off");

    core.notify(p1, "Tank's full.", 3, { type: "success" });
    assert.deepEqual(lastEmit(p1, "inv-notifications:notify"), { message: "Tank's full.", type: "success", duration: 3000 }, "core.notify uses the new cards");
    assert.equal(lastEmit(p1, "inv-core:notify"), undefined, "not the old HUD line");

    notify.money(p1, "You found ~g~$25~s~.", { title: "Freddy's Bar" });
    assert.deepEqual(lastEmit(p1, "inv-notifications:notify"), { message: "You found ~g~$25~s~.", type: "money", title: "Freddy's Bar" });
    notify.send(p1, "x".repeat(900), { type: "evil", duration: 999999, id: "a<b>c" });
    const sent = lastEmit(p1, "inv-notifications:notify");
    assert.equal(sent.message.length, 500); assert.equal(sent.type, "info"); assert.equal(sent.duration, 60000); assert.equal(sent.id, "abc");
    notify.hide(p1, "abc");
    assert.deepEqual(lastEmit(p1, "inv-notifications:hide"), { id: "abc" });
    notify.near({ x: 0, y: 0, z: 0 }, 50, "Gunshots nearby.", { type: "warning" });
    assert.equal(lastEmit(p1, "inv-notifications:notify").message, "Gunshots nearby.");
    assert.notEqual((lastEmit(p2, "inv-notifications:notify") || {}).message, "Gunshots nearby.", "only people near");
    notify.all("Server restarts in 5 minutes.", { type: "warning" });
    assert.equal(lastEmit(p2, "inv-notifications:notify").message, "Server restarts in 5 minutes.");

    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);
    p1.emitted = [];
    await cmd(p1, "/notifydemo bottom-left");
    assert.deepEqual(lastEmit(p1, "inv-notifications:config"), { position: "bottom-left" });
    await sleep(8000);
    const kinds = p1.emitted.filter(([n]) => n === "inv-notifications:notify").map(([, d]) => d.type);
    assert.deepEqual([...new Set(kinds)].sort(), ["error", "info", "money", "success", "warning"], "demo shows every kind");
    assert.deepEqual(lastEmit(p1, "inv-notifications:hide"), { id: "demo-sticky" });

    trigger("resourceStop", "inv-notifications");
    core.notify(p1, "Back to the HUD line.");
    assert.equal(lastEmit(p1, "inv-core:notify").text, "Back to the HUD line.", "without the resource, core falls back");
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
