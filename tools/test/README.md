# tools/test

Runs INV resources against a stubbed M2O API and an in-memory database (`node:sqlite` behind a fake `mysql2`). No game, no MySQL needed.

```
node tools/test/run-all.js
```

- `setup.js` swaps `mysql2/promise` for `fakes/mysql2/promise.js` and makes a temp work folder with test configs.
- Each `*.test.js` stubs the M2O globals it needs (`Events`, `World`, `Chat`, `ActionPoint`, ...) and drives the resources through events and commands.
- The stubs encode what we know about M2O. When the real game disagrees (e.g. `World.players` is not iterable), fix the stub too.
- Needs Node 22.5 or newer.
