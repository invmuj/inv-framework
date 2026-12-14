# inv-data

The only resource that talks to MySQL.

- Config: `INV_DB_URL` env var, or `inv.config.json` in the server folder or up to two folders above it (`{ "db": { "url": "mysql://user:pass@host:3306/inv" } }`).
- Needs `npm install` in the repository root (installs `mysql2`).
- Export `db` (`Exports.get("inv-data", "db")`):
  - `ready()` / `isReady()`
  - `query(sql, params)` → rows, `one(sql, params)` → row or null, `execute(sql, params)` → `{ affectedRows, insertId }`
  - `transaction(async (tx) => …)`: `tx` has the same three methods; throws roll back
  - `migrate(resource, [{ id, up }])`: `up` is SQL, an array of SQL, or `async (tx) => …`; applied ids are stored in `inv_migrations`
- Connections run in UTC.
