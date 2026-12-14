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
    for (const r of ["inv-data", "inv-core"]) load(r);
    for (const r of ["inv-data", "inv-core"]) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(150);
    const A = "a".repeat(32), B = "b".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [0, 0, 0]), p2 = makePlayer(2, "Joe", B, [1.5, 0, 0]);
    players.push(p1, p2);
    trigger("playerConnect", p1); trigger("playerConnect", p2); await sleep(60);

    const picked = [];
    core.target.add("inv-test", { name: "inv-test:greet", kinds: ["player"], label: "Shake hands", distance: 2, onSelect: (p, t) => picked.push(["greet", p.id, t.id]) });
    core.target.add("inv-test", { name: "inv-test:frisk", kinds: ["player"], label: "Frisk", permission: "staff.kick", onSelect: (p, t) => picked.push(["frisk", t.id]) });
    core.target.add("inv-test", { name: "inv-test:never", kinds: ["player"], label: "Hidden", canInteract: () => false, onSelect: () => picked.push(["never"]) });
    core.target.addPoint("inv-test", { name: "inv-test:pump1", position: { x: 5, y: 5, z: 0 }, radius: 1.5, label: "Pump", options: [{ name: "inv-test:fill", label: "Fill up", distance: 3, onSelect: (p, t) => picked.push(["fill", t.point]) }] });
    assert.throws(() => core.target.add("inv-test", { name: "other:x", kinds: ["player"], label: "x", onSelect() {} }), /must look like/, "names belong to their resource");

    const offer = () => lastEmit(p1, "inv-core:targetOptions");
    const aimAt = async (data) => { await sleep(70); fromClient(p1, "inv-core:targetAim", data); await sleep(20); return offer(); };
    let o = await aimAt({ type: "player", networkId: 2, position: { x: 1.5, y: 0, z: 1 } });
    assert.deepEqual(o.options.map((x) => x.label), ["Shake hands"], "only options this player may use, in range");
    assert.equal(o.title, "Joe");
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: o.seq, index: 0 }); await sleep(30);
    assert.deepEqual(picked.at(-1), ["greet", 1, 2], "option runs with the real entity");

    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: o.seq, index: 0 }); await sleep(30);
    assert.equal(picked.length, 1, "an offer can be used once");

    p2.position = new Vector3(4, 0, 0);
    o = await aimAt({ type: "player", networkId: 2, position: { x: 1, y: 0, z: 1 } });
    assert.equal(o.options.length, 0, "server distance counts, not the client's position");
    p2.position = new Vector3(1.5, 0, 0);

    o = await aimAt({ type: "player", networkId: 1 });
    assert.equal(o.options.length, 0, "you can't target yourself");

    o = await aimAt({ type: "world", position: { x: 5.5, y: 5, z: 0.5 } });
    assert.equal(o.options.length, 0, "point too far from the player");
    p1.position = new Vector3(4, 4, 0);
    o = await aimAt({ type: "object", position: { x: 5.5, y: 5, z: 0.5 } });
    assert.deepEqual(o.options.map((x) => x.label), ["Fill up"], "a registered point near the crosshair");
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: o.seq, index: 0 }); await sleep(30);
    assert.deepEqual(picked.at(-1), ["fill", "inv-test:pump1"]);

    // walked away between offer and click
    o = await aimAt({ type: "object", position: { x: 5.5, y: 5.2, z: 0.5 } });
    p1.position = new Vector3(20, 20, 0);
    const count = picked.length;
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: o.seq, index: 0 }); await sleep(30);
    assert.equal(picked.length, count, "re-checked on click");
    p1.position = new Vector3(0, 0, 0);

    // staff see more
    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);
    o = await aimAt({ type: "player", networkId: 2, position: { x: 1, y: 0, z: 1 } });
    assert.deepEqual(o.options.map((x) => x.label), ["Frisk", "Shake hands", "Who is this? (staff)"]);
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: o.seq, index: 2 }); await sleep(30);
    assert.match(p1.messages.at(-1), /Joe: id 2, account b+/);

    const car = Vehicle.spawn("shubert_38", new Vector3(2, 0, 0));
    car.getFuel = () => 40; car.getEngine = () => false;
    o = await aimAt({ type: "vehicle", networkId: car.id, position: { x: 2, y: 0, z: 1 } });
    assert.deepEqual(o.options.map((x) => x.label), ["Car details (staff)"]);

    await sleep(70); fromClient(p1, "inv-core:targetAim", { type: "player", networkId: 2, evil: true }); await sleep(20);
    trigger("resourceStop", "inv-test");
    o = await aimAt({ type: "player", networkId: 2, position: { x: 1, y: 0, z: 1 } });
    assert.deepEqual(o.options.map((x) => x.label), ["Who is this? (staff)"], "options leave with their resource");
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
