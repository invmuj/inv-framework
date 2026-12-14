# INV: roleplay framework for Mafia II Online

INV is an ESX-style roleplay framework for **Mafia II Online (MafiaHub M2O 1.8.2)**, set in Empire Bay, 1951. It is plain JavaScript on M2O's own scripting API: server-authoritative, MySQL-backed, with period menus and notifications.

It was built for a server that is no longer being developed and is shared as is, so other scripters can use it, learn from it, or take parts of it. **It's a work in progress:** several features were never tested in game (see [Known gaps](#known-gaps)).

## What's in the box

| Resource            | What it does                                                                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inv-data`          | The only resource that talks to MySQL: connection pool, transactions, per-resource migrations.                                                                                                                                                                                              |
| `inv-core`          | Accounts, staff groups and permissions, commands, money (integer cents with a ledger; cash, bank and dirty money), licences, logging, scheduler. Also third-eye targeting (hold Left Alt) and shootable invisible "hitboxes" with a `/boxes` debug view. Every other resource builds on it. |
| `inv-menu`          | Server-owned menus in a 1951 style, with the `esx_menu_default` element contract, plus text input dialogs. Navigation: numpad 8/2/4/6, 5 or Enter to pick, Backspace to go back.                                                                                                            |
| `inv-notifications` | Period notification cards (info, success, warning, error, money). `/notifydemo` shows them all.                                                                                                                                                                                             |
| `inv-player`        | First look picked at random and saved, last position remembered, weapons saved on logout, `/unstuck`. Personal menu on **M**: 46 emotes (some with props), every game animation by category, walk styles.                                                                                   |
| `inv-inventory`     | Pockets with weight, stashes, ground drops, usable items, giving to nearby players.                                                                                                                                                                                                         |
| `inv-vehicles`      | Engine runs with the driver, fuel with configurable prices, pumps and gas cans, odometer.                                                                                                                                                                                                   |
| `inv-shops`         | Mafia II's own shop menus (gun shop, gas station...) paid from INV cash. Prices and rules in `data/shops.json`, e.g. the gun shop needs a firearms licence.                                                                                                                                 |
| `inv-organizations` | Families, police and player-founded crews: ranks, permissions, treasury, shared team (no friendly fire), menu (`/org`). Protection racket: invisible boxes in businesses; frighten the owner (shots, molotovs) and he pays your family. Editor: `/racket`.                                  |
| `inv-ambience`      | Static NPCs (with animations) and parked cars placed with an in-game editor (`/ambience`), car pools per zone, spawned near players.                                                                                                                                                        |
| `inv-world`         | Clock and weather cycle (summer and winter maps), blackout, a helper for places, blips and markers.                                                                                                                                                                                         |
| `inv-admin`         | Staff commands: teleport, `/car`, `/refuel`, players, items, money, weapons.                                                                                                                                                                                                                |
| `inv-scout`         | Staff tool to visit candidate locations.                                                                                                                                                                                                                                                    |
| `connectqueue`      | Standalone join queue with priority and reconnect grace. **Not part of INV**: works on any M2O server.                                                                                                                                                                                      |

Each resource has its own `README.md` with its API, commands and config.

Other folders:

- `reference/` lists every animation, character model and car in the game, for picking numbers and names.
- `tools/test/` holds tests that run the resources against a fake M2O and an in-memory database (no game, no MySQL).
- `tools/ambience/` holds the scripts that rebuilt the animation, character and vehicle lists from the game files.

## Setup

1. **Layout.** Put the M2O server files (`M2OServer.exe` and the rest) in a `server\` folder inside this repo, then copy everything in `resources\` into `server\resources\`:
   ```
   inv-framework\
     inv.config.json
     node_modules\
     server\
       M2OServer.exe
       server.json
       resources\   <- copy of resources\
   ```
   The resources look for `inv.config.json` and `node_modules` in their parent folders, so both stay at the repo root.
2. **Packages:** run `npm install` at the repo root (installs `mysql2`).
3. **Database:** create a database and user, for example:
   ```sql
   CREATE DATABASE inv CHARACTER SET utf8mb4;
   CREATE USER 'inv'@'localhost' IDENTIFIED BY 'a-long-random-password';
   GRANT ALL ON inv.* TO 'inv'@'localhost';
   ```
   Tables are created by the resources' migrations on first start.
4. **Config:** copy `inv.config.example.json` to `inv.config.json` and set `db.url` to your database (`mysql://inv:password@127.0.0.1:3306/inv`). **Never commit or share this file** (it's in `.gitignore`).
5. **Server settings** in `server\server.json`:
   - Set `package-secret` to a long random string. Without it, anyone can work out the key that protects the client package.
   - Leave `server-token` empty while developing, so the server is not announced to the M2O master list.
6. **Start** `server\M2OServer.exe`, join, then make yourself owner from the server console:
   ```
   inv players
   inv setgroup <yourAccountId> owner
   ```

## Configuration

`inv.config.json` (copied from `inv.config.example.json`):

| Key                | Meaning                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `db.url`           | MySQL connection string (`mysql://user:pass@host:port/db`); env `INV_DB_URL` also works. |
| `allowlist`        | `true` lets in only allowed accounts (staff always get in).                              |
| `discordWebhook`   | Staff log webhook (optional).                                                            |
| `nametags`         | Show names and health bars over players.                                                 |
| `rememberPosition` | Put players back where they logged out.                                                  |
| `nativeCash`       | Mirror INV cash onto the game's money counter.                                           |
| `notifications`    | Position, sounds, duration, max cards on screen.                                         |
| `fuel`             | Price per gallon (cents), tax, gas can size, fill speed, pump reach.                     |

Winter map: set `"mod": { "season": "winter" }` in `server\server.json`; `inv-world` follows it.

Fuel pumps start empty: add coordinates to `resources/inv-vehicles/data/pumps.json` and run `/pumps` to reload.

After changing anything in `resources\`, copy it into `server\resources\` again.

Rules the code follows (worth keeping):

- **The server decides.** Client scripts and pages only display things and send requests. Every client event is checked for shape, rate and permission.
- **Money is integer cents** and moves only through `core.money`, so every change has a ledger row.
- Only `inv-data` talks to MySQL. Each resource owns its tables through migrations.
- Clean up on `resourceStop` (spawned entities, timers, menus), so resources can be restarted live.

See each resource's README for the exact API (`core`, `menu`, `notify`, `inventory`, `world`, `orgs`...).

## Tests

```
npm test
```

Runs every suite in `tools/test` against stubbed M2O globals and SQLite. No game or MySQL is needed.

## Known gaps

Built on M2O 1.8.2, which has some limits:

- No pedestrians or traffic.
- NPCs can't walk or play animations, so ambience NPCs are static.
- Some things were never checked in game:
  - releasing the controls after an animation starts
  - the third-eye key names
  - gas station shop slot ids
  - the window-washing prop id

Not built yet:

- characters (`inv-characters`)
- vehicle ownership, keys and garages
- jobs
  ...

Lore note: the winter map is the game's 1945 city, while the framework's setting is summer 1951.

## Game data

The animation, character and vehicle lists contain **names only**, read from a legal copy of Mafia II: Definitive Edition. No game assets are included. Mafia II is © 2K / Take-Two Interactive; M2O is by MafiaHub. This project isn't affiliated with either.

## License

MIT; see [LICENSE](LICENSE).
