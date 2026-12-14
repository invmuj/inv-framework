const RES = "inv-world";
const PERMISSION = "staff.world";
const TICK_MS = 10000;
const DEFAULT_TIME_SCALE = 8;
const WEATHER_CHANGE_MINUTES = 30;
// "freeride" = the base summer templates the client seeds itself with; "rtr" = Joe's Adventures per-slot templates (unverified in game).
const TEMPLATE_SET = "freeride";

const core = Exports.get("inv-core", "core");

// Summer weather templates from the game's archive. "rtr" uses the Joe's Adventures free-ride set, one template per part
// of the day; "freeride" uses the three base free-ride templates.
const SLOTS = [
    { slot: "night", from: 22, to: 4 },
    { slot: "early_morn", from: 5, to: 6 },
    { slot: "morning", from: 7, to: 10 },
    { slot: "noon", from: 11, to: 13 },
    { slot: "afternoon", from: 14, to: 15 },
    { slot: "late_afternoon", from: 16, to: 17 },
    { slot: "evening", from: 18, to: 19 },
    { slot: "late_even", from: 20, to: 21 },
];

function rtr(kind, earlyMorn) {
    const base = `DT_RTR${kind}_day_`;
    return {
        night: `${base}night`,
        early_morn: `${base}${earlyMorn}`,
        morning: `${base}morning`,
        noon: `${base}noon`,
        afternoon: `${base}afternoon`,
        late_afternoon: `${base}late_afternoon`,
        evening: `${base}evening`,
        late_even: `${base}late_even`,
    };
}

function freeride(day, night = "DTFreerideNight") {
    return Object.fromEntries(SLOTS.map(({ slot }) => [slot, slot === "night" || slot === "late_even" ? night : day]));
}

// The map's season comes from server.json (mod.season); its skies only work on the matching map.
const SEASON = (() => {
    try {
        return World.getSeason() === "winter" ? "winter" : "summer";
    } catch (err) {
        return "summer";
    }
})();

const SUMMER_CONDITIONS = {
    clear: { label: "clear skies", rain: -1, templates: { rtr: rtr("clear", "early_morn1"), freeride: freeride("DTFreeRideDay") } },
    foggy: { label: "fog off the bay", rain: -1, templates: { rtr: rtr("foggy", "early_morn1"), freeride: freeride("DTFreeRideDay") } },
    rainy: { label: "rain", rain: -1, templates: { rtr: rtr("rainy", "early_morn"), freeride: freeride("DTFreeRideDayRain") } },
    storm: { label: "a summer storm", rain: 100, templates: { rtr: rtr("rainy", "early_morn"), freeride: freeride("DTFreeRideDayRain") } },
};

// Winter skies from the game's archive. The free-ride set only: the RTR set is summer-only.
const WINTER_CONDITIONS = {
    clear: { label: "a cold, clear day", rain: -1, templates: { freeride: freeride("DTFreeRideDayWinter", "DTFreeRideNightSnow") } },
    foggy: { label: "grey skies over the bay", rain: -1, templates: { freeride: freeride("DTFreeRideDayWinter", "DTFreeRideNightSnow") } },
    snow: { label: "snow", rain: -1, templates: { freeride: freeride("DTFreeRideDaySnow", "DTFreeRideNightSnow") } },
    blizzard: { label: "a blizzard off the bay", rain: -1, templates: { freeride: freeride("DTFreeRideDaySnow", "DTFreeRideNightSnow") } },
};

const WINTER_TRANSITIONS = {
    clear: { clear: 60, foggy: 10, snow: 25, blizzard: 5 },
    foggy: { clear: 40, foggy: 30, snow: 25, blizzard: 5 },
    snow: { clear: 25, foggy: 5, snow: 55, blizzard: 15 },
    blizzard: { clear: 5, foggy: 0, snow: 70, blizzard: 25 },
};

