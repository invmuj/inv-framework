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
const teamsMade = new Map();
globalThis.Team = { getByName: (n) => teamsMade.get(n) || 0, create: (n) => { const id = teamsMade.size + 1; teamsMade.set(n, id); return id; }, setFriendlyFire() {} };
globalThis.Weapon = { getBaseDamage: (id) => (id === 2 ? { near: 60, mid: 40, far: 20, range1: 10, range2: 30, maxRange: 60 } : null), getDamageMultiplier: () => 1 };

function load(res) { current = res; require(path.join(ROOT, res, "server", "main.js")); current = null; }
function makePlayer(id, nickname, accountId, pos) {
    return {
        id, nickname, accountId, messages: [], emitted: [], kicked: null, ping: 30, health: 50, weapons: [],
        position: new Vector3(...pos), virtualWorld: 0,
        kick(r) { this.kicked = r; }, emit(n, payload) { this.emitted.push([n, JSON.parse(payload)]); },
        setNametagVisible(v) { this.nametag = v; }, setNametagHealthVisible(v) { this.nametagHealth = v; },
        getHealth() { return this.health; }, setHealth(v) { this.health = v; }, restoreHealth() { this.health = 100; }, kill() { this.health = 0; },
        getVehicle() { return null; }, team: 0, setTeam(t) { this.team = t; }, rotation: { w: 1, x: 0, y: 0, z: 0 },
        setModel() {}, setModelColor() {}, setAnimStyle() {}, clearAnimStyle() {}, setVirtualWorld(w) { this.virtualWorld = w; },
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
    const RESOURCES = ["inv-data", "inv-core", "inv-menu", "inv-player", "inv-organizations"];
    for (const r of RESOURCES) load(r);
    for (const r of RESOURCES) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(300);
    const orgsApi = Exports.get("inv-organizations", "organizations");
    const db = Exports.get("inv-data", "db");
    const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32), D = "d".repeat(32);
    const vito = makePlayer(1, "Vito", A, [0, 0, 0]), joe = makePlayer(2, "Joe", B, [30, 0, 0]);
    const sal = makePlayer(3, "Sal", C, [200, 0, 0]), tony = makePlayer(4, "Tony", D, [202, 0, 0]);
    players.push(vito, joe, sal, tony);
    for (const p of players) trigger("playerConnect", p);
    await sleep(200);
    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]); await sleep(30);
    const opened = (p, name) => [...p.emitted].reverse().find(([n, d]) => n === "inv-menu:open" && d.name === name)?.[1];
    const pick = async (p, ns, name, label) => {
        const els = opened(p, name).data.elements;
        let i = els.findIndex((e) => e.label === label);
        if (i < 0) i = els.findIndex((e) => (e.label || "").includes(label));
        assert.ok(i >= 0, `${name} has '${label}': ${els.map((e) => e.label).join(" | ")}`);
        await sleep(160); fromClient(p, "inv-menu:submit", { namespace: ns, name, index: i }); await sleep(80);
    };

    // organizations
    const vinci = orgsApi.organizations().find((o) => o.id === "vinci");
    assert.deepEqual(vinci.ranks.map((r) => r.id), ["associate", "soldier", "capo", "consigliere", "underboss", "boss"]);
    assert.ok(vinci.ranks.find((r) => r.id === "boss").npcOnly, "canon families keep their top ranks for NPCs");
    let out = await cmd(vito, "/org set Joe vinci boss");
    assert.match(out[0], /held by an NPC/);
    out = await cmd(vito, "/org set Joe vinci soldier");
    assert.match(out[0], /Soldier, Vinci family/);
    assert.ok(joe.team > 0, "family members share a team (no friendly fire)");
    assert.equal(orgsApi.hasPermission(joe, "rackets.collect"), true, "soldiers collect protection");
    assert.equal(orgsApi.hasPermission(joe, "start_racket"), false);

    // the racket pays the family
    vito.position = new Vector3(50, 50, 0);
    out = await cmd(vito, "/racket add freddys 25 Freddy's Bar");
    out = await cmd(vito, "/racket resistance freddys 100");
    vito.position = new Vector3(40, 50, 0);
    trigger("playerWeaponThrow", vito, 21, { x: 1, y: 0, z: 0.3 }, 12); await sleep(40);
    assert.equal(orgsApi.rackets.pressure("freddys")[`account:${A}`], undefined, "a man with no family frightens nobody");
    assert.match(lastEmit(vito, "inv-core:notify").text, /no family/);
    joe.position = new Vector3(40, 50, 0);
    trigger("playerWeaponFire", joe, 2, { x: 40, y: 50, z: 1 }, { x: 1, y: 0, z: 0 }); await sleep(30);
    trigger("playerWeaponThrow", joe, 21, { x: 1, y: 0, z: 0.3 }, 12); await sleep(40);
    assert.equal(orgsApi.rackets.list()[0].protectedBy, "org:vinci", "Freddy's now pays the Vinci family");
    await db.execute("UPDATE inv_rackets SET last_collected = ? WHERE id = 'freddys'", [new Date(Date.now() - 30 * 3600000).toISOString().slice(0, 19).replace("T", " ")]);
    trigger("resourceStop", "inv-organizations"); load("inv-organizations"); trigger("resourceStart", "inv-organizations"); await sleep(300);
    joe.position = new Vector3(49, 50, 0);
    await sleep(70); fromClient(joe, "inv-core:targetAim", { type: "object", position: { x: 50, y: 50, z: 1 } }); await sleep(20);
    const offer = lastEmit(joe, "inv-core:targetOptions");
    assert.deepEqual(offer.options.map((o) => o.label), ["Collect the envelope"]);
    await sleep(320); fromClient(joe, "inv-core:targetSelect", { seq: offer.seq, index: 0 }); await sleep(80);
    assert.equal(await core.money.get("org:vinci", "dirty"), 2500, "envelope into the family treasury");

    // the racket editor: /racket, add with text boxes, move and size with sliders
    vito.position = new Vector3(300, 300, 10);
    vito.rotation = { w: 1, x: 0, y: 0, z: 0 };
    vito.emitted = [];
    out = await cmd(vito, "/racket");
    const adminRows = opened(vito, "rackets-admin").data.elements.map((e) => e.label);
    assert.equal(adminRows.at(-1), "Add a new business here", "adding is the last line");
    await pick(vito, "inv-organizations", "rackets-admin", "Add a new business here");
    assert.equal(lastEmit(vito, "inv-menu:dialog").name, "racket-name");
    await sleep(320); fromClient(vito, "inv-menu:dialogSubmit", { namespace: "inv-organizations", name: "racket-name", value: "Joe's Diner" }); await sleep(60);
    const priceBox = lastEmit(vito, "inv-menu:dialog");
    assert.equal(priceBox.name, "racket-price");
    assert.equal(priceBox.data.value, "25", "a diner: $25 suggested");
    assert.match(priceBox.data.label, /joes-diner/, "shows the id it gets");
    await sleep(320); fromClient(vito, "inv-menu:dialogSubmit", { namespace: "inv-organizations", name: "racket-price", value: "30" }); await sleep(120);
    let diner = orgsApi.rackets.list().find((b) => b.id === "joes-diner");
    assert.equal(diner.payCents, 3000);
    assert.equal(opened(vito, "racket-edit").data.title, "Joe&#39;s Diner");
    assert.equal(lastEmit(vito, "inv-core:debugBoxes").on, true, "boxes drawn while editing");
    const editIndex = (label) => opened(vito, "racket-edit").data.elements.findIndex((e) => e.label === label);
    fromClient(vito, "inv-menu:change", { namespace: "inv-organizations", name: "racket-edit", index: editIndex("Width"), value: 6 }); await sleep(30);
    fromClient(vito, "inv-menu:change", { namespace: "inv-organizations", name: "racket-edit", index: editIndex("Move east / west"), value: 2.5 }); await sleep(30);
    fromClient(vito, "inv-menu:change", { namespace: "inv-organizations", name: "racket-edit", index: editIndex("Turn"), value: 90 }); await sleep(600);
    const saved = await db.one("SELECT x, sx, heading FROM inv_rackets WHERE id = 'joes-diner'");
    assert.deepEqual([Number(saved.x), Number(saved.sx), Number(saved.heading)], [302.5, 6, 90], "moved, widened, turned and saved");
    const drawn = lastEmit(vito, "inv-core:debugBoxes");
    await sleep(1100);
    const box = lastEmit(vito, "inv-core:debugBoxes").boxes.find((b) => b.label === "Joe's Diner");
    assert.deepEqual([box.center.x, box.half.x], [302.5, 3], "the drawing follows");
    await sleep(160); fromClient(vito, "inv-menu:cancel", { namespace: "inv-organizations", name: "racket-edit" }); await sleep(40);
    assert.equal(lastEmit(vito, "inv-core:debugBoxes").on, false, "drawing off when the editor closes");

    // a crew of their own, through the M menu
    out = await cmd(sal, "/org found The Southport Boys");
    assert.match(out[0], /Crew boss/);
    assert.equal(orgsApi.getMembership(sal).org.id, "the-southport-boys");
    await sleep(320); fromClient(sal, "inv-player:menu", {}); await sleep(60);
    await pick(sal, "inv-player", "personal", "Organization");
    assert.equal(opened(sal, "org").data.title, "The Southport Boys");
    await pick(sal, "inv-organizations", "org", "Invite someone nearby");
    await pick(sal, "inv-organizations", "invite", "Tony");
    assert.match(lastEmit(tony, "inv-core:notify").text, /invites you into the The Southport Boys|invites you into the Southport/);
    out = await cmd(tony, "/org");
    await pick(tony, "inv-organizations", "org", "Join the");
    assert.equal(orgsApi.getMembership(tony).rank.id, "associate");
    assert.equal(teamsMade.size >= 2, true, "crews get a team too");

    await sleep(320); out = await cmd(sal, "/org");
    await pick(sal, "inv-organizations", "org", "Members");
    await pick(sal, "inv-organizations", "members", "Tony");
    const actions = opened(sal, "member").data.elements.map((e) => e.label);
    assert.deepEqual(actions, ["Drop from the The Southport Boys"], "a crew boss drops associates but promotes nobody");
    await pick(sal, "inv-organizations", "member", "Drop from");
    assert.equal(orgsApi.getMembership(tony), null);

    out = await cmd(vito, "/org set Tony the-southport-boys capo");
    assert.match(out[0], /already has 1 Crew boss/, "one Crew boss per crew");

    // Vinci members see the NPC leaders
    out = await cmd(joe, "/org");
    await pick(joe, "inv-organizations", "org", "Members");
    const memberRows = opened(joe, "members").data.elements.map((e) => `${e.label}=${e.rightLabel}`);
    assert.ok(memberRows.includes("Frank Vinci=Boss") && memberRows.includes("Joe=Soldier"), memberRows.join(", "));

    // disband
    out = await cmd(sal, "/org");
    await pick(sal, "inv-organizations", "org", "Disband");
    await pick(sal, "inv-organizations", "leave", "Yes, disband it");
    assert.equal(orgsApi.getMembership(sal), null);
    assert.ok(!orgsApi.organizations().some((o) => o.id === "the-southport-boys"), "crew gone");
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
