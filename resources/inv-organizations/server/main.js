const RES = "inv-organizations";
const PERMISSION = "staff.rackets";
const ORG_PERMISSION = "staff.orgs";
const BOX_SIZE = { x: 3, y: 3, z: 3 };
const COLLECT_REACH_M = 3;
const NOTICE_EVERY_MS = 60000;
const DECAY_EVERY_MS = 60000;
const ID_PATTERN = /^[a-z0-9_-]{2,32}$/;

const fs = require("fs");
const path = require("path");

const db = Exports.get("inv-data", "db");
const core = Exports.get("inv-core", "core");

// --- Organizations ----------------------------------------------------------------------------------
// From data/organizations.json : the canon
// families (top ranks kept by NPCs), the police, and crews players found themselves. A member
// is a money owner (an account today, a character once inv-characters exists) with a rank. Each
// organization has a treasury: money owner org:<id>, in the account named by "treasury".

const orgs = new Map();
const members = new Map();
const teams = new Map();
const invites = new Map();
const INVITE_TTL_MS = 120000;
let config = { ladders: {}, permissions: {}, crews: { treasury: "dirty", friendlyFire: false, maxCrews: 20 } };

function dataFile(name) {
    const dirs = [];
    if (typeof __dirname === "string") dirs.push(path.join(__dirname, "..", "data"));
    dirs.push(path.join(process.cwd(), "resources", RES, "data"));
    const dir = dirs.find((d) => fs.existsSync(path.join(d, name)));
    if (!dir) throw new Error(`data/${name} not found`);
    return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
}

// Ranks with their permissions resolved: inline for law ranks, from the permissions table otherwise.
function buildRanks(def) {
    const ladder = def.ranks || config.ladders[def.type] || [];
    const npcOnly = new Set(def.npcOnly || []);
    return ladder.map((rank) => ({
        id: rank.id,
        label: rank.label,
        level: rank.level,
        max: rank.max || 0,
        npcOnly: npcOnly.has(rank.id) || !!rank.npcOnly,
        permissions: rank.permissions || Object.entries(config.permissions).filter(([, ranks]) => ranks.includes(rank.id)).map(([action]) => action),
    }));
}

function addOrg(id, def) {
    const ranks = buildRanks(def);
    if (!/^[a-z0-9_-]{2,24}$/.test(id) || !ranks.length) {
        core.log(RES, `organization '${id}' skipped: needs an id of a-z 0-9 _ - and ranks`, "warn");
        return;
    }
    orgs.set(id, { id, label: def.label || id, type: def.type || "civil", treasury: def.treasury || "bank", friendlyFire: def.friendlyFire !== false, ranks, npcLeaders: def.npcLeaders || {}, foundedBy: def.foundedBy || null });
}

async function loadOrganizations() {
    const data = dataFile("organizations.json");
    config = { ladders: data.ladders || {}, permissions: data.permissions || {}, crews: { ...config.crews, ...(data.crews || {}) } };
    orgs.clear();
    for (const [id, def] of Object.entries(data.organizations || {})) addOrg(id, def);
    for (const row of await db.query("SELECT id, label, founded_by FROM inv_org_crews")) {
        addOrg(row.id, { label: row.label, type: "crew", treasury: config.crews.treasury, friendlyFire: config.crews.friendlyFire, foundedBy: row.founded_by });
    }
}

function rankOf(org, rankId) {
    return org.ranks.find((r) => r.id === rankId) || null;
}

function grants(permissions, wanted) {
    return permissions.some((p) => p === wanted || p === "*" || (p.endsWith(".*") && wanted.startsWith(p.slice(0, -1))));
}

function membershipOfOwner(owner) {
    const m = owner && members.get(owner);
    if (!m) return null;
    const org = orgs.get(m.org);
    const rank = org && rankOf(org, m.rank);
    if (!org || !rank) return null;
    return { owner, org, rank };
}

function membershipOf(player) {
    return membershipOfOwner(core.ownerOf(player));
}

function can(player, action) {
    const m = membershipOf(player);
    return !!m && grants(m.rank.permissions, action);
}

function orgOwner(org) {
    return `org:${org.id}`;
}

function setupTeams() {
    if (typeof Team === "undefined") return;
    for (const org of orgs.values()) {
        if (org.friendlyFire || teams.has(org.id)) continue;
        try {
            const id = Team.getByName(org.label) || Team.create(org.label);
            if (!id) {
                core.log(RES, `no game team left for ${org.label} (31 at most)`, "warn");
                continue;
            }
            Team.setFriendlyFire(id, false);
            teams.set(org.id, id);
        } catch (err) {
            core.log(RES, `team for ${org.label} failed: ${err.message}`, "warn");
        }
    }
}

function applyTeam(player) {
    try {
        const m = membershipOf(player);
        player.setTeam(m && teams.has(m.org.id) ? teams.get(m.org.id) : 0);
    } catch (err) {
        // builds without teams
    }
}

function refreshOwner(owner) {
    for (const player of onlinePlayers()) if (core.ownerOf(player) === owner) applyTeam(player);
}

async function loadMembers() {
    members.clear();
    for (const row of await db.query("SELECT owner, org, rank_id FROM inv_org_members")) members.set(row.owner, { org: row.org, rank: row.rank_id });
}

function holders(orgId, rankId) {
    return [...members.values()].filter((m) => m.org === orgId && m.rank === rankId).length;
}

// Puts an owner in an organization at a rank. Checks the rank exists, isn't NPC-only and has room.
async function setMember(owner, orgId, rankId, actor) {
    const org = orgs.get(orgId);
    if (!org) throw new Error(`no organization '${orgId}'`);
    const rank = rankOf(org, rankId);
    if (!rank) throw new Error(`the ${org.label} has no rank '${rankId}' (${org.ranks.map((r) => r.id).join(", ")})`);
    if (rank.npcOnly) throw new Error(`${rank.label} of the ${org.label} is held by an NPC`);
    const current = members.get(owner);
    if (rank.max && !(current && current.org === orgId && current.rank === rankId) && holders(orgId, rankId) >= rank.max) {
        throw new Error(`the ${org.label} already has ${rank.max} ${rank.label}${rank.max > 1 ? "s" : ""}`);
    }
    await db.execute(
        "INSERT INTO inv_org_members (owner, org, rank_id, set_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE org = VALUES(org), rank_id = VALUES(rank_id), set_by = VALUES(set_by)",
        [owner, orgId, rankId, String(actor).slice(0, 64)]
    );
    members.set(owner, { org: orgId, rank: rankId });
    core.log(RES, `${owner} is now ${rank.label} of the ${org.label} (${actor})`, "audit");
    refreshOwner(owner);
}

