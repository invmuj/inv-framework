const { engineList } = require("./setup");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const ROOT = path.resolve(__dirname, "..", "..", "resources");

const handlers = new Map();
let current = null;
const exportsByRes = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Vector3 {
    constructor(x, y, z) {
        Object.assign(this, { x, y, z });
    }
}
globalThis.Vector3 = Vector3;
globalThis.Quaternion = class { constructor(w, x, y, z) { Object.assign(this, { w, x, y, z }); } };
globalThis.Events = {
    on(name, fn) {
        if (!handlers.has(name)) handlers.set(name, []);
        handlers.get(name).push(fn);
    },
    emit(name, ...args) {
        for (const fn of handlers.get(name) || []) fn(...args);
    },
    onClient() {},
};
function trigger(name, ...args) {
    return (handlers.get(name) || []).map((fn) => fn(...args));
}
globalThis.Exports = {
    register(name, value) {
        if (!exportsByRes.has(current)) exportsByRes.set(current, {});
        exportsByRes.get(current)[name] = value;
    },
    get(res, name) {
        const v = (exportsByRes.get(res) || {})[name];
        if (!v) throw new Error(`no export ${res}.${name}`);
        return v;
    },
};
const time = { hour: 9, minute: 58 };
const players = [];
globalThis.World = { get players() { return engineList(players); }, getTime: () => ({ ...time }) };
globalThis.Chat = { sendToPlayer: (p, t) => p.messages.push(t) };
const doorStates = new Map();
globalThis.Door = {
    getCatalog: () => [
        { id: "0x1", name: "MF_door_entrance00", position: new Vector3(100, 200, 5) },
        { id: "0x2", name: "MF_door_HALL", position: new Vector3(104, 200, 5) },
        { id: "0x3", name: "BRUSKI_door_vstup", position: new Vector3(-500, 50, 2) },
    ],
    getState: (id) => doorStates.get(id) || { open: false, locked: false },
    setState: (id, open, locked) => (doorStates.set(id, { open, locked }), true),
    reset: (id) => (doorStates.delete(id), true),
};
globalThis.Lift = { getCatalog: () => [{ id: "0xL", name: "elevator_tech_pha", position: new Vector3(10, 10, 0), floorHeights: [0, 81] }] };
const webhook = [];
globalThis.fetch = async (url, opts) => webhook.push(JSON.parse(opts.body).content);

