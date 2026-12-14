import json, re, os, sys, collections
anims = json.load(open(sys.argv[1]))
strings = open(sys.argv[2], encoding='utf-8', errors='replace').read().split('\n')
playerdir, outdir, docdir, gamesds = sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6]
for d in (playerdir, outdir, docdir): os.makedirs(d, exist_ok=True)

def where(sources):
    tiers = []
    for s in sources:
        p = s.replace('\\', '/')
        if 'dlcs/' in p: tiers.append((4, 'dlc'))
        elif '/basic_anim/' in p: tiers.append((0, 'always'))
        elif 'anims_city_leto' in p: tiers.append((0, 'always'))
        elif 'anims_city_zima' in p: tiers.append((5, 'winter'))
        elif 'anims_prison' in p: tiers.append((2, 'prison'))
        elif '/shops/' in p: tiers.append((1, 'shop:' + os.path.basename(p)[:-4]))
        elif '/city/' in p: tiers.append((1, 'place:' + os.path.basename(p)[:-4]))
        else: tiers.append((3, 'story'))
    best = min(t[0] for t in tiers)
    return sorted({t[1] for t in tiers if t[0] == best})

CATEGORIES = [
    ("smoking", "Smoking", r"smok|cigar|cigaret|lighter|match"),
    ("drinking", "Drinking", r"drink|beer|wine|snifter|bottle|glass|cup|coffee|whisk"),
    ("eating", "Eating", r"(^|_)eat|food|hotdog|burger|sandwich|fastfood|ham(_|$)"),
    ("phone_paper", "Phone, reading & writing", r"phone|tele(_|$)|write|writing|(^|_)pen(_|$)|news|read|account|book"),
    ("sitting", "Sitting", r"chair|(^|_)sit|bench|sofa|armchair|desk|stool"),
    ("bar_shop", "Bar, diner & shops", r"barman|barguest|(^|_)bar(_|$)|guest|customer|waitress|shop|browse|order|(^|_)pay|money|service|pult|cashier|seller|vendor"),
    ("work", "Work & cleaning", r"clean|wash|laundry|worker|shovel|bucket|basket|broom|sweep|wiper|detergent|stain|carry|(^|_)box|(^|_)del\d*(_|$)|cutting|hook|wagon|butcher|motor|wheel|mechanic|repair|hammer|saw|dock|load|crate|sack"),
    ("guards_police", "Guards & police", r"guard|warder|police|(^|_)cop|chief|flashlight|baton|arrest|handcuff|patrol"),
    ("gangsters", "Gangsters & muscle", r"gangster|(^|_)gang|greas|extortion|threat|bribe|mugging|pistol|shotgun|thommy|rifle|(^|_)gun|aim|shoot|beating|(^|_)hit|attack|fist|knife|chopper|punch"),
    ("talking", "Talking & gestures", r"gest|talk|dialog|greet|listen|yap|shout|answer|(^|_)yes|(^|_)no(_|$)|know|think|explan|wave|point|argue|laugh|couple"),
    ("leaning_waiting", "Leaning, standing & waiting", r"lean|wall|fence|rail|wait|stand|idle|root|bored|balcony|window_look|(^|_)look"),
    ("homeless_drunk", "Homeless & drunks", r"homeles|drunk|(^|_)bum|sleep|cough|puke|beggar"),
    ("fun_exercise", "Exercise, games & music", r"pushup|strech|stretch|kungfu|fighter|dance|(^|_)fun|cards|music|piano|guitar|dice|pool|billiard|exercise"),
    ("prison", "Prison", r"prison|(^|_)pris|cell|court|penalty|shower"),
    ("reactions", "Reactions & panic", r"panic|react|handsup|dontshoot|scare|nervous|cover|crawl|escape|(^|_)run|jump|flee|surrender|hands_up"),
    ("injured_dead", "Injured & dead", r"death|dead|corpse|injur|wound|(^|_)die|dying|blood"),
    ("doors", "Doors, windows & stairs", r"door|window|knock|unlock|(^|_)key|gate|enter|stairs|lift|ladder"),
    ("story", "Story characters", r"vito|joe|henry|eddie|tony|derek|marty|marco|steve|pepe|eric|angelo|tommy|(^|_)leo|clemente|falcone|vinci|luca|bruno|harry|giuseppe|frank|carlo"),
]
EXCLUDE = re.compile(r"naked|bitch|kurvick|sex|pissing|toilet|cathouse", re.I)
PARTS = {"in", "out", "stat", "loop", "look", "potter", "fastout", "start", "end", "idle", "smoke", "a", "b", "c", "d", "e", "f", "g"}

def categorize(name):
    n = name.lower()[3:]
    for cid, _, rx in CATEGORIES:
        if re.search(rx, n): return cid
    return "other"

def scene_of(name):
    tokens = name.split('_')
    if len(tokens) > 3 and tokens[-1].lower() in PARTS: return '_'.join(tokens[:-1]), tokens[-1].lower()
    return name, ""