async function removeMember(owner, actor) {
    await db.execute("DELETE FROM inv_org_members WHERE owner = ?", [owner]);
    members.delete(owner);
    core.log(RES, `${owner} left their organization (${actor})`, "audit");
    refreshOwner(owner);
}

// Who may move whom (Boss anyone, Underboss below him, Capo his associates).
function canShelve(actor, target) {
    if (!actor || !target || actor.org.id !== target.org.id || actor.owner === target.owner) return false;
    if (grants(actor.rank.permissions, "promote")) return target.rank.level < actor.rank.level;
    if (actor.rank.id === "capo") return target.rank.id === "associate";
    return false;
}

function assignableRanks(actor, target) {
    if (!canShelve(actor, target) || !grants(actor.rank.permissions, "promote")) return [];
    return actor.org.ranks.filter((r) => r.level < actor.rank.level && !r.npcOnly && r.id !== target.rank.id);
}

async function foundCrew(player, name) {
    const owner = core.ownerOf(player);
    if (!owner) throw new Error("You have no papers yet.");
    if (membershipOf(player)) throw new Error("Leave your organization first.");
    const label = String(name || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 40);
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
    if (label.length < 3 || id.length < 2) throw new Error("Give the crew a name of at least 3 letters.");
    if (orgs.has(id)) throw new Error("That name is taken.");
    if ([...orgs.values()].filter((o) => o.type === "crew").length >= config.crews.maxCrews) throw new Error("There are enough crews in Empire Bay already.");
    await db.execute("INSERT INTO inv_org_crews (id, label, founded_by) VALUES (?, ?, ?)", [id, label, owner]);
    addOrg(id, { label, type: "crew", treasury: config.crews.treasury, friendlyFire: config.crews.friendlyFire, foundedBy: owner });
    setupTeams();
    await setMember(owner, id, "capo", `founded by ${player.nickname}`);
    return orgs.get(id);
}

async function namesOf(owners) {
    const names = new Map();
    const accounts = owners.filter((o) => o.startsWith("account:")).map((o) => o.slice(8));
    if (accounts.length) {
        const rows = await db.query(`SELECT account_id, last_name FROM inv_accounts WHERE account_id IN (${accounts.map(() => "?").join(", ")})`, accounts);
        for (const row of rows) names.set(`account:${row.account_id}`, row.last_name || row.account_id.slice(0, 8));
    }
    for (const player of onlinePlayers()) {
        const owner = core.ownerOf(player);
        if (owner) names.set(owner, player.nickname);
    }
    return names;
}

// Protection money. A business has a hidden box inside. Shooting it or throwing a Molotov at it frightens
// the owner (pressure). Once one crew's pressure reaches the business's resistance, the owner pays that
// crew: an envelope every period, collected in person at the counter (third eye), paid in dirty money.
// Another family can lean on a protected business the same way and take it over. Only members with
// rackets.lean frighten anyone; rackets.collect picks up the envelope; the money goes to the treasury.