// Next-condition weights. Summer in Empire Bay: mostly clear, morning fog off the water, the odd storm.
const SUMMER_TRANSITIONS = {
    clear: { clear: 78, foggy: 8, rainy: 12, storm: 2 },
    foggy: { clear: 60, foggy: 30, rainy: 10, storm: 0 },
    rainy: { clear: 40, foggy: 10, rainy: 40, storm: 10 },
    storm: { clear: 10, foggy: 0, rainy: 70, storm: 20 },
};
const CONDITIONS = SEASON === "winter" ? WINTER_CONDITIONS : SUMMER_CONDITIONS;
const TRANSITIONS = SEASON === "winter" ? WINTER_TRANSITIONS : SUMMER_TRANSITIONS;

const MORNING_FOG_HOURS = [5, 9];
const MORNING_FOG_MULTIPLIER = 3;

const state = {
    condition: "clear",
    timeScale: DEFAULT_TIME_SCALE,
    timeFrozen: false,
    weatherFrozen: false,
    blackout: false,
};
let appliedTemplate = null;
let nextWeatherAt = 0;
let tickTimer = null;

function slotOf(hour) {
    for (const { slot, from, to } of SLOTS) {
        if (from <= to ? hour >= from && hour <= to : hour >= from || hour <= to) return slot;
    }
    return "noon";
}

function templateFor(condition, hour) {
    const set = CONDITIONS[condition].templates[TEMPLATE_SET] || CONDITIONS[condition].templates.rtr || CONDITIONS[condition].templates.freeride;
    return set[slotOf(hour)];
}

function applyWeather(force = false) {
    const { hour } = World.getTime();
    const template = templateFor(state.condition, hour);
    if (!force && template === appliedTemplate) return;
    World.setWeather(template);
    World.setRainIntensity(CONDITIONS[state.condition].rain);
    appliedTemplate = template;
}

function applyClock() {
    World.setTimeScale(state.timeFrozen ? 0 : state.timeScale);
}

function pickNext(current, hour) {
    const weights = { ...TRANSITIONS[current] };
    if (hour >= MORNING_FOG_HOURS[0] && hour <= MORNING_FOG_HOURS[1]) weights.foggy *= MORNING_FOG_MULTIPLIER;
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    let roll = Math.random() * total;
    for (const [condition, weight] of Object.entries(weights)) {
        roll -= weight;
        if (roll < 0) return condition;
    }
    return current;
}

function scheduleNextWeather() {
    nextWeatherAt = Date.now() + WEATHER_CHANGE_MINUTES * 60000;
}

function setCondition(condition, actor) {
    if (!CONDITIONS[condition]) throw new Error(`unknown weather '${condition}'`);
    const before = state.condition;
    state.condition = condition;
    scheduleNextWeather();
    applyWeather(true);
    if (before !== condition) {
        Events.emit("inv-world:weatherChanged", condition, before);
        core.log(RES, `weather ${before} -> ${condition}${actor ? " by " + actor : ""}`);
    }
}

function tick() {
    if (!state.weatherFrozen && Date.now() >= nextWeatherAt) {
        setCondition(pickNext(state.condition, World.getTime().hour));
        return;
    }
    applyWeather();
}

// The engine keeps its weather and clock across a resource restart; pick them up so a hot reload doesn't jump the sky.
// A full server restart starts fresh: the engine syncs whatever we set to every client, so nothing needs saving.
function adoptEngineState() {
    try {
        const template = World.getWeather();
        const rain = World.getRainIntensity();
        const scale = World.getTimeScale();
        // Only a sky inv-world set itself means a hot reload; anything else is a cold start and keeps our defaults.
        for (const [name, condition] of Object.entries(CONDITIONS)) {
            const templates = Object.values(condition.templates).flatMap((set) => Object.values(set));
            if (!templates.includes(template)) continue;
            state.condition = name === "rainy" && rain >= 1 ? "storm" : name;
            appliedTemplate = template;
            if (Number.isFinite(scale) && scale > 0) state.timeScale = scale;
            if (scale === 0) state.timeFrozen = true;
            return;
        }
    } catch (err) {
        core.log(RES, `engine state not readable, starting fresh: ${err.message}`, "warn");
    }
}