scenes = collections.OrderedDict()
excluded = 0
for clip in sorted(anims, key=str.lower):
    if not re.match(r'(?i)^sc_', clip): continue
    srcs = anims[clip]
    if EXCLUDE.search(clip) or any('cathouse' in s for s in srcs): excluded += 1; continue
    w = where(srcs)
    stem, part = scene_of(clip)
    key = stem.lower()
    sc = scenes.setdefault(key, {"scene": stem, "category": categorize(stem), "clips": []})
    sc["clips"].append({"clip": clip, "part": part, "where": w})

order = {c[0]: i for i, c in enumerate(CATEGORIES)}; order["other"] = len(CATEGORIES)
labels = {c[0]: c[1] for c in CATEGORIES}; labels["other"] = "Other"
cats = collections.OrderedDict((c, {"id": c, "label": labels[c], "scenes": []}) for c in sorted(order, key=order.get))
for sc in scenes.values():
    rank = min({'always': 0}.get(w, 1 if w.startswith(('shop:', 'place:')) else 2 if w == 'prison' else 3) for c in sc["clips"] for w in c["where"])
    sc["rank"] = rank
    cats[sc["category"]]["scenes"].append(sc)
for c in cats.values(): c["scenes"].sort(key=lambda s: (s["rank"], s["scene"].lower()))

# walk styles from the M2O anim-style registry (category "common")
i0 = strings.index('Injury'); walk = []
for s in strings[i0:i0 + 80]:
    if s == 'WalkTalking': walk.append(s); break
    walk.append(s)

json.dump({"source": "Mafia II Classic sds archives (Animation2 resources) + M2O 1.8.2 anim-style registry",
           "categories": [c for c in cats.values() if c["scenes"]], "walkStyles": walk},
          open(os.path.join(playerdir, 'animations.json'), 'w'), indent=1)

# characters: flat catalog in the order the M2O build lists them
FOLDERS = ['player', 'hchar', 'traffic', 'police_char', 'script']
sds_names = {f: {x[:-4] for x in os.listdir(os.path.join(gamesds, f))} for f in FOLDERS}
i = strings.index('/sds/player/'); end = strings.index('/sds/city_crash/')
chars = []; folder = None; current = None
for s in strings[i:end]:
    if s.startswith('/sds/'): folder = s.strip('/').split('/')[1]; current = None; continue
    is_sds = s in sds_names.get(folder, set()) or (s.islower() and not s.isupper())
    if is_sds:
        current = s; chars.append({"folder": folder, "sds": s, "model": s})
    else:
        if chars and chars[-1]["sds"] == current and chars[-1]["model"] == current: chars[-1]["model"] = s
        else: chars.append({"folder": folder, "sds": current, "model": s})

def char_cat(c):
    s, f = c["sds"].lower(), c["folder"]
    if f == 'player' or s.startswith(('vit', 'joe', 'rtr')) and f in ('player', 'police_char', 'script'): return ("player", "Vito, Joe & Jimmy outfits")
    if f == 'hchar': return ("story", "Story characters")
    if 'pol' in s or s in ('m14_sqmnf_cop1', 'm14_sqmnf_cop2'): return ("police", "Police")
    if re.match(r'citga\d+v', s): return ("vinci", "Vinci family gangsters")
    if re.match(r'citga\d+f', s): return ("falcone", "Falcone family gangsters")
    if re.match(r'citga\d+c', s): return ("clemente", "Clemente family gangsters")
    if s.startswith(('citga', 'cirga', 'cinfge')): return ("gangsters", "Other gangsters")
    if s.startswith(('ccin', 'm14china')): return ("chinese", "Chinatown")
    if s.startswith('cir'): return ("irish", "Irish")
    if s.startswith('cit'): return ("italian", "Italian civilians")
    if s.startswith('csic'): return ("sicilian", "Sicilians (old country)")
    if s.startswith('ccer'): return ("black", "Black civilians")
    if s.startswith('cmes'): return ("citizens", "Citizens")
    if s.startswith(('cdel', 'chudrz', 'cpump', 'cmot', 'driver', 'cbarma', 'm14barman')): return ("workers", "Workers, barmen & drivers")
    if s.startswith(('cguard', 'chlid', 'cdete')): return ("guards", "Guards & detectives")
    if s.startswith(('cvez', 'cpr')) and not s.startswith('cpros'): return ("prisoners", "Prisoners")
    if s.startswith(('cpros', 'm03_prostitute', 'm03_pimp')): return ("nightlife", "Nightlife")
    if s.startswith(('csomra', 'cfetak', 'm09cfetak')): return ("homeless", "Homeless & junkies")
    if f == 'script': return ("script", "Mission characters")
    return ("other", "Other")

EXC_CHAR = re.compile(r'naked|CPROS6N|mrtvl|bitchnak|texture|particle|maps', re.I)
for idx, c in enumerate(chars):
    c["index"] = idx; c["category"], c["categoryLabel"] = char_cat(c)
    c["hidden"] = bool(EXC_CHAR.search(c["sds"] or '') or EXC_CHAR.search(c["model"]))