function load(res) {
    current = res;
    require(path.join(ROOT, res, "server", "main.js"));
    current = null;
}
function makePlayer(id, nickname, accountId) {
    const p = { id, nickname, accountId, messages: [], kicked: null, position: new Vector3(0, 0, 0), kick(r) { this.kicked = r; } };
    return p;
}
function conn(accountId) {
    return { accountId, rejected: null, updates: [], reject(r) { this.rejected = r; }, update(m) { this.updates.push(m); } };
}
async function cmd(p, line) {
    const [c, ...a] = line.replace(/^\//, "").split(" ");
    p.messages = [];
    await Promise.all(trigger("playerCommand", p, c, a));
    await sleep(20);
    return p.messages;
}

(async () => {
    process.chdir(require("./setup").workdir);
    load("inv-data");
    load("inv-core");
    load("inv-scout");
    trigger("resourceStart", "inv-data");
    trigger("resourceStart", "inv-core");
    trigger("resourceStart", "inv-scout");
    const core = Exports.get("inv-core", "core");
    await core.ready();
    await sleep(50);
    assert.ok(core.isReady());

    const A = "a".repeat(32), B = "b".repeat(32);
    const c1 = conn(A); await trigger("playerConnecting", c1)[0];
    assert.equal(c1.rejected, null, "valid account admitted");
    const bad = conn("nope"); await trigger("playerConnecting", bad)[0];
    assert.ok(bad.rejected, "invalid account rejected");

    const p1 = makePlayer(1, "Vito", A), p2 = makePlayer(2, "Joe", B);
    players.push(p1, p2);
    trigger("playerConnect", p1); trigger("playerConnect", p2);
    await sleep(50);
    assert.equal(core.getAccountId(p1), A);

    let out = await cmd(p1, "/whoami");
    assert.match(out[0], /group user/);
    out = await cmd(p1, "/scout");
    assert.deepEqual(out, ["You can't do that."]);
    out = await cmd(p1, "/help");
    assert.ok(out.some((l) => l.startsWith("/help")) && !out.some((l) => l.startsWith("/ban")), "help filtered");

    trigger("consoleCommand", "inv", ["setgroup", A, "owner"]);
    await sleep(50);
    out = await cmd(p1, "/whoami");
    assert.match(out[0], /group owner/);
    out = await cmd(p1, "/setgroup Joe mod");
    assert.match(out[0], /now mod/);
    out = await cmd(p2, "/setgroup Vito admin");
    assert.deepEqual(out, ["You can't do that."], "mod lacks staff.setgroup");
    out = await cmd(p1, "/setgroup Joe nonsense");
    assert.match(out[0], /must be one of/);

    const m = core.money;
    assert.equal(m.parse("12.5"), 1250);
    assert.equal(m.parse("$3"), 300);
    assert.equal(m.parse("1.234"), null);
    assert.equal(m.format(123456), "$1,234.56");
    assert.equal(await m.add("character:1", "cash", 5000, "test grant", "console"), 5000);
    assert.equal(await m.remove("character:1", "cash", 9999, "too much"), false);
    assert.equal(await m.remove("character:1", "cash", 1000, "diner"), true);
    assert.equal(await m.transfer({ from: "character:1", fromAccount: "cash", to: "org:vinci", toAccount: "dirty", cents: 1500, reason: "tribute" }), true);
    assert.equal(await m.transfer({ from: "character:1", fromAccount: "cash", to: "org:vinci", toAccount: "dirty", cents: 999999, reason: "x" }), false);
    assert.deepEqual(await m.getAll("character:1"), { cash: 2500, bank: 0, dirty: 0 });
    assert.equal(await m.get("org:vinci", "dirty"), 1500);
    await assert.rejects(m.add("character:1", "cash", -5, "neg"));
    await assert.rejects(m.add("character:1", "cash", 1.5, "frac"));
    await assert.rejects(m.add("character:1", "gold", 5, "acct"));
    await assert.rejects(m.add("bad owner", "cash", 5, "owner"));
    await assert.rejects(m.add("character:1", "cash", 5, ""));
    const db = Exports.get("inv-data", "db");
    const ledger = await db.query("SELECT * FROM inv_ledger ORDER BY id");
    assert.equal(ledger.length, 3, "ledger has grant, removal, transfer only");

    out = await cmd(p1, "/ban Joe 2 griefing at the docks");
    assert.match(out[0], /banned until/);
    assert.match(p2.kicked, /Banned until/);
    const c2 = conn(B); await trigger("playerConnecting", c2)[0];
    assert.match(c2.rejected || "", /banned until/);
    out = await cmd(p1, "/unban " + B);
    const c3 = conn(B); await trigger("playerConnecting", c3)[0];
    assert.equal(c3.rejected, null, "unbanned can join");

    out = await cmd(p1, "/scout go maltese");
    assert.match(out[0], /MF_door_entrance00/);
    assert.deepEqual([p1.position.x, p1.position.y], [102, 200]);
    out = await cmd(p1, "/scout go maltese 1");
    assert.match(out[0], /MF_door_HALL/);
    out = await cmd(p1, "/scout doors 10");
    assert.equal(out.length, 2);
    out = await cmd(p1, "/scout door 0x2 lock");
    assert.ok(Door.getState("0x2").locked);
    out = await cmd(p1, "/scout go empirearms");
    assert.equal(p1.position.z, 82);
    out = await cmd(p1, "/scout go freddys");
    assert.match(out[0], /no known door names/);
    p1.position = new Vector3(5.5, 6.25, 7);
    out = await cmd(p1, "/scout here freddys back door on the alley");
    assert.match(out[0], /Saved freddys/);
    out = await cmd(p1, "/scout mark freddys loads yes interior streams fine");
    out = await cmd(p1, "/scout mark freddys walk no fell through near the stairs");
    out = await cmd(p1, "/scout mark freddys bogus yes");
    assert.match(out[0], /Usage/);
    p1.position = new Vector3(0, 0, 0);
    out = await cmd(p1, "/scout go freddys");
    assert.match(out[0], /saved spot/);
    assert.equal(p1.position.x, 5.5);
    out = await cmd(p1, "/scout report");
    assert.ok(out.some((l) => /^freddys: loads yes, doors \?, walk no, 5\.5, 6\.3, 7\.0/.test(l)), out.join("\n"));
    trigger("consoleCommand", "scout", ["export"]);
    await sleep(50);
    const md = fs.readFileSync(path.join(process.cwd(), "scout-results.md"), "utf8");
    assert.match(md, /\| Freddy's Bar \|  \| neutral \| yes \| \? \| no \| 5\.50, 6\.25, 7\.00 \| back door on the alley; loads: interior streams fine; walk: fell through near the stairs \|/);

    let fired = 0;
    core.scheduler.dailyAtGameTime("inv-test", "payday", 10, 0, () => fired++);
    await sleep(2200);
    time.hour = 10; time.minute = 1;
    await sleep(2200);
    assert.equal(fired, 1, "game-time task fired once crossing 10:00");
    time.hour = 23; time.minute = 59;
    await sleep(2200);
    time.hour = 0; time.minute = 2;
    await sleep(2200);
    assert.equal(fired, 1, "not fired again over midnight");

    trigger("resourceStop", "inv-scout");
    out = await cmd(p1, "/scout");
    assert.deepEqual(out, [], "scout command removed with its resource");

    trigger("playerDisconnect", p2);
    await sleep(20);
    assert.equal(core.getAccountId(p2), null);
    console.log("ALL PASS");
    console.log("audit webhook lines (none expected, no webhook set):", webhook.length);
    process.exit(0);
})().catch((err) => {
    console.error("FAIL", err);
    process.exit(1);
});