const MIGRATIONS = [
    {
        id: "001_rackets",
        up: `CREATE TABLE IF NOT EXISTS inv_rackets (
            id VARCHAR(32) NOT NULL PRIMARY KEY,
            label VARCHAR(64) NOT NULL,
            x DOUBLE NOT NULL, y DOUBLE NOT NULL, z DOUBLE NOT NULL,
            sx DOUBLE NOT NULL DEFAULT 3, sy DOUBLE NOT NULL DEFAULT 3, sz DOUBLE NOT NULL DEFAULT 3,
            heading DOUBLE NOT NULL DEFAULT 0,
            pay_cents INT NOT NULL,
            resistance INT NOT NULL DEFAULT 400,
            protected_by VARCHAR(64) NULL,
            protector_label VARCHAR(64) NULL,
            protected_since DATETIME NULL,
            last_collected DATETIME NULL,
            created_by VARCHAR(64) NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
    {
        id: "002_members",
        up: `CREATE TABLE IF NOT EXISTS inv_org_members (
            owner VARCHAR(64) NOT NULL PRIMARY KEY,
            org VARCHAR(24) NOT NULL,
            rank_id VARCHAR(24) NOT NULL,
            set_by VARCHAR(64) NULL,
            since DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
    {
        id: "003_crews",
        up: `CREATE TABLE IF NOT EXISTS inv_org_crews (
            id VARCHAR(24) NOT NULL PRIMARY KEY,
            label VARCHAR(40) NOT NULL,
            founded_by VARCHAR(64) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
];

// inv.config.json "rackets": hours between envelopes, how many uncollected envelopes pile up, how fast
// fear fades.
const DEFAULTS = { periodHours: 24, maxEnvelopes: 2, pressureFadePerHour: 25, defaultResistance: 400 };

function settings() {
    const custom = core.getSetting("rackets") || {};
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) if (Number.isFinite(custom[key]) && custom[key] >= 0) out[key] = custom[key];
    return out;
}

const businesses = new Map();
const pressure = new Map();
const lastNotice = new Map();
let decayTimer = null;

// Who a player leans on behalf of, and whether he may collect: his organization, if it runs rackets.
function crewOf(player, permission = "rackets.lean") {
    const m = membershipOf(player);
    if (!m || !grants(m.rank.permissions, permission)) return null;
    return { owner: orgOwner(m.org), label: m.org.label, account: m.org.treasury };
}

function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function notifyOwner(owner, text, options = {}) {
    for (const player of onlinePlayers()) {
        const m = membershipOf(player);
        if (m && orgOwner(m.org) === owner) core.notify(player, text, 6, options);
    }
}

function toDate(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(String(value).replace(" ", "T") + (String(value).endsWith("Z") ? "" : "Z"));
    return Number.isNaN(date.getTime()) ? null : date;
}

function rowToBusiness(row) {
    return {
        id: row.id,
        label: row.label,
        position: { x: Number(row.x), y: Number(row.y), z: Number(row.z) },
        size: { x: Number(row.sx), y: Number(row.sy), z: Number(row.sz) },
        heading: Number(row.heading),
        payCents: Number(row.pay_cents),
        resistance: Number(row.resistance),
        protectedBy: row.protected_by || null,
        protectorLabel: row.protector_label || null,
        lastCollected: toDate(row.last_collected),
    };
}

async function save(business) {
    await db.execute(
        `UPDATE inv_rackets SET label = ?, x = ?, y = ?, z = ?, sx = ?, sy = ?, sz = ?, heading = ?, pay_cents = ?, resistance = ?,
         protected_by = ?, protector_label = ?, last_collected = ? WHERE id = ?`,
        [business.label, business.position.x, business.position.y, business.position.z, business.size.x, business.size.y, business.size.z,
            business.heading, business.payCents, business.resistance, business.protectedBy, business.protectorLabel,
            business.lastCollected ? business.lastCollected.toISOString().slice(0, 19).replace("T", " ") : null, business.id]
    );
}

// --- Leaning on a business ---------------------------------------------------------------------------

function pressureOf(id) {
    if (!pressure.has(id)) pressure.set(id, new Map());
    return pressure.get(id);
}

function throttledNotice(key, fn) {
    const now = Date.now();
    if (now - (lastNotice.get(key) || 0) < NOTICE_EVERY_MS) return;
    lastNotice.set(key, now);
    fn();
}

async function onHit(business, player, info) {
    const crew = crewOf(player);
    if (!crew) {
        throttledNotice(`alone:${business.id}:${player.id}`, () => core.notify(player, "Nobody pays a man with no family behind him."));
        return;
    }
    if (crew.owner === business.protectedBy) {
        throttledNotice(`own:${business.id}:${player.id}`, () => core.notify(player, `${business.label} pays you. You're scaring your own money.`));
        return;
    }
    const scale = info.kind === "throw" ? 1 : 0.5;
    const added = Math.max(1, Math.round(info.damage * scale));
    const byCrew = pressureOf(business.id);
    const total = (byCrew.get(crew.owner) || 0) + added;
    byCrew.set(crew.owner, total);
    if (business.protectedBy) {
        throttledNotice(`attack:${business.id}`, () => notifyOwner(business.protectedBy, `Somebody is leaning on ${business.label}.`, { type: "warning", title: "Word on the street" }));
    }
    if (total < business.resistance) {
        const share = total / business.resistance;
        const step = share >= 0.75 ? 3 : share >= 0.5 ? 2 : share >= 0.25 ? 1 : 0;
        const key = `step:${business.id}:${crew.owner}`;
        if (step > (lastNotice.get(key) || 0)) {
            lastNotice.set(key, step);
            core.notify(player, ["", "The owner of " + business.label + " is watching from behind the counter.", "The owner of " + business.label + " is on the phone, sweating.", "The owner of " + business.label + " won't take much more of this."][step]);
        }
        return;
    }
    const previous = business.protectedBy;
    business.protectedBy = crew.owner;
    business.protectorLabel = crew.label;
    business.lastCollected = new Date();
    pressure.delete(business.id);
    for (const key of [...lastNotice.keys()]) if (key.startsWith(`step:${business.id}:`)) lastNotice.delete(key);
    await save(business);
    core.log(RES, `${business.label} (${business.id}) now pays ${crew.label} (${crew.owner})${previous ? `, taken from ${previous}` : ""}`, "audit");
    core.notify(player, `${business.label} gets the message. The ${crew.label} gets an envelope at the counter every ${settings().periodHours} hours: ${core.money.format(business.payCents)}.`, 8);
    if (previous) notifyOwner(previous, `${business.label} has found new friends. It doesn't pay you any more.`);
}

function fadePressure() {
    const fade = (settings().pressureFadePerHour * DECAY_EVERY_MS) / 3600000;
    for (const [id, byCrew] of pressure) {
        for (const [owner, value] of byCrew) {
            const next = value - fade;
            if (next <= 0) byCrew.delete(owner);
            else byCrew.set(owner, next);
        }
        if (!byCrew.size) pressure.delete(id);
    }
}

// --- Collecting --------------------------------------------------------------------------------------

function envelopesDue(business, now = Date.now()) {
    if (!business.protectedBy || !business.lastCollected) return 0;
    const s = settings();
    const periods = Math.floor((now - business.lastCollected.getTime()) / (s.periodHours * 3600000));
    return Math.min(s.maxEnvelopes, Math.max(0, periods));
}

async function collect(player, business) {
    const crew = crewOf(player, "rackets.collect");
    if (!crew || crew.owner !== business.protectedBy) return core.notify(player, "The owner pretends not to know you.");
    const due = envelopesDue(business);
    if (!due) return core.notify(player, "Nothing yet. Come back later.");
    const cents = due * business.payCents;
    business.lastCollected = new Date();
    await save(business);
    await core.money.add(crew.owner, crew.account, cents, `protection from ${business.label}`, `account:${core.getAccountId(player)}`);
    core.log(RES, `${player.nickname} collected ${core.money.format(cents)} from ${business.label} for ${crew.label}`, "audit");
    core.notify(player, `The owner slides an envelope across the counter: ${core.money.format(cents)}.`, 5, { type: "money", title: business.label });
}

// --- Registering ------------------------------------------------------------------------------------

function register(business) {
    businesses.set(business.id, business);
    core.hitbox.add(RES, {
        name: `${RES}:${business.id}`,
        label: business.label,
        position: business.position,
        size: business.size,
        heading: business.heading,
        onHit: (player, info) => onHit(business, player, info),
    });
    core.target.addPoint(RES, {
        name: `${RES}:counter-${business.id}`,
        position: business.position,
        radius: Math.max(business.size.x, business.size.y) / 2 + 0.5,
        label: business.label,
        options: [{
            name: `${RES}:collect`,
            label: "Collect the envelope",
            distance: COLLECT_REACH_M + Math.max(business.size.x, business.size.y) / 2,
            canInteract: (player) => {
                const crew = crewOf(player, "rackets.collect");
                return !!crew && crew.owner === business.protectedBy;
            },
            onSelect: (player) => collect(player, business),
        }],
    });
}

function unregisterBox(id) {
    core.hitbox.remove(RES, `${RES}:${id}`);
    core.target.removePoint(RES, `${RES}:counter-${id}`);
}

function unregister(id) {
    businesses.delete(id);
    pressure.delete(id);
    core.hitbox.remove(RES, `${RES}:${id}`);
    core.target.removePoint(RES, `${RES}:counter-${id}`);
}

async function loadAll() {
    for (const id of [...businesses.keys()]) unregister(id);
    for (const row of await db.query("SELECT * FROM inv_rackets")) register(rowToBusiness(row));
}

function headingOf(player) {
    const q = player.rotation;
    if (!q) return 0;
    return (Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z)) * 180) / Math.PI;
}

