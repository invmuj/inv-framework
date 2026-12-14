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
globalThis.Weapon = { getBaseDamage: (id) => (id === 2 ? { near: 60, mid: 40, far: 20, range1: 10, range2: 30, maxRange: 60 } : null), getDamageMultiplier: () => 1 };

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
    for (const r of ["inv-data", "inv-core"]) load(r);
    for (const r of ["inv-data", "inv-core"]) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(150);
    const A = "a".repeat(32), B = "b".repeat(32);
    const vito = makePlayer(1, "Vito", A, [0, 0, 0]), joe = makePlayer(2, "Joe", B, [30, 0, 0]);
    players.push(vito, joe);
    trigger("playerConnect", vito); trigger("playerConnect", joe); await sleep(80);

    // hitbox maths on its own
    const hits = [];
    core.hitbox.add("inv-test", { name: "inv-test:box", position: { x: 10, y: 0, z: 1 }, size: { x: 2, y: 2, z: 2 }, heading: 45, onHit: (p, info) => hits.push(info) });
    trigger("playerWeaponFire", vito, 2, { x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 }); await sleep(10);
    assert.equal(hits.length, 1, "a shot straight at the box hits");
    assert.ok(Math.abs(hits[0].distance - (10 - Math.SQRT2)) < 0.01, `turned box: enters at its corner (${hits[0].distance})`);
    assert.ok(hits[0].damage > 40 && hits[0].damage <= 60, "damage from the weapon's curve");
    trigger("playerWeaponFire", vito, 2, { x: 0, y: 0, z: 1 }, { x: 0, y: 1, z: 0 }); await sleep(10);
    assert.equal(hits.length, 1, "a shot the other way misses");
    trigger("playerWeaponFire", vito, 2, { x: 9, y: -3, z: 1 }, { x: 0, y: 1, z: 0 }); await sleep(10);
    assert.equal(hits.length, 1, "a claimed start far from the shooter is ignored");
    trigger("playerWeaponThrow", vito, 21, { x: 1, y: 0.1, z: 0.4 }, 12); await sleep(10);
    assert.equal(hits.at(-1).kind, "throw", "a Molotov thrown towards the box counts");
    trigger("playerWeaponThrow", vito, 21, { x: -1, y: 0, z: 0 }, 12); await sleep(10);
    assert.equal(hits.filter((h) => h.kind === "throw").length, 1, "thrown the other way: no");
    joe.position = new Vector3(100, 0, 0);
    trigger("playerWeaponFire", joe, 2, { x: 100, y: 0, z: 1 }, { x: -1, y: 0, z: 0 }); await sleep(10);
    assert.equal(hits.length, 2, "too far away: no");
    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);
    vito.position = new Vector3(0, 0, 0);
    let out = await cmd(vito, "/boxes");
    assert.match(out[0], /Boxes shown/);
    let shown = lastEmit(vito, "inv-core:debugBoxes");
    assert.equal(shown.on, true);
    assert.equal(shown.boxes.length, 1, "nearby hitbox sent to the staff member");
    assert.equal(shown.boxes[0].label, "inv-test:box");
    assert.equal(lastEmit(joe, "inv-core:debugBoxes"), undefined, "nobody else gets them");
    out = await cmd(vito, "/boxes");
    assert.equal(lastEmit(vito, "inv-core:debugBoxes").on, false);
    trigger("resourceStop", "inv-test");
    assert.deepEqual(core.hitbox.list("inv-test"), [], "boxes leave with their resource");

    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
