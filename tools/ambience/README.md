# tools/ambience

Builds the lists `inv-player` and `inv-ambience` use. Run these on a copy of the game; they only read.

1. `python3 extract-anim-names.py "<Mafia II>/pc" anims.json`: reads every `.sds` archive's XML index and lists each `Animation2` resource with the archives that hold it (about 7,800 clips).
2. Dump the strings of `M2OServer.exe` to a text file (one per line, e.g. `strings -n 3`).
3. `python3 build-lists.py anims.json <strings.txt> ../../resources/inv-player/data ../../resources/inv-ambience/data ../../reference "<Mafia II>/pc/sds"`

Step 3 categorises the `sc_*` scene clips, reads the walk-style registry, the character catalog and the stock car list from the server's strings, and writes the JSON data (animations and characters to `inv-player`, vehicles to `inv-ambience`) and the Markdown references. Rerun it after an M2O update: the catalogs can change.
