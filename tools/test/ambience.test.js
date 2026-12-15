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
class Quaternion { constructor(w, x, y, z) { Object.assign(this, { w, x, y, z }); } }
globalThis.Quaternion = Quaternion;
globalThis.Vehicle = { spawn: (model, pos, rot) => { const v = { id: ++entSeq, model, position: pos, rotation: rot, locked: null, fuel: 0, destroyed: false,
    setLocked(l) { this.locked = l; }, setFuel(f) { this.fuel = f; }, setModel(m) { this.model = m; return true; }, engine: false, setEngine(on) { this.engine = on; }, getEngineLocked() { return false; },
    destroy() { this.destroyed = true; vehicles.splice(vehicles.indexOf(this), 1); Object.defineProperty(this, "position", { get() { throw new Error("Entity handle is not valid!"); } }); }, setVirtualWorld() {} }; vehicles.push(v); return v; } };
const npcsLive = [];
let npcLimit = 50;
globalThis.Npc = { create: (x, y, z, model, name, rotation, invincible) => {
    if (npcsLive.length >= npcLimit) throw new Error("Npc.create: NPC limit reached");
    const n = { id: ++entSeq, position: new Vector3(x, y, z), model, name, rotation, invincible, frozen: false, nametag: false, destroyed: false, state: { data: {}, set(k, v) { this.data[k] = v; } },
        setNametagVisible(v) { this.nametag = v; }, destroy() { this.destroyed = true; npcsLive.splice(npcsLive.indexOf(this), 1); },
        set direction(d) { this.rotation = new Quaternion(0.7, 0, 0, 0.7); this.dir = d; } };
    npcsLive.push(n); return n; } };
globalThis.fetch = async () => {};

