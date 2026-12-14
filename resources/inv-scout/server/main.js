const RES = "inv-scout";
const PERMISSION = "staff.scout";
const DOOR_LIST_RADIUS_M = 25;
const DOOR_LIST_MAX = 15;
const ARRIVAL_OFFSET_M = 2;
const EXPORT_FILE = "scout-results.md";

const fs = require("fs");
const path = require("path");

const db = Exports.get("inv-data", "db");
const core = Exports.get("inv-core", "core");

// Candidate places. `doors` matches door catalog names; places without known door
// names are found by hand and saved with /scout here.
const LOCATIONS = [
    { key: "maltese", label: "Maltese Falcone", family: "falcone", role: "HQ", doors: /^X?MF_door/i, prefer: /entrance/i },
    { key: "cathouse", label: "Cathouse", family: "falcone", role: "front" },
    { key: "pizzeria", label: "Pizzeria", family: "vinci", role: "HQ", doors: /^Pizzeria_door/i },
    { key: "docks", label: "Docks foreman's office", family: "vinci", role: "front" },
    { key: "bruski", label: "Bruski's scrapyard", family: "clemente", role: "HQ", doors: /^BRUSKI_/i, prefer: /vstup/i },
    { key: "giuseppe", label: "Giuseppe's shop", family: "clemente", role: "front", doors: /^GIUSH_/i, prefer: /vstup/i },
    { key: "freddys", label: "Freddy's Bar", family: null, role: "neutral" },
    { key: "empirearms", label: "Empire Arms upper floor", family: null, role: "commission", lift: "elevator_tech_pha", floor: "top" },
];
const CHECKS = ["loads", "doors", "walk"];

