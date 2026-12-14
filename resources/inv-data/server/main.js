const RES = "inv-data";
const CONFIG_FILE = "inv.config.json";
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 30000;
const MIGRATION_LOCK = "inv_migrations_lock";
const MIGRATION_LOCK_TIMEOUT_S = 30;

const fs = require("fs");
const path = require("path");

function log(message) {
    console.log(message);
}

function findConfigFile() {
    let dir = process.cwd();
    for (let i = 0; i < 3; i++) {
        const candidate = path.join(dir, CONFIG_FILE);
        if (fs.existsSync(candidate)) return candidate;
        dir = path.dirname(dir);
    }
    return null;
}

function readDatabaseUrl() {
    if (process.env && process.env.INV_DB_URL) return process.env.INV_DB_URL;
    const file = findConfigFile();
    if (!file) return null;
    try {
        const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
        return config && config.db && config.db.url ? config.db.url : null;
    } catch (err) {
        log(`cannot read ${file}: ${err.message}`);
        return null;
    }
}

function loadDriver() {
    try {
        return require("mysql2/promise");
    } catch (err) {
        log("mysql2 is not installed. Run `npm install` in the repository root (the folder with package.json).");
        throw err;
    }
}

let pool = null;
let ready = false;
let stopped = false;
let resolveReady;
const readyPromise = new Promise((resolve) => {
    resolveReady = resolve;
});

function redact(url) {
    return url.replace(/\/\/([^:/@]+):[^@]*@/, "//$1:***@");
}

async function connect(url) {
    const mysql = loadDriver();
    pool = mysql.createPool({
        uri: url,
        connectionLimit: 10,
        waitForConnections: true,
        enableKeepAlive: true,
        supportBigNumbers: true,
        decimalNumbers: true,
        timezone: "Z",
        charset: "utf8mb4",
    });
    pool.pool.on("connection", (connection) => {
        connection.query("SET time_zone = '+00:00'");
    });
    let delay = RETRY_MIN_MS;
    while (!stopped) {
        try {
            await pool.query("SELECT 1");
            await ensureMigrationTable();
            ready = true;
            log(`connected to ${redact(url)}`);
            resolveReady();
            return;
        } catch (err) {
            log(`database not reachable (${err.code || err.message}), retrying in ${delay / 1000}s`);
            await new Promise((resolve) => setTimeout(resolve, delay));
            delay = Math.min(delay * 2, RETRY_MAX_MS);
        }
    }
}

function wrap(executor) {
    return {
        async query(sql, params = []) {
            const [rows] = await executor.query(sql, params);
            return rows;
        },
        async one(sql, params = []) {
            const [rows] = await executor.query(sql, params);
            return rows.length > 0 ? rows[0] : null;
        },
        async execute(sql, params = []) {
            const [result] = await executor.query(sql, params);
            return { affectedRows: result.affectedRows, insertId: result.insertId };
        },
    };
}

async function withPool() {
    await readyPromise;
    if (!pool) throw new Error(`${RES}: pool closed`);
    return pool;
}

async function ensureMigrationTable() {
    await pool.query(
        `CREATE TABLE IF NOT EXISTS inv_migrations (
            owner VARCHAR(64) NOT NULL,
            id VARCHAR(128) NOT NULL,
            applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (owner, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
}

async function runMigration(connection, migration) {
    const steps = typeof migration.up === "function" ? null : [].concat(migration.up);
    if (steps) {
        for (const sql of steps) await connection.query(sql);
    } else {
        await migration.up(wrap(connection));
    }
}

const db = {
    ready() {
        return readyPromise;
    },

    isReady() {
        return ready;
    },

    async query(sql, params) {
        return wrap(await withPool()).query(sql, params);
    },

    async one(sql, params) {
        return wrap(await withPool()).one(sql, params);
    },

    async execute(sql, params) {
        return wrap(await withPool()).execute(sql, params);
    },

    async transaction(fn) {
        const connection = await (await withPool()).getConnection();
        try {
            await connection.beginTransaction();
            const result = await fn(wrap(connection));
            await connection.commit();
            return result;
        } catch (err) {
            try {
                await connection.rollback();
            } catch (rollbackErr) {
                log(`rollback failed: ${rollbackErr.message}`);
            }
            throw err;
        } finally {
            connection.release();
        }
    },

    // MySQL commits DDL implicitly, so each migration runs on its own and is recorded right after it succeeds.
    async migrate(owner, migrations) {
        const connection = await (await withPool()).getConnection();
        let applied = 0;
        try {
            const [[lock]] = await connection.query("SELECT GET_LOCK(?, ?) AS ok", [MIGRATION_LOCK, MIGRATION_LOCK_TIMEOUT_S]);
            if (!lock || lock.ok !== 1) throw new Error(`${RES}: could not take the migration lock for ${owner}`);
            const [rows] = await connection.query("SELECT id FROM inv_migrations WHERE owner = ?", [owner]);
            const done = new Set(rows.map((row) => row.id));
            for (const migration of migrations) {
                if (done.has(migration.id)) continue;
                await runMigration(connection, migration);
                await connection.query("INSERT INTO inv_migrations (owner, id) VALUES (?, ?)", [owner, migration.id]);
                applied++;
                log(`${owner}: applied migration ${migration.id}`);
            }
        } finally {
            try {
                await connection.query("SELECT RELEASE_LOCK(?)", [MIGRATION_LOCK]);
            } catch (err) {
                log(`release lock failed: ${err.message}`);
            }
            connection.release();
        }
        return applied;
    },
};

Exports.register("db", db);

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    const url = readDatabaseUrl();
    if (!url) {
        log(`no database configured. Set INV_DB_URL or create ${CONFIG_FILE} next to the server with { "db": { "url": "mysql://user:pass@host:3306/inv" } }`);
        return;
    }
    connect(url).catch((err) => log(`connect failed: ${err.stack || err.message}`));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName !== RES) return;
    stopped = true;
    ready = false;
    if (pool) {
        const closing = pool;
        pool = null;
        closing.end().catch((err) => log(`pool close failed: ${err.message}`));
    }
});