function load(res) { current = res; require(path.join(ROOT, res, "server", "main.js")); current = null; }
function makePlayer(id, nickname, accountId, pos) {
    return {
        id, nickname, accountId, messages: [], emitted: [], kicked: null, ping: 30, health: 50, weapons: [],
        position: new Vector3(...pos), virtualWorld: 0,
        kick(r) { this.kicked = r; }, emit(n, payload) { this.emitted.push([n, JSON.parse(payload)]); },
        setNametagVisible(v) { this.nametag = v; }, setNametagHealthVisible(v) { this.nametagHealth = v; },
        getHealth() { return this.health; }, setHealth(v) { this.health = v; }, restoreHealth() { this.health = 100; }, kill() { this.health = 0; },
        getVehicle() { return this.vehicle || null; }, setVirtualWorld(w) { this.virtualWorld = w; }, rotation: new Quaternion(1, 0, 0, 0),
        playAnim(c, l) { this.anims.push([c, l]); return true; }, putInVehicle(v) { this.seatedIn = v; return true; }, setModel(m) { this.model = m; }, setModelColor(c) { this.modelColor = c; }, setAnimStyle(c, n) { this.walk = n; }, clearAnimStyle() { this.walk = null; }, stopAnim() { this.anims.push(["stop"]); }, anims: [],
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
    const RESOURCES = ["inv-data", "inv-core", "inv-menu", "inv-player", "inv-ambience"];
    for (const r of RESOURCES) load(r);
    for (const r of RESOURCES) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(250);
    const amb = Exports.get("inv-ambience", "ambience");
    const db = Exports.get("inv-data", "db");
    const A = "a".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [0, 0, 0]); players.push(p1);
    trigger("playerConnect", p1); await sleep(50);
    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);

    const opened = (name) => [...p1.emitted].reverse().find(([n, d]) => n === "inv-menu:open" && d.name === name)?.[1];
    const rowIndex = (name, label) => {
        const i = opened(name).data.elements.findIndex((e) => (e.label || "").includes(label));
        assert.ok(i >= 0, `${name} has '${label}'`);
        return i;
    };
    const submit = async (name, label, value) => { await sleep(160); fromClient(p1, "inv-menu:submit", { namespace: "inv-ambience", name, index: rowIndex(name, label), value }); await sleep(80); };
    const change = async (name, label, value) => { fromClient(p1, "inv-menu:change", { namespace: "inv-ambience", name, index: rowIndex(name, label), value }); await sleep(30); };

    await cmd(p1, "/ambience");
    assert.ok(opened("main"), "main menu opens");
    await submit("main", "New NPC here");
    let rows = await db.query("SELECT * FROM inv_ambience_npcs");
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].invincible), 0, "NPCs are not invincible by default");
    assert.equal(Number(rows[0].frozen), 1);
    assert.equal(npcsLive.length, 0, "the new NPC waits while you stand on its spot");
    p1.position = new Vector3(2, 0, 0); amb.tick();
    assert.equal(npcsLive.length, 1, "it appears once you step aside");
    assert.equal(npcsLive[0].invincible, false);
    assert.equal(npcsLive[0].frozen, true);
    const npcId = Number(rows[0].id);

    await change("npc", "Invincible", true);
    assert.equal(npcsLive[0].invincible, true, "toggle applies live");
    await change("npc", "From", 8);
    await change("npc", "Until", 18);
    await change("npc", "Walk style", 2);
    await sleep(600);
    rows = await db.query("SELECT * FROM inv_ambience_npcs");
    assert.equal(Number(rows[0].hour_from), 8);
    assert.equal(Number(rows[0].hour_to), 18);
    assert.equal(rows[0].walk_style, JSON.parse(require("fs").readFileSync(require("path").join(ROOT, "inv-player/data/animations.json"))).walkStyles[1]);
    assert.equal(npcsLive[0].state.data["inv:walkStyle"], rows[0].walk_style, "behaviour published in the state bag");

    let out = await cmd(p1, "/ambience name Newsboy <b>");
    assert.match(out[0], /Renamed to Newsboy b/);
    assert.equal(npcsLive[0].name, "Newsboy b", "rename respawns with the new name");

    await submit("npc", "Character");
    const firstGroup = opened("chars").data.elements[0].label;
    await submit("chars", firstGroup);
    const list = opened("chars-list").data.elements;
    const before = npcsLive[0].model;
    const otherIndex = list.findIndex((e) => !e.selected);
    fromClient(p1, "inv-menu:change", { namespace: "inv-ambience", name: "chars-list", index: otherIndex }); await sleep(500);
    assert.notEqual(npcsLive[0].model, before, "hovering a character previews it");
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "chars-list" }); await sleep(50);
    assert.equal(npcsLive[0].model, before, "cancel puts the old character back");
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "chars" }); await sleep(50);

    await submit("npc", "Animation");
    await submit("anims", "Smoking");
    const firstScene = opened("anims-scenes").data.elements[0].label;
    await submit("anims-scenes", firstScene);
    const clip = opened("anims-clips").data.elements[0].label;
    fromClient(p1, "inv-menu:change", { namespace: "inv-ambience", name: "anims-clips", index: 0 }); await sleep(500);
    assert.equal(p1.anims.at(-1)[0], clip, "hovering a clip plays it on the editor");
    await submit("anims-clips", clip);
    assert.equal(npcsLive[0].state.data["inv:anim"], clip);
    assert.equal(opened("npc").data.elements[rowIndex("npc", "Animation")].rightLabel, clip, "editor shows the new animation");

    p1.emitted = [];
    out = await cmd(p1, "/ambience anim smok");
    assert.match(opened("anims-scenes").data.title, /Search: smok/, "search opens matching scenes");

    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "anims-scenes" }); await sleep(50);
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "npc" }); await sleep(50);

    time.hour = 12; amb.tick();
    assert.equal(npcsLive.length, 1, "inside its hours and near a player: out");
    time.hour = 20; amb.tick();
    assert.equal(npcsLive.length, 0, "outside its hours: gone");
    time.hour = 12; p1.position = new Vector3(500, 0, 0); amb.tick();
    assert.equal(npcsLive.length, 0, "no player near: gone");
    p1.position = new Vector3(2, 0, 0); amb.tick();
    assert.equal(npcsLive.length, 1);

    // parked car from foot: spawns under you with you at the wheel, picked for the zone
    await cmd(p1, "/ambience");
    await submit("main", "New zone here");
    await change("zone", "Type", 0);
    await sleep(600);
    rows = await db.query("SELECT * FROM inv_ambience_zones");
    assert.equal(rows[0].type, "wealthy");
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "zone" }); await sleep(50);
    const LUXURY = ["lassiter_69", "lassiter_75_pha", "jefferson_futura_pha", "quicksilver_windsor_pha", "isw_508", "smith_stingray_pha", "ascot_baileys200_pha"];
    const MIDDLE = ["smith_mainline_pha", "smith_200_pha", "shubert_frigate_pha", "shubert_beverly", "jefferson_provincial", "potomac_indian", "ulver_newyorker", "smith_wagon_pha", "houston_wasp_pha", "walter_coupe"];
    await sleep(160); await cmd(p1, "/ambience");
    assert.match(opened("main").data.subtitle, /New zone \(Wealthy\)/, "menu shows the zone you are in");
    await submit("main", "New parked car here");
    rows = await db.query("SELECT * FROM inv_ambience_cars");
    assert.equal(rows.length, 1);
    assert.ok([...LUXURY, ...MIDDLE].includes(rows[0].model), `wealthy zone gets a wealthy car, got ${rows[0].model}`);
    const car = vehicles.find((v) => v.model === rows[0].model);
    assert.ok(car, "parked car spawned");
    assert.equal(p1.seatedIn, car, "you are put at the wheel");
    assert.equal(car.engine, true, "engine running so you can drive it into place");
    assert.equal(car.locked, false, "unlocked while you place it");
    assert.equal(car.fuel, 1000);
    await submit("car", "Model");
    assert.match(opened("cars").data.elements[0].label, /Suggested for Wealthy/, "zone suggestions come first");
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "cars" }); await sleep(50);
    await change("car", "Random car for the zone", true);
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "car" }); await sleep(50);
    assert.equal(car.locked, false, "never locked while you sit in it");
    p1.seatedIn = null;
    p1.position = new Vector3(5000, 0, 0); amb.tick();
    assert.equal(car.locked, true, "locked again once the editor is done and nobody is at it");

    const spawnedBefore = vehicles.length;
    p1.position = new Vector3(5000, 0, 0); amb.tick(); amb.tick();
    assert.equal(vehicles.length, spawnedBefore, "parked cars stay out when players leave (no spawn/destroy churn)");
    p1.position = new Vector3(0, 0, 0);
    car.position = new Vector3(40, 0, 0); amb.tick();
    assert.equal(amb.counts().takenCars, 1, "a driven-off car is released");
    p1.position = new Vector3(20, 0, 0); amb.tick();
    assert.equal(vehicles.filter((v) => v !== car).length, 0, "no new car straight away behind the one you took");
    amb.limits.carReplaceAfterMs = 0;
    amb.tick();
    assert.equal(vehicles.filter((v) => v !== car).length, 0, "not while someone is near enough to see it appear");
    p1.position = new Vector3(400, 0, 0); car.position = new Vector3(420, 0, 0); amb.tick();
    const fresh = vehicles.filter((v) => v !== car);
    assert.equal(fresh.length, 1, "a fresh car is parked in its place");
    assert.ok([...LUXURY, ...MIDDLE].includes(fresh[0].model), "random model stays inside the zone's pool");
    amb.limits.carReplaceAfterMs = 5 * 60000;
    p1.position = new Vector3(0, 0, 0);

    p1.vehicle = Vehicle.spawn("smith_v8", new Vector3(10, 10, 0), new Quaternion(1, 0, 0, 0));
    await sleep(160); await cmd(p1, "/ambience");
    await submit("main", "Park this car here");
    rows = await db.query("SELECT * FROM inv_ambience_cars ORDER BY id");
    assert.equal(rows.length, 2);
    assert.equal(rows[1].model, "smith_v8", "parking from inside a car keeps its model");
    assert.equal(vehicles.filter((v) => v.model === "smith_v8").length, 1, "the car is adopted, not duplicated");
    await sleep(160); fromClient(p1, "inv-menu:cancel", { namespace: "inv-ambience", name: "car" }); await sleep(50);
    assert.equal(p1.vehicle.locked, false, "not locked with you in it");
    const adopted = p1.vehicle;
    p1.vehicle = null; p1.position = new Vector3(5000, 0, 0); amb.tick();
    assert.equal(adopted.locked, true, "locked once you are out and away");
    p1.position = new Vector3(0, 0, 0);

    // a car standing on a parked spot holds the respawn back
    const spot = (await db.query("SELECT * FROM inv_ambience_cars ORDER BY id"))[0];
    for (const v of vehicles.filter((v) => Math.hypot(v.position.x - spot.x, v.position.y - spot.y) < 1)) v.destroy();
    p1.position = new Vector3(spot.x + 20, spot.y, spot.z);
    const blocker = Vehicle.spawn("smith_v8", new Vector3(spot.x + 1, spot.y, spot.z), null);
    const countBlocked = vehicles.length;
    amb.tick();
    assert.equal(vehicles.length, countBlocked, "no parked car dropped onto another car");
    blocker.destroy(); amb.tick();
    assert.equal(vehicles.length, countBlocked, "spot free: parked car back");
    p1.position = new Vector3(spot.x + 3, spot.y, spot.z);
    const before2 = vehicles.length;
    for (const v of vehicles.filter((v) => Math.hypot(v.position.x - spot.x, v.position.y - spot.y) < 1)) v.destroy();
    amb.tick();
    assert.equal(vehicles.length, before2 - 1, "no parked car spawns on a player standing at the spot");
    p1.position = new Vector3(2, 0, 0); amb.tick();

    // NPC cap shared fairly between players far apart
    const B = "b".repeat(32);
    const p2 = makePlayer(2, "Joe", B, [1000, 0, 0]); players.push(p2);
    for (let i = 0; i < 3; i++) await db.execute("INSERT INTO inv_ambience_npcs (label, model, x, y, z) VALUES ('west', 1, ?, 5, 0)", [3 + i]);
    for (let i = 0; i < 3; i++) await db.execute("INSERT INTO inv_ambience_npcs (label, model, x, y, z) VALUES ('east', 1, ?, 5, 0)", [1003 + i]);
    amb.limits.npcs = 4;
    await sleep(160); await cmd(p1, "/ambience reload"); await sleep(100);
    const live = npcsLive.map((n) => n.name);
    assert.equal(live.length, 4);
    assert.ok(live.filter((n) => n === "east").length >= 2, `far player gets a fair share: ${live}`);
    amb.limits.npcs = 16;
    players.splice(players.indexOf(p2), 1);

    // cap
    npcLimit = 1;
    for (let i = 0; i < 3; i++) await db.execute("INSERT INTO inv_ambience_npcs (label, model, x, y, z) VALUES ('extra', 1, 1, 1, 0)");
    await cmd(p1, "/ambience reload"); await sleep(100);
    assert.equal(npcsLive.length, 1, "engine limit respected without crashing");

    await sleep(160); await cmd(p1, "/ambience");
    trigger("resourceStop", "inv-ambience"); await sleep(50);
    assert.equal(npcsLive.length, 0, "NPCs removed on stop");
    assert.equal(vehicles.length, 0, "cars removed on stop");
    assert.equal(npcId > 0, true);
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