function describe(business) {
    const due = envelopesDue(business);
    const leaning = [...(pressure.get(business.id) || new Map())].map(([owner, value]) => `${owner} ${Math.round((value / business.resistance) * 100)}%`).join(", ");
    return `${business.id} "${business.label}": ${core.money.format(business.payCents)} a period, resistance ${business.resistance}, ` +
        `${business.protectedBy ? `pays ${business.protectorLabel} (${business.protectedBy}), ${due} envelope(s) due` : "pays nobody"}${leaning ? `; leaned on by ${leaning}` : ""}`;
}

// --- Menu: M -> Organization (and /org) --------------------------------------------------------------

const INVITE_REACH_M = 5;

function menu() {
    return Exports.get("inv-menu", "menu");
}

function open(player, name, data, handlers) {
    return menu().open(RES, player, RES, name, { align: "top-left", ...data }, handlers);
}

function esc(text) {
    return menu().escape(String(text));
}

function pendingInvite(player) {
    const owner = core.ownerOf(player);
    const invite = owner && invites.get(owner);
    if (!invite) return null;
    if (invite.expires < Date.now() || !orgs.has(invite.org)) {
        invites.delete(owner);
        return null;
    }
    return invite;
}

async function openOrgMenu(player) {
    const m = membershipOf(player);
    if (!m) return openOutsider(player);
    const canRecruit = grants(m.rank.permissions, "recruit");
    const seeMoney = grants(m.rank.permissions, "see_treasury");
    const treasury = seeMoney ? await core.money.get(orgOwner(m.org), m.org.treasury) : null;
    const rackets = [...businesses.values()].filter((b) => b.protectedBy === orgOwner(m.org));
    open(player, "org", {
        title: esc(m.org.label),
        subtitle: esc(m.rank.label),
        elements: [
            { label: "Members", value: "members", submenu: true },
            ...(canRecruit ? [{ label: "Invite someone nearby", value: "invite", submenu: true, description: `Within ${INVITE_REACH_M} m, belonging to nobody. They join as ${esc(m.org.ranks[0].label)}.` }] : []),
            ...(m.org.type !== "law" ? [{ label: "Rackets", rightLabel: String(rackets.length), value: "rackets", submenu: true, description: "Businesses paying protection." }] : []),
            ...(seeMoney ? [{ label: "Treasury", rightLabel: core.money.format(treasury), unselectable: true, description: `The ${esc(m.org.treasury)} money of the organization.` }] : []),
            { label: "What you may do", value: "perms", submenu: true },
            { label: "", type: "separator" },
            { label: m.org.type === "crew" && m.rank.id === "capo" ? "Disband or leave the crew" : "Leave the organization", value: "leave", submenu: true },
        ],
    }, {
        onSubmit(p, element) {
            if (element.value === "members") return openMembers(p);
            if (element.value === "invite") return openInvite(p);
            if (element.value === "rackets") return openRackets(p);
            if (element.value === "perms") return openPermissions(p);
            if (element.value === "leave") return openLeave(p);
        },
    });
}

function openOutsider(player) {
    const invite = pendingInvite(player);
    const org = invite && orgs.get(invite.org);
    open(player, "org", {
        title: "Organization",
        subtitle: "Hang-around",
        description: "You run errands for anyone. An organization can invite you, or you can start a crew of your own.",
        elements: [
            ...(org ? [
                { label: `Join the ${esc(org.label)}`, rightLabel: esc(`from ${invite.byName}`), value: "accept" },
                { label: "Turn it down", value: "decline" },
                { label: "", type: "separator" },
            ] : []),
            { label: "Start a crew", value: "found", description: "Type /org found <name>. You become its Crew boss." },
        ],
    }, {
        async onSubmit(p, element, handle) {
            if (element.value === "found") return core.reply(p, "Type /org found <name>, e.g. /org found The Southport Boys");
            const current = pendingInvite(p);
            invites.delete(core.ownerOf(p));
            if (element.value === "decline") {
                handle.close();
                if (current) notifyByOwner(current.by, `${p.nickname} turned down your invitation.`);
                return;
            }
            if (element.value === "accept" && current) {
                const target = orgs.get(current.org);
                try {
                    await setMember(core.ownerOf(p), target.id, target.ranks[0].id, `invited by ${current.byName}`);
                } catch (err) {
                    return core.notify(p, err.message);
                }
                notifyByOwner(current.by, `${p.nickname} joined the ${target.label}.`);
                handle.close();
                return openOrgMenu(p);
            }
        },
    });
}

function notifyByOwner(owner, text) {
    for (const player of onlinePlayers()) if (core.ownerOf(player) === owner) core.notify(player, text);
}

async function openMembers(player) {
    const m = membershipOf(player);
    if (!m) return;
    const list = [...members].filter(([, x]) => x.org === m.org.id).map(([owner, x]) => ({ owner, rank: rankOf(m.org, x.rank) })).filter((x) => x.rank);
    list.sort((a, b) => b.rank.level - a.rank.level);
    const names = await namesOf(list.map((x) => x.owner));
    const online = new Set(onlinePlayers().map((p) => core.ownerOf(p)));
    const npcs = Object.entries(m.org.npcLeaders || {}).map(([rankId, name]) => ({ name, rank: rankOf(m.org, rankId) })).filter((x) => x.rank);
    open(player, "members", {
        title: esc(m.org.label),
        subtitle: `${list.length} member${list.length === 1 ? "" : "s"}`,
        elements: [
            ...npcs.map((x) => ({ label: esc(x.name), rightLabel: esc(x.rank.label), unselectable: true })),
            ...list.map((x) => ({
                label: `${esc(names.get(x.owner) || x.owner)}${online.has(x.owner) ? "" : " (away)"}`,
                rightLabel: esc(x.rank.label),
                value: x.owner,
                submenu: canShelve(m, membershipOfOwner(x.owner)),
                unselectable: !canShelve(m, membershipOfOwner(x.owner)),
            })),
        ],
    }, {
        onSubmit(p, element) {
            if (typeof element.value === "string") openMember(p, element.value, names.get(element.value) || element.value);
        },
    });
}

