# inv-scout

Staff tool for scouting family locations. Needs `staff.scout` (mod and up).

| Command | Does |
|---|---|
| `/scout` | List candidate locations |
| `/scout go <location> [n]` | Teleport to the saved spot, or next to door `n` matching the location's door names |
| `/scout doors [radius]` | Catalog doors near you: distance, name, id, state |
| `/scout door <doorId> <open\|close\|lock\|reset>` | Test door control |
| `/scout here <location> [note]` | Save your position as the location's spot (any new key works too) |
| `/scout mark <location> <loads\|doors\|walk> <yes\|no> [note]` | Record a check |
| `/scout report` | Results so far |

Server console `scout export` writes `scout-results.md` (the table from the spec) into the server folder.
