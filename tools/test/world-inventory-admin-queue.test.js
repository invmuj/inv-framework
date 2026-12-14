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
const engine = { weather: "DT_RTRrainy_day_noon", rain: 1, scale: 4 };
const players = [];
const vehicles = [];
globalThis.World = {
    get players() { return engineList(players); },
    get vehicles() { return engineList(vehicles); },
    getTime: () => ({ ...time }),
    setTime: (h, m) => { time.hour = h; time.minute = m; worldCalls.push(["setTime", h, m]); },
    setWeather: (t) => { engine.weather = t; worldCalls.push(["setWeather", t]); },
    setRainIntensity: (v) => { engine.rain = v; worldCalls.push(["rain", v]); },
    setTimeScale: (v) => { engine.scale = v; worldCalls.push(["scale", v]); },
    getWeather: () => engine.weather, getRainIntensity: () => engine.rain, getTimeScale: () => engine.scale, getSeason: () => "summer",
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
globalThis.Vehicle = { spawn: (model, pos) => { const v = { id: ++entSeq, model, position: pos, repaired: 0, destroyed: false, fuel: 0, setFuel(f) { this.fuel = f; }, engine: false, engineLocked: false, setEngine(on) { if (!on || !this.engineLocked) this.engine = on; }, getEngineLocked() { return this.engineLocked; }, repair() { this.repaired++; }, destroy() { this.destroyed = true; vehicles.splice(vehicles.indexOf(this), 1); }, setVirtualWorld() {} }; vehicles.push(v); return v; } };
globalThis.fetch = async () => {};

function load(res) { current = res; require(path.join(ROOT, res, "server", "main.js")); current = null; }
function makePlayer(id, nickname, accountId, pos) {
    return {
        id, nickname, accountId, messages: [], emitted: [], kicked: null, ping: 30, health: 50, weapons: [],
        position: new Vector3(...pos), virtualWorld: 0,
        kick(r) { this.kicked = r; }, emit(n, payload) { this.emitted.push([n, JSON.parse(payload)]); },
        setNametagVisible(v) { this.nametag = v; }, setNametagHealthVisible(v) { this.nametagHealth = v; },
        getHealth() { return this.health; }, setHealth(v) { this.health = v; }, restoreHealth() { this.health = 100; }, kill() { this.health = 0; },
        getVehicle() { return this.vehicle || null; }, setVirtualWorld(w) { this.virtualWorld = w; }, rotation: { w: 1, x: 0, y: 0, z: 0 },
        putInVehicle(v) { this.vehicle = v; return true; },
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
    for (const r of ["inv-data", "inv-core", "inv-world", "inv-inventory", "inv-vehicles", "inv-admin", "connectqueue"]) load(r);
    for (const r of ["inv-data", "inv-core", "inv-world", "inv-inventory", "inv-vehicles", "inv-admin", "connectqueue"]) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(150);
    const db = Exports.get("inv-data", "db");
    const inv = Exports.get("inv-inventory", "inventory");

    // world
    assert.deepEqual(worldCalls.find((c) => c[0] === "setWeather"), ["setWeather", "DTFreeRideDayRain"], "hot reload keeps the engine's weather (shown with the free-ride set)");
    assert.deepEqual(worldCalls.find((c) => c[0] === "scale"), ["scale", 4], "and its time scale");
    assert.equal(Exports.get("inv-world", "world").getState().condition, "storm", "rain at full intensity reads as storm");

    const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32), D = "d".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [0, 0, 0]), p2 = makePlayer(2, "Joe", B, [1, 0, 0]);
    players.push(p1, p2);
    trigger("playerConnect", p1); trigger("playerConnect", p2); await sleep(60);
    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(40);
    assert.equal(p1.nametag, false, "name tags hidden by default");
    assert.equal(p1.nametagHealth, false);

    let out = await cmd(p1, "/weather rainy");
    assert.deepEqual(worldCalls.at(-2), ["setWeather", "DTFreeRideDayRain"]);
    out = await cmd(p1, "/night");
    await sleep(20);
    out = await cmd(p1, "/weather");
    assert.match(out[0], /^rainy \(DTFreerideNight\), 23:00/, out[0]);
    assert.match(out[1], /^Engine: template DTFreerideNight/, out[1]);
    out = await cmd(p1, "/weather storm");
    assert.deepEqual(worldCalls.at(-1), ["rain", 100]);
    out = await cmd(p1, "/sky DTFreeRideDay 40");
    assert.deepEqual(worldCalls.slice(-2), [["setWeather", "DTFreeRideDay"], ["rain", 40]]);
    out = await cmd(p1, "/weather storm");
    out = await cmd(p1, "/freezetime");
    assert.deepEqual(worldCalls.at(-1), ["scale", 0]);
    out = await cmd(p1, "/timescale 0");
    assert.match(out[0], /above 0/);
    out = await cmd(p1, "/blackout");
    assert.deepEqual(worldCalls.at(-1), ["blackout", true]);
    out = await cmd(p2, "/weather clear");
    assert.deepEqual(out, ["You can't do that."]);

    // onClient probing + request/reply
    p1.emitted = [];
    fromClient(p1, "inv-inventory:use", { item: "sandwich", extra: 1 });
    fromClient(p1, "inv-inventory:use", { item: 5 });
    const replyPromise = core.request(p1, "inv-admin:groundAt", { x: 1, y: 2 }, 1000);
    const asked = lastEmit(p1, "inv-admin:groundAt");
    fromClient(p2, "inv-core:reply", { token: asked.token, data: { z: 99 } });
    fromClient(p1, "inv-core:reply", { token: asked.token, data: { z: 7.5 } });
    assert.deepEqual(await replyPromise, { z: 7.5 });

    // inventory via admin
    out = await cmd(p1, "/giveitem Vito sandwich 3");
    assert.match(out[0], /Gave 3 x sandwich/);
    out = await cmd(p1, "/giveitem Vito liquor_case 1");
    assert.match(out[0], /too heavy/);
    out = await cmd(p1, "/giveitem Vito unicorn 1");
    assert.match(out[0], /Unknown item/);
    fromClient(p1, "inv-inventory:open", {}); await sleep(40);
    let view = lastEmit(p1, "inv-inventory:show");
    assert.equal(view.pocket.items[0].item, "sandwich");
    assert.equal(view.pocket.items[0].count, 3);
    assert.equal(view.pocket.items[0].usable, true);
    assert.equal(view.other, null);

    p1.health = 50;
    await sleep(800); fromClient(p1, "inv-inventory:use", { item: "sandwich" }); await sleep(60);
    assert.equal(p1.health, 70);
    assert.equal(await inv.count(`pocket:account:${A}`, "sandwich"), 2);

    fromClient(p1, "inv-inventory:give", { item: "sandwich", count: 1 }); await sleep(60);
    assert.equal(await inv.count(`pocket:account:${B}`, "sandwich"), 1);
    assert.ok(lastEmit(p2, "inv-core:notify").text.includes("hands you"));

    await inv.add(`pocket:account:${A}`, "gold_ring", 2, { reason: "test" });
    fromClient(p1, "inv-inventory:drop", { item: "gold_ring", count: 2 }); await sleep(60);
    const dropPoint = apList.at(-1);
    assert.equal(await inv.count("drop:1", "gold_ring"), 2);
    p2.position = new Vector3(0.5, 0, 0);
    trigger("actionPointHit", dropPoint, p2); await sleep(60);
    view = lastEmit(p2, "inv-inventory:show");
    assert.equal(view.other.label, "On the ground");
    await sleep(300);
    fromClient(p2, "inv-inventory:move", { item: "gold_ring", count: 2, to: "pocket" }); await sleep(100);
    assert.equal(await inv.count(`pocket:account:${B}`, "gold_ring"), 2);
    await sleep(60);
    assert.ok(dropPoint.destroyed, "empty drop removed");

    const stash = inv.registerStash("inv-test", "safehouse", { label: "Safehouse", slots: 1, canAccess: (pl) => pl.id === 2 });
    assert.equal(await inv.openContainer(p1, stash), false);
    assert.equal(await inv.openContainer(p2, stash), true);
    await sleep(300);
    fromClient(p2, "inv-inventory:move", { item: "gold_ring", count: 1, to: "other" }); await sleep(80);
    await sleep(300);
    fromClient(p2, "inv-inventory:move", { item: "sandwich", count: 1, to: "other" }); await sleep(80);
    assert.equal(await inv.count(stash, "gold_ring"), 1);
    assert.equal(await inv.count(stash, "sandwich"), 0, "slot limit holds");
    assert.match(lastEmit(p2, "inv-core:notify").text, /no free slot/);
    const logRows = await db.query("SELECT COUNT(*) AS n FROM inv_item_log");
    assert.ok(logRows[0].n >= 7);

    // admin
    out = await cmd(p1, "/tp 10 20 30");
    assert.deepEqual([p1.position.x, p1.position.y, p1.position.z], [10, 20, 30]);
    trigger("playerWaypointSet", p1, 50, 60);
    const tpm = cmd(p1, "/tpm"); await sleep(20);
    fromClient(p1, "inv-core:reply", { token: lastEmit(p1, "inv-admin:groundAt").token, data: { z: 4 } });
    await tpm;
    assert.deepEqual([p1.position.x, p1.position.y, p1.position.z], [50, 60, 5]);
    out = await cmd(p1, "/car shubert_38");
    assert.equal(p1.vehicle, vehicles[0], "/car puts you at the wheel");
    assert.equal(vehicles[0].engine, true, "/car starts the engine (M2O drivers can't)");
    assert.deepEqual([vehicles[0].position.x, vehicles[0].position.y], [p1.position.x, p1.position.y], "/car spawns where you stand");
    out = await cmd(p1, "/car smith_v8");
    assert.equal(vehicles.length, 1, "/car from inside your last /car swaps it");
    assert.equal(p1.vehicle.model, "smith_v8");
    out = await cmd(p1, "/car shubert_38");
    p1.vehicle = null;
    assert.match(out[0], /Spawned vehicle .*tank full/);
    assert.equal(vehicles[0].fuel, 1000, "spawned car gets a full tank");
    vehicles[0].position = new Vector3(51, 60, 5);
    out = await cmd(p1, "/fix");
    assert.equal(vehicles[0].repaired, 1);
    out = await cmd(p1, "/dv");
    assert.equal(vehicles.length, 0);
    // engine follows the driver
    const taxi = Vehicle.spawn("shubert_taxi", new Vector3(0, 0, 0));
    trigger("vehiclePlayerEntering", taxi, p2, 1); trigger("vehiclePlayerEntered", taxi, p2);
    assert.equal(taxi.engine, false, "a passenger doesn't start it");
    trigger("vehiclePlayerEntering", taxi, p1, 0); trigger("vehiclePlayerEntered", taxi, p1);
    assert.equal(taxi.engine, true, "the driver does");
    trigger("vehiclePlayerExited", taxi, p2);
    assert.equal(taxi.engine, true, "passenger leaving changes nothing");
    trigger("vehiclePlayerExited", taxi, p1);
    assert.equal(taxi.engine, false, "driver out, engine off");
    taxi.engineLocked = true;
    trigger("vehiclePlayerEntering", taxi, p1, 0); trigger("vehiclePlayerEntered", taxi, p1);
    assert.equal(taxi.engine, false, "a locked engine stays off");
    taxi.destroy();

    // fuel: pumps through the third eye, gas cans, odometer
    const veh = Exports.get("inv-vehicles", "vehicles");
    assert.equal(veh.reloadPumps({ blip: { library: 0, id: 12, color: 6 }, stations: [{ id: "hp", label: "Hunters Point Gas", pumps: [{ x: 100, y: 0, z: 0 }, { y: 1 }] }] }), 1, "pumps without coordinates are skipped");
    const pumpCar = Vehicle.spawn("smith_v8", new Vector3(103, 0, 0));
    pumpCar.getFuel = () => pumpCar.fuel; pumpCar.getFuelCapacity = () => 50; pumpCar.getEngine = () => pumpCar.engine; pumpCar.fuel = 45;
    const savedPos = p1.position; const savedVehicle = p1.vehicle;
    p1.position = new Vector3(101, 0, 0); p1.vehicle = null;
    const aimPump = async () => { await sleep(70); fromClient(p1, "inv-core:targetAim", { type: "object", position: { x: 100.3, y: 0, z: 0.5 } }); await sleep(20); return lastEmit(p1, "inv-core:targetOptions"); };
    let pumpOffer = await aimPump();
    assert.deepEqual(pumpOffer.options.map((o) => o.label), ["Fill a gas can", "Fill the tank"], "third eye on a pump");
    assert.equal(pumpOffer.title, "Hunters Point Gas");
    const owner1 = core.ownerOf(p1);
    const cashBefore = await core.money.get(owner1, "cash");
    await core.money.add(owner1, "cash", 1000, "test float", "test");
    pumpCar.engine = true;
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: pumpOffer.seq, index: 1 }); await sleep(60);
    assert.match(lastEmit(p1, "inv-core:notify").text, /engine off/, "engine must be off");
    pumpCar.engine = false;
    pumpOffer = await aimPump();
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: pumpOffer.seq, index: 1 }); await sleep(900);
    assert.equal(pumpCar.fuel, 50, "tank filled");
    const expectFill = Math.ceil((5 / 3.785) * 27);
    assert.equal(await core.money.get(owner1, "cash"), cashBefore + 1000 - expectFill, `paid ${expectFill} cents at 27c a gallon`);

    const pocket1 = `pocket:${owner1}`;
    await inv.add(pocket1, "gas_can_empty", 1, { reason: "test" });
    pumpOffer = await aimPump();
    await sleep(320); fromClient(p1, "inv-core:targetSelect", { seq: pumpOffer.seq, index: 0 }); await sleep(80);
    assert.equal(await inv.count(pocket1, "gas_can"), 1, "can filled");
    assert.equal(await inv.count(pocket1, "gas_can_empty"), 0);
    await sleep(1600);
    pumpCar.fuel = 10;
    fromClient(p1, "inv-inventory:use", { item: "gas_can" }); await sleep(120);
    assert.ok(Math.abs(pumpCar.fuel - (10 + 5 * 3.785)) < 0.01, "pouring a can adds 5 gallons");
    assert.equal(await inv.count(pocket1, "gas_can_empty"), 1, "empty can back");
    assert.ok(veh.milesOf(pumpCar) >= 10000, "cars nobody owns read like used cars");
    pumpCar.destroy();
    p1.position = savedPos; p1.vehicle = savedVehicle;
    out = await cmd(p1, "/freeze Joe");
    assert.deepEqual(lastEmit(p2, "inv-admin:freeze"), { frozen: true });
    out = await cmd(p1, "/givemoney Joe cash 12.50");
    assert.match(out[0], /cash: \$12.50/);
    out = await cmd(p1, "/takemoney Joe cash 20");
    assert.match(out[0], /Not enough/);
    out = await cmd(p1, "/giveweapon Joe knife");
    assert.deepEqual(p2.weapons, [22]);
    out = await cmd(p1, "/takeweapons Joe");
    assert.deepEqual(p2.weapons, []);
    out = await cmd(p1, "/announce The docks are closed tonight");
    assert.equal(broadcast.at(-1), "[Announcement] The docks are closed tonight");
    out = await cmd(p2, "/kill Vito");
    assert.deepEqual(out, ["You can't do that."]);
    trigger("consoleCommand", "inv", ["setgroup", B, "mod"]); await sleep(30);
    out = await cmd(p2, "/heal Vito");
    assert.equal(p1.health, 100);
    out = await cmd(p2, "/givemoney Joe cash 5");
    assert.deepEqual(out, ["You can't do that."], "mod has no staff.money");

    // queue: max 3 players; 2 online -> one free slot
    const cq1 = conn(D, "Paulie"), cq2 = conn("e".repeat(32), "Henry"), cq3 = conn(C, "Leo");
    const r1 = trigger("playerConnecting", cq1).at(-1);
    let r1done = false; r1.then(() => (r1done = true));
    await sleep(20);
    assert.ok(r1done, "first admitted into the free slot");
    const r2 = trigger("playerConnecting", cq2).at(-1); let r2done = false; r2.then(() => (r2done = true));
    await sleep(1100);
    const r3 = trigger("playerConnecting", cq3).at(-1); let r3done = false; r3.then(() => (r3done = true));
    await sleep(3300);
    assert.ok(!r2done && !r3done, "server full: both wait");
    assert.ok(cq2.updates.some((u) => /of 2 in line/.test(u)), cq2.updates.join(" | "));
    assert.ok(cq3.updates.some((u) => /You are 1 of 2/.test(u)), "priority account first");
    const p3 = makePlayer(3, "Paulie", D, [5, 5, 5]); players.push(p3); trigger("playerConnect", p3); await sleep(20);
    players.splice(players.indexOf(p2), 1); trigger("playerDisconnect", p2);
    await sleep(1200);
    assert.ok(r3done && !r2done, "priority Leo admitted before Henry");
    cq2.reject("gave up"); await sleep(1100);
    assert.ok(r2done, "left connection released");
    const cq4 = conn(B, "Joe"); trigger("playerConnecting", cq4);
    assert.equal(Exports.get("connectqueue", "queue").list().find((e) => e.accountId === B).power, 50, "reconnect grace");

    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error("FAIL", err); process.exit(1); });