json.dump({"note": "index = flat character catalog index for Npc.create; derived from the M2O 1.8.2 build's catalog string order. Verify in game with the live preview.",
           "characters": chars}, open(os.path.join(playerdir, 'characters.json'), 'w'), indent=1)

# vehicles
i = strings.index('/sds/cars/'); cars = strings[i + 1:strings.index('/sds/player/')]
if 'jeep' not in cars: cars.insert(cars.index('jeep_civil'), 'jeep')
def car_cat(n):
    if n.endswith('_p') or n.endswith('_p_pha') or 'police' in n: return "Police"
    if 'taxi' in n: return "Taxis"
    if re.search(r'military|jeep$|gai_|sicily', n): return "Military"
    if re.search(r'truck|panel|pickup|milk|fueltank|fuel_tank|hank|trailer|armoured|hearse', n): return "Trucks, vans & work"
    if 'bus' in n or 'prison' in n: return "Buses"
    if n.startswith('hot_rod'): return "Hot rods"
    if n in ('chaffeque', 'elysium', 'roller', 'trautenberg_grande', 'delizia_grandeamerica', 'waybar') or 'deka' in n or 'nobrakes' in n: return "DLC extras"
    if n.endswith('_pha') or n in ('smith_stingray_pha',): return "1950s cars"
    if 'destr' in n: return "Wrecks"
    return "1940s cars"
vehicles = [{"index": k, "name": n, "label": n.replace('_pha', '').replace('_', ' ').title(), "category": car_cat(n)} for k, n in enumerate(cars)]
json.dump({"note": "index = stock car catalog index for Vehicle.spawn (62 stock cars). 'jeep' is inferred; verify in game.", "vehicles": vehicles},
          open(os.path.join(outdir, 'vehicles.json'), 'w'), indent=1)

# docs
with open(os.path.join(docdir, 'animations.md'), 'w') as f:
    total = sum(len(s["clips"]) for c in cats.values() for s in c["scenes"])
    f.write("# Animations\n\nGenerated by `tools/ambience/build-lists.py` from the game's archives. ")
    f.write(f"{total} scene clips (`sc_*`) in {len(scenes)} scenes; {len(anims)} clips in the game overall (full list: `animations-all.txt`).\n\n")
    f.write("**Where** says which archive holds the clip. A clip only plays when that archive is loaded on the client:\n\n")
    f.write("| Where | Meaning |\n|---|---|\n| `always` | basic or summer city animations: loaded everywhere in free ride |\n| `place:<x>` | a city interior or area (loaded near it) |\n| `shop:<x>` | a shop interior (loaded inside it) |\n| `prison` | prison archive |\n| `story` | mission scripts or cutscenes: probably not loaded in M2O |\n| `dlc` / `winter` | DLC archives / winter map only |\n\n")
    f.write("Parts: `in` → `stat`/`loop` (hold) → `out`. Play with `player.playAnim(clip, loop)`; NPCs can't play clips in M2O 1.8.2.\n\n")
    f.write("Walk styles (`setAnimStyle(\"common\", name)`): " + ", ".join(f"`{w}`" for w in walk) + "\n\n")
    for c in cats.values():
        if not c["scenes"]: continue
        f.write(f"## {c['label']}\n\n| Scene | Clips | Where |\n|---|---|---|\n")
        for s in c["scenes"]:
            ws = sorted({w for cl in s["clips"] for w in cl["where"]})
            f.write(f"| {s['scene']} | {' '.join('`'+cl['clip']+'`' for cl in s['clips'])} | {', '.join(ws)} |\n")
        f.write("\n")
with open(os.path.join(docdir, 'animations-all.txt'), 'w') as f:
    for clip in sorted(anims, key=str.lower): f.write(f"{clip}\t{','.join(anims[clip])}\n")
with open(os.path.join(docdir, 'characters.md'), 'w') as f:
    f.write("# Characters (NPC models)\n\nIndex = `Npc.create` model. Derived from the M2O 1.8.2 catalog order; names are the game's file names. Check the look in game (the `/ambience` editor previews live).\n\n")
    groups = collections.OrderedDict()
    for c in chars:
        if not c["hidden"]: groups.setdefault(c["categoryLabel"], []).append(c)
    for g, items in groups.items():
        f.write(f"## {g}\n\n" + ", ".join(f"`{c['index']}` {c['model']}" for c in items) + "\n\n")
with open(os.path.join(docdir, 'vehicles.md'), 'w') as f:
    f.write("# Vehicles\n\nIndex = `Vehicle.spawn` model.\n\n")
    groups = collections.OrderedDict()
    for v in vehicles: groups.setdefault(v["category"], []).append(v)
    for g, items in groups.items():
        f.write(f"## {g}\n\n" + ", ".join(f"`{v['index']}` {v['label']}" for v in items) + "\n\n")
print("scenes", len(scenes), "excluded", excluded, "chars", len(chars), "cars", len(cars), "walk", len(walk))
print({c['label']: (len(c['scenes']), sum(len(s['clips']) for s in c['scenes'])) for c in cats.values()})
print(collections.Counter(c['categoryLabel'] for c in chars))
