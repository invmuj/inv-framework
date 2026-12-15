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
    setLocked(l) { this.locked = l; }, setFuel(f) { this.fuel = f; }, setModel(m) { this.model = m; return true; },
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
        playAnim(c, l, set) { this.anims.push(set ? [c, l, true] : [c, l]); return true; }, props: null,
        modelToHands(on, l, r) { this.props = on ? { l, r } : null; }, modelToMouth(m) { this.mouth = m; }, clearHandModels() { this.props = null; this.mouth = null; }, putInVehicle(v) { this.seatedIn = v; return true; }, setModel(m) { this.model = m; }, setModelColor(c) { this.modelColor = c; }, setAnimStyle(c, n) { this.walk = n; }, clearAnimStyle() { this.walk = null; }, stopAnim() { this.anims.push(["stop"]); }, anims: [],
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
    const RESOURCES = ["inv-data", "inv-core", "inv-menu", "inv-player"];
    for (const r of RESOURCES) load(r);
    for (const r of RESOURCES) trigger("resourceStart", r);
    const core = Exports.get("inv-core", "core");
    await core.ready(); await sleep(250);
    const db = Exports.get("inv-data", "db");
    const chars = JSON.parse(require("fs").readFileSync(path.join(ROOT, "inv-player/data/characters.json"))).characters;
    const starters = new Set(chars.filter((c) => !c.hidden && ["citizens", "italian", "irish", "black", "chinese", "sicilian", "workers"].includes(c.category)).map((c) => c.index));

    const A = "a".repeat(32), B = "b".repeat(32);
    const p1 = makePlayer(1, "Vito", A, [10, 20, 0]); players.push(p1);
    trigger("playerConnect", p1); await sleep(150);
    assert.ok(starters.has(p1.model), `new player gets a starter look, got ${p1.model}`);
    let row = await db.one("SELECT * FROM inv_player_profiles WHERE account_id = ?", [A]);
    assert.equal(Number(row.model), p1.model, "look saved");
    assert.deepEqual([p1.position.x, p1.position.y], [10, 20], "first join: no saved position, stays at spawn");

    const p2 = makePlayer(2, "Joe", B, [0, 0, 0]); players.push(p2);
    trigger("playerConnect", p2); await sleep(150);
    assert.notEqual(p2.model, p1.model, "second player gets a look nobody has");

    // last position
    p1.position = new Vector3(-150.5, 420.25, -20); p1.rotation = new Quaternion(0.7, 0, 0, 0.7);
    trigger("playerDisconnect", p1); players.splice(players.indexOf(p1), 1); await sleep(100);
    row = await db.one("SELECT * FROM inv_player_profiles WHERE account_id = ?", [A]);
    assert.deepEqual([Number(row.x), Number(row.y), Number(row.z)], [-150.5, 420.25, -20], "position saved on leaving");
    const back = makePlayer(5, "Vito", A, [0, 0, 0]); players.push(back);
    const realEmit = back.emit.bind(back);
    back.emit = (n, payload) => {
        realEmit(n, payload);
        if (n === "inv-player:groundAt") {
            const d = JSON.parse(payload);
            setTimeout(() => fromClient(back, "inv-core:reply", { token: d.token, data: { z: -12 } }), 5);
        }
    };
    trigger("playerConnect", back); await sleep(150);
    assert.deepEqual([back.position.x, back.position.y], [-150.5, 420.25], "rejoin puts you where you left");
    assert.equal(back.rotation.w, 0.7, "facing too");
    assert.equal(back.model, p1.model, "same look as before");
    back.position = new Vector3(-150.5, 420.25, -80);
    await sleep(3700); // settled first (1.2 s), then the landing check (every 2 s)
    assert.deepEqual([back.position.x, back.position.y, back.position.z], [-150.5, 420.25, -11], "fell under the map after joining: lifted onto the ground");
    back.virtualWorld = 3; back.position = new Vector3(1, 2, 3);
    trigger("playerDisconnect", back); players.splice(players.indexOf(back), 1); await sleep(100);
    row = await db.one("SELECT x FROM inv_player_profiles WHERE account_id = ?", [A]);
    assert.equal(Number(row.x), -150.5, "not saved inside another virtual world");

    // hot restart of inv-player must not teleport
    p2.position = new Vector3(7, 7, 7);
    await db.execute("UPDATE inv_player_profiles SET x = 99, y = 99, z = 0, rw = 1, rx = 0, ry = 0, rz = 0 WHERE account_id = ?", [B]);
    trigger("resourceStop", "inv-player"); await sleep(50);
    trigger("resourceStart", "inv-player"); await sleep(250);
    assert.equal(p2.position.x, 7, "restart doesn't move people who are playing");

    // M menu and animations
    const opened = (name) => [...p2.emitted].reverse().find(([n, d]) => n === "inv-menu:open" && d.name === name)?.[1];
    const rowIndex = (name, label) => {
        const els = opened(name).data.elements;
        let i = els.findIndex((e) => e.label === label);
        if (i < 0) i = els.findIndex((e) => (e.label || "").includes(label));
        assert.ok(i >= 0, `${name} has '${label}'`);
        return i;
    };
    const submit = async (name, label) => { await sleep(160); fromClient(p2, "inv-menu:submit", { namespace: "inv-player", name, index: rowIndex(name, label) }); await sleep(60); };
    await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50);
    assert.ok(opened("personal"), "M opens the personal menu");
    await submit("personal", "Animations");
    const groups = opened("anims").data.elements.map((e) => e.label);
    assert.equal(groups[0], "Favourites");
    assert.ok(groups.includes("Smoking") && groups.includes("Sitting"), "grouped");
    await submit("anims", "Smoking");
    const scenes = opened("scenes").data.elements;
    assert.ok(!scenes.some((e) => /^sc_/.test(e.label)), "readable names, no sc_ prefix");
    const single = scenes.findIndex((e) => !e.submenu && e.value === undefined && !/page/.test(e.label));
    await sleep(160); fromClient(p2, "inv-menu:submit", { namespace: "inv-player", name: "scenes", index: single >= 0 ? single : 0 }); await sleep(60);
    if (opened("clips") && [...p2.emitted].reverse().find(([n]) => n === "inv-menu:open")[1].name === "clips") {
        await sleep(160); fromClient(p2, "inv-menu:submit", { namespace: "inv-player", name: "clips", index: 0 }); await sleep(60);
    }
    await submit("clip", "Play");
    assert.ok(p2.anims.length >= 1 && /^sc_/i.test(p2.anims.at(-1)[0]), "Play plays the clip");
    await submit("clip", "Add to favourites");
    row = await db.one("SELECT favourites FROM inv_player_profiles WHERE account_id = ?", [B]);
    assert.equal(JSON.parse(row.favourites).length, 1, "favourite saved");
    await sleep(320); fromClient(p2, "inv-player:stopAnim", {}); await sleep(30);
    assert.deepEqual(p2.anims.at(-1), ["stop"], "X stops");

    // story-only clips are hidden from players
    const all = JSON.parse(require("fs").readFileSync(path.join(ROOT, "inv-player/data/animations.json")));
    const storyOnly = all.categories.flatMap((c) => c.scenes).flatMap((s) => s.clips).find((c) => c.where.every((w) => w === "story"));
    let out = await cmd(p2, `/e ${storyOnly.clip}`);
    assert.notEqual(p2.anims.at(-1)[0], storyOnly.clip, "story-only clip is not offered");
    out = await cmd(p2, "/e lean wall");
    assert.match(opened("scenes").data.title, /Search: lean wall/);
    p2.vehicle = {};
    const before = p2.anims.length;
    out = await cmd(p2, "/e sc_man_smoke_in");
    assert.equal(p2.anims.length, before, "no animations in a car");
    p2.vehicle = null;

    // walk style and outfit colour persist
    await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50);
    await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50);
    assert.equal(opened("personal").data.elements.some((e) => e.label === "Outfit colour"), false, "no colour slider on a look without colours");
    trigger("consoleCommand", "inv", ["setgroup", B, "owner"]); await sleep(30);
    await cmd(p2, "/model Joe 3");
    await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50);
    if (!opened("personal") || [...p2.emitted].reverse().find(([n]) => n === "inv-menu:open" || n === "inv-menu:closeAll")[0] !== "inv-menu:open") { await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50); }
    await submit("personal", "Walk style");
    await submit("walk", "Fat man");
    assert.equal(p2.walk, "FatMan");
    fromClient(p2, "inv-menu:change", { namespace: "inv-player", name: "personal", index: rowIndex("personal", "Outfit colour"), value: 3 }); await sleep(50);
    row = await db.one("SELECT walk_style, model_color FROM inv_player_profiles WHERE account_id = ?", [B]);
    assert.equal(row.walk_style, "FatMan");
    assert.equal(Number(row.model_color), 3);

    // emotes (esx_animations-style list)
    await sleep(320); fromClient(p2, "inv-player:stopAnim", {}); await sleep(30);
    out = await cmd(p2, "/e smoke");
    assert.deepEqual(p2.anims.at(-1), ["sc_man_smoke_in", false], "scene starts with its start clip");
    assert.equal(p2.props.r, 60, "cigarette in hand");
    await sleep(2200);
    assert.deepEqual(p2.anims.at(-1), ["sc_man_smoke_stat_a", true], "then holds the loop");
    await sleep(320); fromClient(p2, "inv-player:stopAnim", {}); await sleep(30);
    assert.deepEqual(p2.anims.at(-1), ["sc_man_smoke_out", false], "X plays the finish");
    assert.equal(p2.props.r, 60, "cigarette kept until the finish ends");
    await sleep(2200);
    assert.equal(p2.props, null, "props cleared after");
    assert.deepEqual(p2.anims.at(-1), ["stop"]);
    out = await cmd(p2, "/e taunt1");
    assert.deepEqual(p2.anims.at(-1), ["CC_TAUNT01-A", false, true], "set clips use the anim set");
    out = await cmd(p2, "/e handsup");
    assert.equal(p2.walk, "ManHandsUp", "attitude = walk style");
    await sleep(320); fromClient(p2, "inv-player:stopAnim", { moved: true }); await sleep(30);
    assert.equal(p2.walk, "ManHandsUp", "walking doesn't cancel an attitude");
    await sleep(320); fromClient(p2, "inv-player:stopAnim", {}); await sleep(30);
    assert.equal(p2.walk, "FatMan", "X brings your own walk back");
    out = await cmd(p2, "/e notes");
    assert.ok(p2.emitted.some(([n]) => n === "inv-player:animStarted"), "client is told so it can free the controls");
    await sleep(320); fromClient(p2, "inv-player:stopAnim", { moved: true }); await sleep(30);
    assert.deepEqual(p2.anims.at(-1), ["stop"], "moving cancels an animation");
    assert.ok(p2.emitted.some(([n]) => n === "inv-player:animStopped"));
    out = await cmd(p2, "/e wave");
    assert.deepEqual(p2.anims.at(-1), ["sc_gestA_M_hand_wave", false]);
    await sleep(3300);
    assert.deepEqual(p2.anims.at(-1), ["stop"], "one-shot lets go of the controls");

    await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50);
    if (!opened("personal") || [...p2.emitted].reverse().find(([n]) => n === "inv-menu:open" || n === "inv-menu:closeAll")[0] !== "inv-menu:open") { await sleep(320); fromClient(p2, "inv-player:menu", {}); await sleep(50); }
    await submit("personal", "Animations");
    const animRows = opened("anims").data.elements.map((e) => e.label);
    assert.ok(animRows.indexOf("Greetings &amp; gestures") < animRows.indexOf("Smoking"), "emotes come before the full lists");
    await submit("anims", "Greetings");
    await submit("emotes", "Nod hello");
    assert.deepEqual(p2.anims.at(-1), ["sc_gestA_M_greet_nod", false]);
    await submit("emotes", "Add the last one to favourites");
    row = await db.one("SELECT favourites FROM inv_player_profiles WHERE account_id = ?", [B]);
    assert.ok(JSON.parse(row.favourites).includes("emote:nod"), "emote favourite saved");

    const api = Exports.get("inv-player", "player");
    current = "inv-test";
    assert.equal(api.registerEmotes("inv-test", { id: "dance", label: "Dances", emotes: [{ id: "jig", label: "Jig", type: "loop", clip: "sc_man_smoke_stat_a" }, { id: "BAD id", type: "loop" }] }), 1, "bad emotes are skipped");
    current = null;
    out = await cmd(p2, "/e jig");
    assert.deepEqual(p2.anims.at(-1), ["sc_man_smoke_stat_a", true], "other resources can add emotes");
    trigger("resourceStop", "inv-test");
    const before2 = p2.anims.length;
    out = await cmd(p2, "/e jig");
    assert.equal(p2.anims.length, before2, "their emotes leave with them");

    trigger("consoleCommand", "inv", ["setgroup", B, "owner"]); await sleep(30);
    out = await cmd(p2, "/model Joe 5");
    assert.equal(p2.model, 5, "staff can change a look");
    // weapons kept between sessions, like ESX's loadout
    const C = "c".repeat(32);
    const gunman = (id, pos) => {
        const p = makePlayer(id, "Tommy", C, pos);
        p.loadout = []; p.given = [];
        p.getWeapons = () => p.loadout.map((w) => ({ ...w }));
        p.giveWeapon = (w, ammo) => { p.given.push([w, ammo]); p.loadout.push({ weaponId: w, ammo, clip: 0 }); };
        p.setWeaponAmmo = (w, ammo, clip) => { const x = p.loadout.find((l) => l.weaponId === w); if (x) { x.ammo = ammo; x.clip = clip; } };
        return p;
    };
    const t1 = gunman(7, [0, 0, 0]); players.push(t1);
    trigger("playerConnect", t1); await sleep(150);
    t1.loadout = [{ weaponId: 11, ammo: 150, clip: 50 }, { weaponId: 2, ammo: 21, clip: 7 }];
    trigger("playerWeaponAdd", t1, 11, 150, 50); await sleep(3300);
    let rows = await db.query("SELECT weapon_id, ammo, clip FROM inv_player_weapons WHERE account_id = ? ORDER BY weapon_id", [C]);
    assert.deepEqual(rows.map((r) => [Number(r.weapon_id), Number(r.ammo), Number(r.clip)]), [[2, 21, 7], [11, 150, 50]], "saved a few seconds after a change");
    t1.loadout[0].ammo = 90;
    trigger("playerDisconnect", t1); players.splice(players.indexOf(t1), 1); await sleep(150);
    rows = await db.query("SELECT ammo FROM inv_player_weapons WHERE account_id = ? AND weapon_id = 11", [C]);
    assert.equal(Number(rows[0].ammo), 90, "saved on leaving, ammo included");
    const t2 = gunman(8, [0, 0, 0]); players.push(t2);
    trigger("playerConnect", t2); await sleep(200);
    assert.deepEqual(t2.given.sort((a, b) => a[0] - b[0]), [[2, 21], [11, 90]], "guns given back on the next join");
    assert.equal(t2.loadout.find((w) => w.weaponId === 11).clip, 50, "loaded clip too");
    t2.loadout = [];
    trigger("inv-core:sessionEnded", t2);
    rows = await db.query("SELECT COUNT(*) AS n FROM inv_player_weapons WHERE account_id = ?", [C]);
    assert.equal(Number(rows[0].n), 2, "an empty report right after joining doesn't wipe the loadout");
    // Leaving: the game may already say 0, 0, 0; the last snapshot is saved instead
    const D = "d".repeat(32);
    const p9 = makePlayer(9, "Henry", D, [0, 0, 0]); players.push(p9);
    trigger("playerConnect", p9); await sleep(150);
    p9.position = new Vector3(-300, 500, -15);
    await sleep(3300);
    p9.position = new Vector3(0, 0, 0);
    trigger("playerDisconnect", p9); players.splice(players.indexOf(p9), 1); await sleep(150);
    row = await db.one("SELECT x, y, z FROM inv_player_profiles WHERE account_id = ?", [D]);
    assert.deepEqual([Number(row.x), Number(row.y), Number(row.z)], [-300, 500, -15], "0, 0, 0 on leaving: the last snapshot is saved");
    // Saved far under the map (an old save): held above the spot, then put on the ground found there
    await db.execute("UPDATE inv_player_profiles SET z = -1900 WHERE account_id = ?", [D]);
    const p10 = makePlayer(10, "Henry", D, [0, 0, 0]); players.push(p10);
    const emit10 = p10.emit.bind(p10);
    p10.emit = (n, payload) => {
        emit10(n, payload);
        if (n === "inv-player:groundAt") {
            const d = JSON.parse(payload);
            setTimeout(() => fromClient(p10, "inv-core:reply", { token: d.token, data: { z: -16 } }), 5);
        }
    };
    trigger("playerConnect", p10); await sleep(1200);
    assert.deepEqual([p10.position.x, p10.position.y, p10.position.z], [-300, 500, -15], "under the map: put on the ground at the saved spot");
    console.log("ALL PASS");
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
