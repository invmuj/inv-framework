const { DatabaseSync } = require("node:sqlite");

function translate(sql) {
    let s = sql;
    s = s.replace(/\)\s*ENGINE=\w+(\s+DEFAULT CHARSET=\w+)?/gi, ")");
    s = s.replace(/BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY/gi, "INTEGER PRIMARY KEY AUTOINCREMENT");
    s = s.replace(/,\s*KEY \w+ \([^)]*\)/gi, "");
    s = s.replace(/CURRENT_TIMESTAMP\(3\)/gi, "CURRENT_TIMESTAMP");
    s = s.replace(/UTC_TIMESTAMP\(\)/gi, "CURRENT_TIMESTAMP");
    s = s.replace(/INSERT IGNORE/gi, "INSERT OR IGNORE");
    s = s.replace(/ON DUPLICATE KEY UPDATE/gi, "ON CONFLICT DO UPDATE SET");
    s = s.replace(/VALUES\((\w+)\)/g, "excluded.$1");
    s = s.replace(/\s+FOR UPDATE/gi, "");
    return s;
}

class Conn {
    constructor(db, lock) {
        this.db = db;
        this.lock = lock;
    }
    async query(sql, params = []) {
        if (/GET_LOCK|RELEASE_LOCK/i.test(sql)) return [[{ ok: 1 }]];
        if (/^\s*SET time_zone/i.test(sql)) return [[]];
        const t = translate(sql);
        const p = params.map((v) => (v instanceof Date ? v.toISOString() : v));
        if (/^\s*CREATE/i.test(t)) {
            this.db.exec(t);
            return [{ affectedRows: 0 }];
        }
        const stmt = this.db.prepare(t);
        if (/^\s*(SELECT|WITH)/i.test(t)) return [stmt.all(...p)];
        const r = stmt.run(...p);
        return [{ affectedRows: Number(r.changes), insertId: Number(r.lastInsertRowid) }];
    }
    async beginTransaction() {
        this.db.exec("BEGIN");
    }
    async commit() {
        this.db.exec("COMMIT");
    }
    async rollback() {
        this.db.exec("ROLLBACK");
    }
    release() {
        this.lock.release();
    }
}

function createPool() {
    const db = new DatabaseSync(":memory:");
    const queue = [];
    let held = false;
    const lock = {
        acquire() {
            return new Promise((resolve) => {
                if (!held) {
                    held = true;
                    resolve();
                } else queue.push(resolve);
            });
        },
        release() {
            const next = queue.shift();
            if (next) next();
            else held = false;
        },
    };
    const direct = new Conn(db, { release() {} });
    return {
        pool: { on() {} },
        _db: db,
        async query(sql, params) {
            await lock.acquire();
            try {
                return await direct.query(sql, params);
            } finally {
                lock.release();
            }
        },
        async getConnection() {
            await lock.acquire();
            return new Conn(db, lock);
        },
        async end() {},
    };
}

module.exports = { createPool };
