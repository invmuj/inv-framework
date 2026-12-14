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
const shopItems = new Map();
globalThis.Shop = { setItem: (shop, slot, enabled, visible, price) => shopItems.set(`${shop}#${slot}`, { enabled, visible, price }), clearItem: (shop, slot) => shopItems.delete(`${shop}#${slot}`) };

function load(res) { current = res; require(path.join(ROOT, res, "server", "main.js")); current = null; }
function makePlayer(id, nickname, accountId, pos) {
    return {
        id, nickname, accountId, messages: [], emitted: [], kicked: null, ping: 30, health: 50, weapons: [],
        position: new Vector3(...pos), virtualWorld: 0,
        kick(r) { this.kicked = r; }, emit(n, payload) { this.emitted.push([n, JSON.parse(payload)]); },
        setNametagVisible(v) { this.nametag = v; }, setNametagHealthVisible(v) { this.nametagHealth = v; },
        getHealth() { return this.health; }, setHealth(v) { this.health = v; }, restoreHealth() { this.health = 100; }, kill() { this.health = 0; },
        getVehicle() { return null; }, removed: [], removeWeapon(id) { this.removed.push(id); }, money: 0, getMoney() { return this.money; }, addMoney(d) { this.money = Math.round((this.money + d) * 100) / 100; }, removeMoney(d) { this.money = Math.max(0, Math.round((this.money - d) * 100) / 100); }, setVirtualWorld(w) { this.virtualWorld = w; },
        giveWeapon(id, ammo) { this.weapons.push(id); }, getWeapons() { return this.weapons.map((id) => ({ id })); }, getCurrentWeapon() { return 22; },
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
    for (const r of ["inv-data", "inv-core", "inv-shops"]) load(r);
    for (const r of ["inv-data", "inv-core", "inv-shops"]) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(150);
    const A = "a".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [0, 0, 0]); players.push(p1);
    p1.money = 999;
    trigger("playerConnect", p1); await sleep(80);
    assert.equal(p1.money, 0, "native money shows INV cash on join, not what the game had");
    const owner = core.ownerOf(p1);
    await core.money.add(owner, "cash", 1250, "test", "test");
    assert.equal(p1.money, 12.5, "every cash change reaches the native counter");

    trigger("playerShopBuy", p1, "Gas station", 1, 0, 3.75, false, "missions/Lokace_Gas_Station/Gas_station/GasStationShopMenu"); await sleep(60);
    assert.equal(await core.money.get(owner, "cash"), 875, "native purchase charged to INV cash");
    assert.equal(p1.money, 8.75);

    trigger("playerShopBuy", p1, "Gas station", 1, 0, 50, false, "x"); await sleep(60);
    assert.equal(await core.money.get(owner, "cash"), 875, "can't go below zero");
    assert.equal(p1.money, 8.75, "native counter put back to the real balance");

    // licences and the gun shop
    assert.deepEqual(lastEmit(p1, "inv-shops:access").barred, { Gunshop: "The clerk asks for your pistol permit. No permit, no sale." }, "client told the legal gun shop is barred");
    trigger("playerShopBuy", p1, "Gunshop", 3, 2, 3.1, false, "missions/Lokace_Gunshop/Gun_shop/GunshopMenu"); await sleep(60);
    assert.deepEqual(p1.removed, [2], "a gun bought anyway is taken back");
    assert.equal(await core.money.get(owner, "cash"), 875, "and nothing charged");
    trigger("playerShopBuy", p1, "Harry's gunshop", 0, 11, 3.75, false, "x"); await sleep(60);
    assert.equal(await core.money.get(owner, "cash"), 500, "Harry's black market asks no papers");

    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);
    let out = await cmd(p1, "/license Vito give firearms");
    assert.match(out[0], /now holds a Pistol permit/);
    assert.deepEqual(lastEmit(p1, "inv-shops:access").barred, {}, "permit: gun shop open");
    assert.equal(await core.licenses.has(owner, "firearms"), true);
    trigger("playerShopBuy", p1, "Gunshop", 3, 2, 3.1, false, "y"); await sleep(60);
    assert.equal(await core.money.get(owner, "cash"), 190, "permit holders pay as normal");

    const shops = Exports.get("inv-shops", "shops");
    current = "inv-police";
    shops.addRule("inv-police", { name: "inv-police:wanted", shops: ["Gunshop", "Harry's gunshop"], check: () => "You're wanted. Nobody will sell to you." });
    current = null;
    assert.equal(Object.keys(lastEmit(p1, "inv-shops:access").barred).length, 2, "other resources can add rules");
    trigger("resourceStop", "inv-police");
    assert.deepEqual(lastEmit(p1, "inv-shops:access").barred, {}, "their rules leave with them");
    out = await cmd(p1, "/license Vito take firearms");
    assert.equal(Object.keys(lastEmit(p1, "inv-shops:access").barred)[0], "Gunshop", "permit taken: barred again");

    assert.equal(shops.reload({ "Gas station": { "0": { price: 0.27 }, "2": { enabled: false }, "x": { price: 1 } } }), 2, "bad slots skipped");
    assert.deepEqual(shopItems.get("Gas station#0"), { enabled: true, visible: undefined, price: 0.27 });
    assert.equal(shopItems.get("Gas station#2").enabled, false);
    trigger("resourceStop", "inv-shops");
    assert.equal(shopItems.size, 0, "overrides removed with the resource");
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