function openMember(player, owner, name) {
    const actor = membershipOf(player);
    const target = membershipOfOwner(owner);
    if (!canShelve(actor, target)) return core.notify(player, "That's not your call.");
    open(player, "member", {
        title: esc(name),
        subtitle: esc(target.rank.label),
        elements: [
            ...assignableRanks(actor, target).map((rank) => ({ label: `Make ${esc(rank.label)}`, value: { rank: rank.id } })),
            { label: `Drop from the ${esc(actor.org.label)}`, value: { drop: true } },
        ],
    }, {
        async onSubmit(p, element, handle) {
            const a = membershipOf(p);
            const t = membershipOfOwner(owner);
            if (!canShelve(a, t)) return core.notify(p, "That's not your call any more.");
            const value = element.value || {};
            try {
                if (value.rank) {
                    if (!assignableRanks(a, t).some((r) => r.id === value.rank)) return core.notify(p, "You can't give that rank.");
                    await setMember(owner, a.org.id, value.rank, `${p.nickname}`);
                    notifyByOwner(owner, `You are now ${rankOf(a.org, value.rank).label} of the ${a.org.label}.`);
                } else if (value.drop) {
                    await removeMember(owner, `dropped by ${p.nickname}`);
                    notifyByOwner(owner, `You're out of the ${a.org.label}.`);
                }
            } catch (err) {
                return core.notify(p, err.message);
            }
            handle.close();
            menu().close(p, RES, "members");
            openMembers(p);
        },
    });
}

function openInvite(player) {
    const m = membershipOf(player);
    if (!m || !grants(m.rank.permissions, "recruit")) return;
    const here = player.position;
    const nearby = onlinePlayers().filter((p) => p !== player && core.ownerOf(p) && !membershipOf(p) && Math.hypot(p.position.x - here.x, p.position.y - here.y, p.position.z - here.z) <= INVITE_REACH_M);
    open(player, "invite", {
        title: "Invite",
        subtitle: esc(m.org.label),
        elements: nearby.length ? nearby.map((p) => ({ label: esc(p.nickname), value: p.id })) : [{ label: "Nobody free close by", unselectable: true }],
    }, {
        onSubmit(p, element, handle) {
            const target = onlinePlayers().find((x) => x.id === element.value);
            const a = membershipOf(p);
            if (!target || !a || membershipOf(target)) return;
            invites.set(core.ownerOf(target), { org: a.org.id, by: core.ownerOf(p), byName: p.nickname, expires: Date.now() + INVITE_TTL_MS });
            core.notify(target, `${p.nickname} invites you into the ${a.org.label}. M, then Organization, to answer.`, 8);
            core.notify(p, `You asked ${target.nickname}.`);
            handle.close();
        },
    });
}

function openRackets(player) {
    const m = membershipOf(player);
    if (!m) return;
    const list = [...businesses.values()].filter((b) => b.protectedBy === orgOwner(m.org));
    open(player, "rackets", {
        title: "Rackets",
        subtitle: esc(m.org.label),
        description: grants(m.rank.permissions, "rackets.collect") ? "Collect at the counter: hold Left Alt and look at it." : "Soldiers and up collect the envelopes.",
        elements: list.length
            ? list.map((b) => ({ label: esc(b.label), rightLabel: `${envelopesDue(b)} x ${core.money.format(b.payCents)}`, unselectable: true }))
            : [{ label: "Nobody pays you yet", unselectable: true }],
    }, {});
}

const PERMISSION_LABELS = {
    small_job: "Small jobs", join_medium: "Join medium jobs", lead_medium: "Lead medium jobs", carry_envelope: "Carry the police envelope",
    recruit: "Recruit", start_racket: "Start a racket", buy_business: "Buy businesses", set_pad_tier: "Set the police pad",
    approve_big: "Approve big jobs", promote: "Promote and demote", declare_war: "Declare war", commission_vote: "Vote at the Commission",
    see_treasury: "See the treasury", "rackets.lean": "Lean on businesses", "rackets.collect": "Collect protection",
};

function openPermissions(player) {
    const m = membershipOf(player);
    if (!m) return;
    open(player, "perms", {
        title: esc(m.rank.label),
        subtitle: esc(m.org.label),
        elements: m.rank.permissions.map((perm) => ({ label: esc(PERMISSION_LABELS[perm] || perm), unselectable: true })),
    }, {});
}

function openLeave(player) {
    const m = membershipOf(player);
    if (!m) return;
    const others = [...members.values()].filter((x) => x.org === m.org.id).length - 1;
    const disband = m.org.type === "crew" && m.rank.id === "capo";
    open(player, "leave", {
        title: disband ? (others ? "Hand it over first" : "Disband the crew?") : "Leave?",
        subtitle: esc(m.org.label),
        elements: disband && others
            ? [{ label: "Make someone else Crew boss before you go", unselectable: true }]
            : [{ label: "No", value: "no" }, { label: disband ? "Yes, disband it" : "Yes, I'm out", value: "yes" }],
    }, {
        async onSubmit(p, element, handle) {
            handle.close();
            if (element.value !== "yes") return;
            const now = membershipOf(p);
            if (!now) return;
            await removeMember(now.owner, `${p.nickname} left`);
            if (now.org.type === "crew" && ![...members.values()].some((x) => x.org === now.org.id)) {
                await db.execute("DELETE FROM inv_org_crews WHERE id = ?", [now.org.id]);
                orgs.delete(now.org.id);
                core.log(RES, `crew '${now.org.label}' disbanded by ${p.nickname}`, "audit");
                core.notify(p, `The ${now.org.label} is no more.`);
            } else {
                core.notify(p, `You're out of the ${now.org.label}.`);
            }
            menu().closeAll(p);
        },
    });
}