function clock() {
    const { hour, minute } = World.getTime();
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// --- Places --------------------------------------------------------------------------------------

const places = new Map();
const placesByPoint = new Map();
let placeSeq = 0;

function destroyQuietly(handle) {
    if (!handle) return;
    try {
        handle.destroy();
    } catch (err) {
        core.log(RES, `destroy failed: ${err.message}`, "warn");
    }
}

function createPlace(resource, options) {
    const { position, radius = 1.5, textId = 0, virtualWorld = 0 } = options;
    const id = ++placeSeq;
    const place = { id, resource, options, point: null, label: null, blip: null, marker: null };
    if (options.onUse) {
        place.point = ActionPoint.create(position.x, position.y, position.z, radius, textId, virtualWorld);
        placesByPoint.set(place.point.id, place);
    }
    if (options.label) {
        place.label = TextLabel.create(position.x, position.y, position.z + (options.label.height || 1), options.label.text, options.label.fontSize || 16, options.label.drawDistance || 20, virtualWorld);
    }
    if (options.blip) {
        place.blip = Blip.create(position.x, position.y, position.z, options.blip.library, options.blip.id, options.blip.color, virtualWorld);
    }
    if (options.marker) {
        place.marker = Marker.create(position.x, position.y, position.z, options.marker.model, virtualWorld);
        if (options.marker.scale) place.marker.setScale(options.marker.scale);
    }
    places.set(id, place);
    return {
        id,
        setLabel(text) {
            if (place.label) place.label.setText(text);
        },
        destroy() {
            destroyPlace(id);
        },
    };
}

function destroyPlace(id) {
    const place = places.get(id);
    if (!place) return;
    places.delete(id);
    if (place.point) placesByPoint.delete(place.point.id);
    for (const handle of [place.point, place.label, place.blip, place.marker]) destroyQuietly(handle);
}

Events.on("actionPointHit", (actionPoint, player) => {
    const place = placesByPoint.get(actionPoint.id);
    if (!place) return;
    if (place.options.canUse && !place.options.canUse(player)) return;
    Promise.resolve()
        .then(() => place.options.onUse(player))
        .catch((err) => core.log(place.resource, `place ${place.id} use failed: ${err.stack || err.message}`, "error"));
});

// --- Commands ------------------------------------------------------------------------------------

function registerCommands() {
    const conditionNames = Object.keys(CONDITIONS);

    core.registerCommand(RES, "weather", {
        permission: PERMISSION,
        help: `Show or set the weather (${conditionNames.join(", ")})`,
        args: [{ name: "condition", type: "string", optional: true, choices: conditionNames }],
        handler(player, { condition }) {
            if (!condition) {
                const minutes = Math.max(0, Math.round((nextWeatherAt - Date.now()) / 60000));
                core.reply(player, `${state.condition} (${appliedTemplate}), ${clock()}, ${state.weatherFrozen ? "weather frozen" : `next change in ~${minutes} min`}${state.timeFrozen ? ", clock frozen" : `, time x${state.timeScale}`}${state.blackout ? ", blackout" : ""}`);
                core.reply(player, `Engine: template ${World.getWeather()}, rain ${World.getRainIntensity()}, scale ${World.getTimeScale()}, season ${World.getSeason()}`);
                return;
            }
            state.weatherFrozen = false;
            setCondition(condition, core.getSession(player).name);
            core.reply(player, `Weather set to ${condition}.`);
        },
    });

    core.registerCommand(RES, "sky", {
        permission: PERMISSION,
        help: "Test a weather template by name (stops weather changes; /weather <condition> resumes)",
        args: [
            { name: "template", type: "string" },
            { name: "rain", type: "int", optional: true },
        ],
        handler(player, { template, rain }) {
            state.weatherFrozen = true;
            World.setWeather(template);
            World.setRainIntensity(rain === undefined ? -1 : Math.max(-1, Math.min(100, rain)));
            appliedTemplate = template;
            core.reply(player, `Sky set to ${template}${rain === undefined ? "" : `, rain ${rain}`}. Weather changes paused.`);
        },
    });

    core.registerCommand(RES, "time", {
        permission: PERMISSION,
        help: "Set the clock",
        args: [
            { name: "hour", type: "int" },
            { name: "minute", type: "int", optional: true },
        ],
        handler(player, { hour, minute = 0 }) {
            if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
                core.reply(player, "Hour 0-23, minute 0-59.");
                return;
            }
            World.setTime(hour, minute);
            applyWeather();
            core.reply(player, `Clock set to ${clock()}.`);
        },
    });

    for (const [name, hour] of [
        ["morning", 9],
        ["noon", 12],
        ["evening", 18],
        ["night", 23],
    ]) {
        core.registerCommand(RES, name, {
            permission: PERMISSION,
            help: `Set the clock to ${String(hour).padStart(2, "0")}:00`,
            handler(player) {
                World.setTime(hour, 0);
                applyWeather();
                core.reply(player, `Clock set to ${clock()}.`);
            },
        });
    }

    core.registerCommand(RES, "freezetime", {
        permission: PERMISSION,
        help: "Stop or restart the clock",
        handler(player) {
            state.timeFrozen = !state.timeFrozen;
            applyClock();
            core.reply(player, state.timeFrozen ? `Clock frozen at ${clock()}.` : "Clock running.");
        },
    });

    core.registerCommand(RES, "freezeweather", {
        permission: PERMISSION,
        help: "Stop or restart weather changes",
        handler(player) {
            state.weatherFrozen = !state.weatherFrozen;
            if (!state.weatherFrozen) scheduleNextWeather();
            core.reply(player, state.weatherFrozen ? `Weather frozen on ${state.condition}.` : "Weather changes again.");
        },
    });

    core.registerCommand(RES, "timescale", {
        permission: PERMISSION,
        help: "Game seconds per real second (8 = a 3-hour day)",
        args: [{ name: "scale", type: "number" }],
        handler(player, { scale }) {
            if (scale <= 0 || scale > 120) {
                core.reply(player, "Scale must be above 0 and at most 120. Use /freezetime to stop the clock.");
                return;
            }
            state.timeScale = scale;
            applyClock();
            core.reply(player, `Time runs x${scale}: a game day takes ${(24 / scale).toFixed(1)} real hours.`);
        },
    });

    core.registerCommand(RES, "blackout", {
        permission: PERMISSION,
        help: "Toggle a city-wide blackout",
        handler(player) {
            state.blackout = !state.blackout;
            World.setBlackout(state.blackout);
            core.reply(player, state.blackout ? "The lights are out across Empire Bay." : "Power restored.");
        },
    });
}

const world = {
    conditions: Object.keys(CONDITIONS),
    getState() {
        return { ...state, template: appliedTemplate, clock: clock() };
    },
    describeWeather() {
        return CONDITIONS[state.condition].label;
    },
    setCondition,
    place: createPlace,
};

Exports.register("world", world);

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    registerCommands();
    core.ready()
        .then(() => {
            adoptEngineState();
            applyClock();
            World.setBlackout(state.blackout);
            scheduleNextWeather();
            applyWeather(true);
            tickTimer = setInterval(tick, TICK_MS);
            core.log(RES, `ready: ${SEASON} map, ${state.condition}, ${clock()}, time x${state.timeScale}${state.timeFrozen ? " (frozen)" : ""}`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) {
        if (tickTimer) clearInterval(tickTimer);
        for (const id of [...places.keys()]) destroyPlace(id);
        return;
    }
    for (const place of [...places.values()]) {
        if (place.resource === resourceName) destroyPlace(place.id);
    }
});