const MIGRATIONS = [
    {
        id: "001_scout",
        up: `CREATE TABLE IF NOT EXISTS inv_scout (
            location VARCHAR(32) NOT NULL PRIMARY KEY,
            loads TINYINT NULL,
            doors TINYINT NULL,
            walk TINYINT NULL,
            x DOUBLE NULL,
            y DOUBLE NULL,
            z DOUBLE NULL,
            notes TEXT NULL,
            checked_by VARCHAR(64) NULL,
            checked_at DATETIME NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
];

function reply(player, text) {
    core.reply(player, text);
}

function locationOf(key) {
    return LOCATIONS.find((location) => location.key === key) || null;
}

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function flat(v) {
    return { x: v.x, y: v.y, z: v.z };
}

function doorsMatching(pattern) {
    return Door.getCatalog().filter((door) => pattern.test(door.name));
}

function arrivalNear(position) {
    return new Vector3(position.x + ARRIVAL_OFFSET_M, position.y, position.z + 0.3);
}

function liftArrival(location) {
    const lift = Lift.getCatalog().find((entry) => entry.name === location.lift);
    if (!lift) return null;
    const floor = location.floor === "top" ? lift.floorHeights.length - 1 : 0;
    return new Vector3(lift.position.x + ARRIVAL_OFFSET_M, lift.position.y, lift.floorHeights[floor] + 1);
}

async function savedRow(key) {
    return db.one("SELECT * FROM inv_scout WHERE location = ?", [key]);
}

async function upsert(key, fields, actor) {
    const columns = Object.keys(fields);
    const assignments = columns.map((column) => `${column} = VALUES(${column})`).join(", ");
    await db.execute(
        `INSERT INTO inv_scout (location, ${columns.join(", ")}, checked_by, checked_at)
         VALUES (?, ${columns.map(() => "?").join(", ")}, ?, UTC_TIMESTAMP())
         ON DUPLICATE KEY UPDATE ${assignments}, checked_by = VALUES(checked_by), checked_at = VALUES(checked_at)`,
        [key, ...columns.map((column) => fields[column]), actor]
    );
}

function yesNo(value) {
    if (value === null || value === undefined) return "?";
    return value ? "yes" : "no";
}

async function go(player, key, index) {
    const location = locationOf(key);
    const saved = await savedRow(key);
    if (saved && saved.x !== null && index === undefined) {
        player.position = new Vector3(saved.x, saved.y, saved.z);
        reply(player, `At ${location ? location.label : key} (saved spot).`);
        return;
    }
    if (!location) {
        reply(player, `Unknown location '${key}'. /scout lists them.`);
        return;
    }
    if (location.lift) {
        const spot = liftArrival(location);
        if (!spot) {
            reply(player, `Lift ${location.lift} is not in the catalog.`);
            return;
        }
        player.position = spot;
        reply(player, `At ${location.label}, by lift ${location.lift}. Walk to a landing and check the floor holds.`);
        return;
    }
    if (!location.doors) {
        reply(player, `${location.label} has no known door names yet. Find it on the map, then /scout here ${key}.`);
        return;
    }
    const doors = doorsMatching(location.doors);
    if (doors.length === 0) {
        reply(player, `No catalog doors match ${location.doors} for ${location.label}.`);
        return;
    }
    if (location.prefer) doors.sort((a, b) => Number(location.prefer.test(b.name)) - Number(location.prefer.test(a.name)));
    const pick = doors[Math.min(index || 0, doors.length - 1)];
    player.position = arrivalNear(pick.position);
    reply(player, `At ${location.label}: door ${pick.name} (${pick.id}), ${doors.length} matching door(s). /scout go ${key} <n> tries another.`);
}

function listDoors(player, radius) {
    const here = player.position;
    const near = Door.getCatalog()
        .map((door) => ({ door, d: distance(door.position, here) }))
        .filter((entry) => entry.d <= radius)
        .sort((a, b) => a.d - b.d);
    if (near.length === 0) {
        reply(player, `No catalog doors within ${radius} m.`);
        return;
    }
    for (const { door, d } of near.slice(0, DOOR_LIST_MAX)) {
        const state = Door.getState(door.id);
        reply(player, `${d.toFixed(1)} m  ${door.name}  ${door.id}  ${state && state.open ? "open" : "closed"}${state && state.locked ? ", locked" : ""}`);
    }
    if (near.length > DOOR_LIST_MAX) reply(player, `...and ${near.length - DOOR_LIST_MAX} more.`);
}

function doorAction(player, doorId, action) {
    const ok = (() => {
        switch (action) {
            case "open":
                return Door.setState(doorId, true, false);
            case "close":
                return Door.setState(doorId, false, false);
            case "lock":
                return Door.setState(doorId, false, true);
            case "reset":
                return Door.reset(doorId);
            default:
                return null;
        }
    })();
    if (ok === null) {
        reply(player, "Door actions: open, close, lock, reset.");
        return;
    }
    reply(player, ok === false ? `Door ${doorId} refused ${action}.` : `Door ${doorId}: ${action} sent.`);
}

async function report(player) {
    const rows = new Map((await db.query("SELECT * FROM inv_scout")).map((row) => [row.location, row]));
    const keys = [...new Set([...LOCATIONS.map((l) => l.key), ...rows.keys()])];
    for (const key of keys) {
        const location = locationOf(key);
        const row = rows.get(key) || {};
        const spot = row.x !== undefined && row.x !== null ? `${row.x.toFixed(1)}, ${row.y.toFixed(1)}, ${row.z.toFixed(1)}` : "no spot";
        reply(player, `${key}: loads ${yesNo(row.loads)}, doors ${yesNo(row.doors)}, walk ${yesNo(row.walk)}, ${spot}${location ? " - " + location.label : ""}`);
    }
}

async function exportMarkdown() {
    const rows = new Map((await db.query("SELECT * FROM inv_scout")).map((row) => [row.location, row]));
    const keys = [...new Set([...LOCATIONS.map((l) => l.key), ...rows.keys()])];
    const lines = [
        "| Location | Family | Role | Loads | Doors OK | Walkable | Coordinates | Notes | Checked on |",
        "|---|---|---|---|---|---|---|---|---|",
    ];
    for (const key of keys) {
        const location = locationOf(key) || { label: key, family: null, role: "" };
        const row = rows.get(key) || {};
        const spot = row.x !== undefined && row.x !== null ? `${row.x.toFixed(2)}, ${row.y.toFixed(2)}, ${row.z.toFixed(2)}` : "";
        const checked = row.checked_at ? new Date(row.checked_at).toISOString().slice(0, 10) : "";
        const notes = String(row.notes || "").replace(/\|/g, "/").replace(/\n/g, "; ");
        lines.push(`| ${location.label} | ${location.family || ""} | ${location.role} | ${yesNo(row.loads)} | ${yesNo(row.doors)} | ${yesNo(row.walk)} | ${spot} | ${notes} | ${checked} |`);
    }
    const file = path.join(process.cwd(), EXPORT_FILE);
    fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
    return file;
}

const HELP = [
    "/scout - list locations",
    "/scout go <location> [n] - teleport (saved spot, or matching door n)",
    "/scout doors [radius] - doors near you",
    "/scout door <doorId> <open|close|lock|reset>",
    "/scout here <location> [note] - save your position as the spot",
    "/scout mark <location> <loads|doors|walk> <yes|no> [note]",
    "/scout report - results so far",
];

async function scout(player, raw) {
    const [action, ...rest] = raw;
    const actor = `account:${core.getAccountId(player)}`;
    switch ((action || "").toLowerCase()) {
        case "":
        case "list":
            for (const location of LOCATIONS) {
                reply(player, `${location.key} - ${location.label} (${location.family || "neutral"}, ${location.role})`);
            }
            reply(player, "/scout help for commands");
            return;
        case "help":
            for (const line of HELP) reply(player, line);
            return;
        case "go": {
            const index = rest[1] === undefined ? undefined : Number(rest[1]);
            if (!rest[0] || (index !== undefined && !Number.isInteger(index))) {
                reply(player, "Usage: /scout go <location> [n]");
                return;
            }
            await go(player, rest[0].toLowerCase(), index);
            return;
        }
        case "doors": {
            const radius = rest[0] === undefined ? DOOR_LIST_RADIUS_M : Number(rest[0]);
            if (!Number.isFinite(radius) || radius <= 0 || radius > 500) {
                reply(player, "Usage: /scout doors [radius 1-500]");
                return;
            }
            listDoors(player, radius);
            return;
        }
        case "door":
            if (!rest[0] || !rest[1]) {
                reply(player, "Usage: /scout door <doorId> <open|close|lock|reset>");
                return;
            }
            doorAction(player, rest[0], rest[1].toLowerCase());
            return;
        case "here": {
            const key = (rest[0] || "").toLowerCase();
            if (!/^[a-z0-9_-]{2,32}$/.test(key)) {
                reply(player, "Usage: /scout here <location> [note]  (location: 2-32 letters, digits, - or _)");
                return;
            }
            const p = flat(player.position);
            const note = rest.slice(1).join(" ");
            await upsert(key, note ? { x: p.x, y: p.y, z: p.z, notes: note } : { x: p.x, y: p.y, z: p.z }, actor);
            reply(player, `Saved ${key} at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}.`);
            return;
        }
        case "mark": {
            const [location, check, verdict, ...note] = rest;
            const key = (location || "").toLowerCase();
            if (!/^[a-z0-9_-]{2,32}$/.test(key) || !CHECKS.includes(check) || !["yes", "no"].includes(verdict)) {
                reply(player, `Usage: /scout mark <location> <${CHECKS.join("|")}> <yes|no> [note]`);
                return;
            }
            const fields = { [check]: verdict === "yes" ? 1 : 0 };
            if (note.length > 0) {
                const saved = await savedRow(key);
                const previous = saved && saved.notes ? saved.notes + "\n" : "";
                fields.notes = `${previous}${check}: ${note.join(" ")}`.slice(-4000);
            }
            await upsert(key, fields, actor);
            reply(player, `${key}: ${check} = ${verdict}.`);
            return;
        }
        case "report":
            await report(player);
            return;
        default:
            reply(player, "Unknown scout action. /scout help");
    }
}

Events.on("consoleCommand", (command, args) => {
    if (command !== "scout" || (args || [])[0] !== "export") return;
    exportMarkdown()
        .then((file) => core.log(RES, `wrote ${file}`))
        .catch((err) => core.log(RES, `export failed: ${err.message}`, "error"));
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    core.registerCommand(RES, "scout", {
        permission: PERMISSION,
        help: "Check candidate locations (/scout help)",
        args: [{ name: "action", type: "rest", optional: true }],
        handler: (player, values, raw) => scout(player, raw),
    });
    core.ready()
        .then(() => db.migrate(RES, MIGRATIONS))
        .then(() => core.log(RES, "ready"))
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});