function registerOrgCommands() {
    core.registerCommand(RES, "org", {
        help: "Your organization menu. /org found <name> starts a crew. Staff: /org set <player> <org> <rank> | remove <player> | list [org] | money <org>",
        args: [
            { name: "action", type: "string", optional: true, choices: ["found", "set", "remove", "list", "money"] },
            { name: "rest", type: "rest", optional: true },
        ],
        async handler(player, { action, rest }) {
            const words = (rest || "").split(/\s+/).filter(Boolean);
            if (!action) return openOrgMenu(player);
            if (action === "found") {
                try {
                    const org = await foundCrew(player, rest);
                    core.reply(player, `The ${org.label} is yours. You're its Crew boss.`);
                    return openOrgMenu(player);
                } catch (err) {
                    return core.reply(player, err.message);
                }
            }
            if (!core.hasPermission(player, ORG_PERMISSION)) return core.reply(player, "You can't do that.");
            const findPlayer = (text) => onlinePlayers().find((p) => String(p.id) === text || String(p.nickname).toLowerCase() === String(text || "").toLowerCase());
            if (action === "set") {
                const target = findPlayer(words[0]);
                const owner = target && core.ownerOf(target);
                if (!owner) return core.reply(player, "Usage: /org set <player> <org> <rank>");
                try {
                    await setMember(owner, String(words[1] || "").toLowerCase(), String(words[2] || "").toLowerCase(), core.getSession(player).name);
                } catch (err) {
                    return core.reply(player, err.message);
                }
                const m = membershipOf(target);
                core.notify(target, `You are now ${m.rank.label} of the ${m.org.label}.`);
                return core.reply(player, `${target.nickname}: ${m.rank.label}, ${m.org.label}.`);
            }
            if (action === "remove") {
                const target = findPlayer(words[0]);
                const owner = target && core.ownerOf(target);
                if (!owner) return core.reply(player, "Usage: /org remove <player>");
                await removeMember(owner, core.getSession(player).name);
                return core.reply(player, `${target.nickname} belongs to nobody now.`);
            }
            if (action === "list") {
                const wanted = (words[0] || "").toLowerCase();
                for (const org of orgs.values()) {
                    if (wanted && org.id !== wanted) continue;
                    const list = [...members].filter(([, m]) => m.org === org.id).map(([owner, m]) => `${owner} (${(rankOf(org, m.rank) || {}).label || m.rank})`);
                    core.reply(player, `${org.id} "${org.label}" [${org.type}]: ${list.length ? list.join(", ") : "no players"}`);
                }
                return;
            }
            if (action === "money") {
                const org = orgs.get((words[0] || "").toLowerCase());
                if (!org) return core.reply(player, `Usage: /org money <${[...orgs.keys()].join("|")}>`);
                const balances = await core.money.getAll(orgOwner(org));
                return core.reply(player, `${org.label}: ${Object.entries(balances).map(([a, c]) => `${a} ${core.money.format(c)}`).join(", ") || "nothing"}`);
            }
        },
    });
    try {
        Exports.get("inv-player", "player").addMenuEntry(RES, { id: "organization", label: "Organization", description: "Your family, crew or outfit", onSelect: (player) => openOrgMenu(player) });
    } catch (err) {
        core.log(RES, "inv-player not running: no Organization entry in the M menu (/org still works)", "warn");
    }
}

// --- Racket editor (staff): /racket opens it --------------------------------------------------------
// Lists the businesses, nearest first; the last line adds one where you stand (name, then price, in text
// boxes). The editor moves, turns and sizes the box with sliders while /boxes draws it.

// Suggested protection by kind of place ($25-100 a business).
const PRICE_HINTS = [
    [/hotel/i, 100], [/night|club|casino/i, 75], [/garage|gas|station|motor|truck/i, 50],
    [/bar|pub|tavern|saloon|lounge|inn/i, 40], [/laundr|barber|tailor|cloth/i, 30], [/diner|cafe|café|bakery|deli|grill|food|lunch|pizz/i, 25],
];
const saveTimers = new Map();

function proposedDollars(name) {
    const hit = PRICE_HINTS.find(([rx]) => rx.test(name));
    return hit ? hit[1] : 25;
}

function freeId(name) {
    const base = String(name).toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "business";
    if (!businesses.has(base)) return base;
    for (let i = 2; i < 100; i++) if (!businesses.has(`${base}-${i}`)) return `${base}-${i}`;
    return null;
}

function saveSoon(business) {
    clearTimeout(saveTimers.get(business.id));
    saveTimers.set(business.id, setTimeout(() => {
        saveTimers.delete(business.id);
        save(business).catch((err) => core.log(RES, `saving ${business.id} failed: ${err.message}`, "error"));
    }, 500));
}

function refreshBox(business) {
    unregisterBox(business.id);
    register(business);
}

function distanceTo(player, business) {
    const p = player.position;
    return Math.hypot(p.x - business.position.x, p.y - business.position.y, p.z - business.position.z);
}

function openRacketMenu(player) {
    const list = [...businesses.values()].sort((a, b) => distanceTo(player, a) - distanceTo(player, b));
    open(player, "rackets-admin", {
        title: "Rackets",
        subtitle: `${list.length} business${list.length === 1 ? "" : "es"}`,
        elements: [
            ...list.map((b) => ({ label: esc(b.label), rightLabel: `${Math.round(distanceTo(player, b))} m${b.protectedBy ? " · paid" : ""}`, value: b.id, submenu: true, description: esc(`${b.id}: ${core.money.format(b.payCents)} a period, ${b.protectedBy ? `pays ${b.protectorLabel}` : "pays nobody"}`) })),
            ...(list.length ? [{ label: "", type: "separator" }] : []),
            { label: "Add a new business here", value: "__add", description: "A box around where you stand. You'll name it and set the price next." },
        ],
    }, {
        onSubmit(p, element) {
            if (element.value === "__add") return askName(p);
            if (businesses.has(element.value)) openRacketEditor(p, element.value);
        },
    });
}

function askName(player) {
    menu().dialog(RES, player, RES, "racket-name", {
        title: "New business",
        label: "What do people call the place?",
        placeholder: "Freddy's Bar",
        maxLength: 48,
    }, {
        onSubmit(p, name, handle) {
            const label = name.replace(/[<>]/g, "").slice(0, 48);
            const id = freeId(label);
            if (label.length < 3 || !id) return handle.error("Give it a name of at least 3 letters.");
            askPrice(p, label, id);
        },
    });
}

function askPrice(player, label, id) {
    menu().dialog(RES, player, RES, "racket-price", {
        title: label,
        label: `Protection per period, in dollars. It will be saved as '${id}'.`,
        value: String(proposedDollars(label)),
        numeric: true,
        maxLength: 7,
    }, {
        async onSubmit(p, value, handle) {
            const cents = Math.round(Number(value) * 100);
            if (!(cents >= 100 && cents <= 100000)) return handle.error("Between $1 and $1,000.");
            if (businesses.has(id)) return handle.error(`'${id}' was just taken. Go back and pick another name.`);
            const pos = p.position;
            const business = { id, label, position: { x: pos.x, y: pos.y, z: pos.z + 0.5 }, size: { ...BOX_SIZE }, heading: headingOf(p), payCents: cents, resistance: settings().defaultResistance, protectedBy: null, protectorLabel: null, lastCollected: null };
            await db.execute("INSERT INTO inv_rackets (id, label, x, y, z, sx, sy, sz, heading, pay_cents, resistance, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [id, label, business.position.x, business.position.y, business.position.z, BOX_SIZE.x, BOX_SIZE.y, BOX_SIZE.z, business.heading, cents, business.resistance, core.getSession(p).name]);
            register(business);
            core.log(RES, `${p.nickname} added racket business '${id}' (${label})`, "audit");
            menu().close(p, RES, "racket-price");
            menu().close(p, RES, "racket-name");
            menu().close(p, RES, "rackets-admin");
            openRacketEditor(p, id);
        },
    });
}

function openRacketEditor(player, id) {
    const business = businesses.get(id);
    if (!business) return core.reply(player, `No business '${id}'.`);
    core.hitbox.show(player, true);
    let anchor = { ...business.position };
    const offset = () => ({ x: business.position.x - anchor.x, y: business.position.y - anchor.y, z: business.position.z - anchor.z });
    const turn = () => ((Math.round(business.heading / 5) * 5) % 360 + 360) % 360;
    const data = () => {
        const o = offset();
        return {
            title: esc(business.label),
            subtitle: esc(business.id),
            description: "Red box on screen: what bullets and Molotovs hit.",
            elements: [
                { label: "Name", rightLabel: esc(business.label), value: "name" },
                { label: "Protection money", rightLabel: core.money.format(business.payCents), value: "price" },
                { label: "Resistance", type: "slider", min: 50, max: 2000, step: 50, value: Math.min(2000, Math.max(50, Math.round(business.resistance / 50) * 50)), field: "resistance", description: "How much fear before he pays. Pistol shot ~25-50, Molotov ~150." },
                { label: "Box", type: "separator" },
                { label: "Width", type: "slider", min: 0.5, max: 30, step: 0.5, value: Math.round(business.size.x * 2) / 2, format: "%s m", field: "sx" },
                { label: "Depth", type: "slider", min: 0.5, max: 30, step: 0.5, value: Math.round(business.size.y * 2) / 2, format: "%s m", field: "sy" },
                { label: "Height", type: "slider", min: 0.5, max: 15, step: 0.5, value: Math.round(business.size.z * 2) / 2, format: "%s m", field: "sz" },
                { label: "Turn", type: "slider", min: 0, max: 355, step: 5, value: turn(), format: "%s°", field: "heading" },
                { label: "Move east / west", type: "slider", min: -15, max: 15, step: 0.25, value: Math.round(o.x * 4) / 4, format: "%s m", field: "ox" },
                { label: "Move north / south", type: "slider", min: -15, max: 15, step: 0.25, value: Math.round(o.y * 4) / 4, format: "%s m", field: "oy" },
                { label: "Move up / down", type: "slider", min: -5, max: 5, step: 0.25, value: Math.round(o.z * 4) / 4, format: "%s m", field: "oz" },
                { label: "Centre it on me", value: "centre" },
                { label: "Take me there", value: "goto" },
                { label: "Who pays", type: "separator" },
                { label: "Pays", rightLabel: esc(business.protectorLabel || "nobody"), value: "owner", submenu: true },
                { label: "", type: "separator" },
                { label: "Delete this business", value: "delete", submenu: true },
            ],
        };
    };
    const handle = open(player, "racket-edit", data(), {
        onChange(p, element) {
            if (!element.field) return;
            const v = element.value;
            if (element.field === "resistance") business.resistance = v;
            else if (element.field === "sx") business.size = { ...business.size, x: v };
            else if (element.field === "sy") business.size = { ...business.size, y: v };
            else if (element.field === "sz") business.size = { ...business.size, z: v };
            else if (element.field === "heading") business.heading = v;
            else if (element.field === "ox") business.position = { ...business.position, x: anchor.x + v };
            else if (element.field === "oy") business.position = { ...business.position, y: anchor.y + v };
            else if (element.field === "oz") business.position = { ...business.position, z: anchor.z + v };
            refreshBox(business);
            saveSoon(business);
        },
        onSubmit(p, element, h) {
            if (element.value === "name") {
                return menu().dialog(RES, p, RES, "racket-rename", { title: "Rename", label: "What do people call the place?", value: business.label, maxLength: 48 }, {
                    onSubmit(p2, name, dh) {
                        const label = name.replace(/[<>]/g, "").slice(0, 48);
                        if (label.length < 3) return dh.error("At least 3 letters.");
                        business.label = label;
                        refreshBox(business);
                        saveSoon(business);
                        dh.close();
                        h.update(data());
                    },
                });
            }
            if (element.value === "price") {
                return menu().dialog(RES, p, RES, "racket-reprice", { title: business.label, label: "Protection per period, in dollars.", value: (business.payCents / 100).toFixed(2), numeric: true, maxLength: 7 }, {
                    onSubmit(p2, value, dh) {
                        const cents = Math.round(Number(value) * 100);
                        if (!(cents >= 100 && cents <= 100000)) return dh.error("Between $1 and $1,000.");
                        business.payCents = cents;
                        saveSoon(business);
                        dh.close();
                        h.update(data());
                    },
                });
            }
            if (element.value === "centre") {
                const pos = p.position;
                business.position = { x: pos.x, y: pos.y, z: pos.z + 0.5 };
                anchor = { ...business.position };
                refreshBox(business);
                saveSoon(business);
                return h.update(data());
            }
            if (element.value === "goto") {
                p.position = new Vector3(business.position.x, business.position.y, business.position.z);
                return;
            }
            if (element.value === "owner") {
                return open(p, "racket-owner", {
                    title: "Who pays",
                    subtitle: esc(business.label),
                    elements: [
                        { label: "Nobody", value: "" },
                        ...[...orgs.values()].filter((o) => o.type !== "law").map((o) => ({ label: esc(o.label), value: o.id })),
                    ],
                }, {
                    onSubmit(p2, e2, oh) {
                        const org = orgs.get(e2.value);
                        business.protectedBy = org ? orgOwner(org) : null;
                        business.protectorLabel = org ? org.label : null;
                        business.lastCollected = org ? new Date() : null;
                        pressure.delete(business.id);
                        saveSoon(business);
                        core.log(RES, `${p2.nickname} set ${business.id} to pay ${org ? org.label : "nobody"}`, "audit");
                        oh.close();
                        h.update(data());
                    },
                });
            }
            if (element.value === "delete") {
                return open(p, "racket-delete", { title: `Delete ${esc(business.label)}?`, elements: [{ label: "No", value: "no" }, { label: "Yes, delete it", value: "yes" }] }, {
                    async onSubmit(p2, e2, dh) {
                        dh.close();
                        if (e2.value !== "yes") return;
                        clearTimeout(saveTimers.get(business.id));
                        unregister(business.id);
                        await db.execute("DELETE FROM inv_rackets WHERE id = ?", [business.id]);
                        core.log(RES, `${p2.nickname} removed racket business '${business.id}'`, "audit");
                        h.close();
                        core.hitbox.show(p2, false);
                        openRacketMenu(p2);
                    },
                });
            }
        },
        onCancel(p, _, h) {
            h.close();
            core.hitbox.show(p, false);
        },
    });
    return handle;
}

function registerCommands() {
    core.registerCommand(RES, "racket", {
        permission: PERMISSION,
        help: "Protection rackets: /racket opens the editor. Also /racket add <id> <dollars> <name...> | list | info <id> | size <id> <x> <y> <z> | resistance <id> <n> | give <id> <organization> | free <id> | remove <id>",
        args: [
            { name: "action", type: "string", optional: true, choices: ["add", "list", "info", "size", "resistance", "give", "free", "remove"] },
            { name: "rest", type: "rest", optional: true },
        ],
        async handler(player, { action, rest }) {
            const words = (rest || "").split(/\s+/).filter(Boolean);
            if (!action) return openRacketMenu(player);
            if (action === "list") {
                if (!businesses.size) return core.reply(player, "No businesses yet: stand inside one and /racket add <id> <dollars> <name>.");
                for (const business of businesses.values()) core.reply(player, describe(business));
                return;
            }
            const id = (words[0] || "").toLowerCase();
            if (action === "add") {
                const dollars = core.money.parse(words[1] || "");
                const label = words.slice(2).join(" ").replace(/[\u0000-\u001f<>]/g, "").slice(0, 64);
                if (!ID_PATTERN.test(id) || !dollars || !label) return core.reply(player, "Usage: /racket add <id> <dollars> <name>, e.g. /racket add freddys 25 Freddy's Bar");
                if (businesses.has(id)) return core.reply(player, `'${id}' exists. /racket remove ${id} first.`);
                const p = player.position;
                const business = { id, label, position: { x: p.x, y: p.y, z: p.z + 0.5 }, size: { ...BOX_SIZE }, heading: headingOf(player), payCents: dollars, resistance: settings().defaultResistance, protectedBy: null, protectorLabel: null, lastCollected: null };
                await db.execute("INSERT INTO inv_rackets (id, label, x, y, z, sx, sy, sz, heading, pay_cents, resistance, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [id, label, business.position.x, business.position.y, business.position.z, BOX_SIZE.x, BOX_SIZE.y, BOX_SIZE.z, business.heading, dollars, business.resistance, core.getSession(player).name]);
                register(business);
                core.log(RES, `${player.nickname} added racket business '${id}' (${label})`, "audit");
                return core.reply(player, `${label}: a ${BOX_SIZE.x} m box around where you stand. /racket size ${id} <x> <y> <z> to change it.`);
            }
            const business = businesses.get(id);
            if (!business) return core.reply(player, `No business '${id}'. /racket list`);
            if (action === "info") return core.reply(player, describe(business));
            if (action === "size") {
                const [x, y, z] = words.slice(1, 4).map(Number);
                if (![x, y, z].every((n) => Number.isFinite(n) && n > 0 && n <= 30)) return core.reply(player, `Usage: /racket size ${id} <x> <y> <z> (metres, up to 30)`);
                business.size = { x, y, z };
            } else if (action === "resistance") {
                const n = Number(words[1]);
                if (!Number.isInteger(n) || n < 1) return core.reply(player, `Usage: /racket resistance ${id} <points> (a pistol shot is about 25-50, a Molotov 75)`);
                business.resistance = n;
            } else if (action === "give") {
                const org = orgs.get(String(words[1] || "").toLowerCase());
                if (!org) return core.reply(player, `Usage: /racket give ${id} <organization> (${[...orgs.keys()].join(", ")})`);
                const crew = { owner: orgOwner(org), label: org.label };
                business.protectedBy = crew.owner;
                business.protectorLabel = crew.label;
                business.lastCollected = new Date();
            } else if (action === "free") {
                business.protectedBy = null;
                business.protectorLabel = null;
                business.lastCollected = null;
                pressure.delete(id);
            } else if (action === "remove") {
                unregister(id);
                await db.execute("DELETE FROM inv_rackets WHERE id = ?", [id]);
                core.log(RES, `${player.nickname} removed racket business '${id}'`, "audit");
                return core.reply(player, `Removed ${business.label}.`);
            }
            await save(business);
            unregister(id);
            register(business);
            core.log(RES, `${player.nickname} ran /racket ${action} ${rest}`, "audit");
            core.reply(player, describe(business));
        },
    });
}

const api = {
    organizations: () => [...orgs.values()].map((o) => ({ id: o.id, label: o.label, type: o.type, ranks: o.ranks.map((r) => ({ id: r.id, label: r.label, npcOnly: !!r.npcOnly })) })),
    // { org: { id, label, type }, rank: { id, label } } | null
    getMembership(player) {
        const m = membershipOf(player);
        return m ? { org: { id: m.org.id, label: m.org.label, type: m.org.type }, rank: { id: m.rank.id, label: m.rank.label } } : null;
    },
    hasPermission(player, permission) {
        const m = membershipOf(player);
        return !!m && grants(m.rank.permissions, permission);
    },
    treasuryOwner: (orgId) => (orgs.has(orgId) ? orgOwner(orgs.get(orgId)) : null),
    setMember,
    removeMember,
    can,
    openMenu: (player) => openOrgMenu(player),
    rackets: {
        list: () => [...businesses.values()].map((b) => ({ id: b.id, label: b.label, protectedBy: b.protectedBy, payCents: b.payCents, envelopesDue: envelopesDue(b) })),
        pressure: (id) => Object.fromEntries(pressure.get(id) || []),
        fadePressure,
    },
};

Exports.register("organizations", api);

Events.on("inv-core:sessionReady", (player) => applyTeam(player));

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    core.ready()
        .then(() => db.migrate(RES, MIGRATIONS))
        .then(async () => {
            await loadOrganizations();
            await loadMembers();
            setupTeams();
            for (const player of onlinePlayers()) if (core.getSession(player)) applyTeam(player);
            await loadAll();
            registerOrgCommands();
            registerCommands();
            decayTimer = setInterval(fadePressure, DECAY_EVERY_MS);
            const s = settings();
            core.log(RES, `ready: ${orgs.size} organizations, ${members.size} members; rackets on ${businesses.size} businesses, an envelope every ${s.periodHours} h`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) clearInterval(decayTimer);
});
