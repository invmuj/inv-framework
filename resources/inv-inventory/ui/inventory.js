// Inventory page. Shows what the server sends and turns keys and clicks into requests; the server decides.
(() => {
  "use strict";

  const config = { sounds: true, volume: 1, kicker: "Empire Bay · 1951" };
  const sides = { pocket: null, other: null };
  const selected = { pocket: null, other: null };
  const amounts = {};
  let active = "pocket";
  let firstRender = true;

  const send = (name, payload) => {
    if (typeof callEvent === "function") callEvent(name, payload === undefined ? null : JSON.stringify(payload));
  };
  const request = (action, args) => send("inv:action", { action, args });

  // Typewriter sounds, as in inv-menu.
  const Sfx = (() => {
    let ctx = null;
    const ac = () => ctx || (ctx = new (window.AudioContext || window.webkitAudioContext)());
    function strike({ freq = 2400, dur = 0.03, gain = 0.1, thump = 0 } = {}) {
      if (!config.sounds) return;
      try {
        const a = ac();
        const t = a.currentTime;
        const len = Math.floor(a.sampleRate * dur);
        const buf = a.createBuffer(1, len, a.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
        const src = a.createBufferSource();
        src.buffer = buf;
        const bp = a.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = freq;
        bp.Q.value = 1.3;
        const g = a.createGain();
        g.gain.value = gain * config.volume;
        src.connect(bp).connect(g).connect(a.destination);
        src.start(t);
        if (thump) {
          const o = a.createOscillator();
          const og = a.createGain();
          o.frequency.setValueAtTime(150, t);
          o.frequency.exponentialRampToValueAtTime(55, t + 0.08);
          og.gain.setValueAtTime(thump * config.volume, t);
          og.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
          o.connect(og).connect(a.destination);
          o.start(t);
          o.stop(t + 0.1);
        }
      } catch (_) { /* audio unavailable */ }
    }
    function bell(gain = 0.035) {
      if (!config.sounds) return;
      try {
        const a = ac();
        const t = a.currentTime;
        [2093, 4186].forEach((f, i) => {
          const o = a.createOscillator();
          const g = a.createGain();
          o.type = "sine";
          o.frequency.value = f;
          g.gain.setValueAtTime((i ? gain * 0.3 : gain) * config.volume, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
          o.connect(g).connect(a.destination);
          o.start(t);
          o.stop(t + 0.72);
        });
      } catch (_) { /* audio unavailable */ }
    }
    return {
      open: () => bell(),
      move: () => strike({ freq: 3300, dur: 0.022, gain: 0.07 }),
      adjust: () => strike({ freq: 2200, dur: 0.028, gain: 0.08 }),
      submit: () => {
        strike({ freq: 1700, dur: 0.055, gain: 0.16, thump: 0.22 });
        setTimeout(() => strike({ freq: 4200, dur: 0.018, gain: 0.04 }), 65);
      },
      back: () => strike({ freq: 950, dur: 0.05, gain: 0.11, thump: 0.08 }),
      denied: () => strike({ freq: 600, dur: 0.06, gain: 0.08 }),
    };
  })();

  const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const kilos = (grams) => (grams / 1000).toFixed(1);
  const weightText = (grams) => (grams < 1000 ? `${grams} g` : `${kilos(grams)} kg`);
  const pad2 = (n) => String(n).padStart(2, "0");

  const items = (side) => (sides[side] ? sides[side].items : []);
  const indexOf = (side) => {
    const list = items(side);
    const i = list.findIndex((e) => e.item === selected[side]);
    return i >= 0 ? i : list.length ? 0 : -1;
  };
  const current = (side) => items(side)[indexOf(side)];
  const amountOf = (entry) => Math.min(entry.count, Math.max(1, amounts[entry.item] || 1));

  function actionsFor(side, entry) {
    if (!entry) return [];
    if (side === "other") return [["Enter", "Take", "take"]];
    const list = [];
    if (entry.usable) list.push(["Enter", "Use", "use"]);
    if (sides.other) list.push([entry.usable ? "P" : "Enter", "Put away", "put"]);
    list.push(["G", "Give", "give"], ["D", "Drop", "drop"]);
    return list;
  }

  function shell(card, side) {
    card.innerHTML = `
      <div class="m2-card">
        <span class="m2-corner tl"></span><span class="m2-corner tr"></span>
        <span class="m2-corner bl"></span><span class="m2-corner br"></span>
        <header class="m2-header">
          <div class="m2-kicker"></div>
          <h1 class="m2-title"></h1>
          <div class="m2-rule"><i></i></div>
        </header>
        <div class="inv-gauge"><span class="inv-gauge-text"></span><div class="inv-gauge-bar"><div class="inv-gauge-fill"></div></div></div>
        <div class="m2-list-wrap"><ul class="m2-list"></ul></div>
        <div class="m2-desc"></div>
        <footer class="m2-footer">
          <div class="m2-keys"></div>
          <div class="m2-count"></div>
        </footer>
      </div>`;
    card.querySelector(".m2-kicker").textContent = side === "pocket" ? config.kicker : "Within reach";
    const list = card.querySelector(".m2-list");
    list.addEventListener("mousemove", (ev) => {
      const li = ev.target.closest(".m2-item");
      if (!li) return;
      if (active !== side) setActive(side);
      select(side, li.dataset.item);
    });
    list.addEventListener("click", (ev) => {
      const arrow = ev.target.closest(".m2-arrow");
      if (arrow) return adjust(side, +arrow.dataset.dir);
      if (ev.target.closest(".m2-item.is-selected")) primary(side);
    });
    list.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      if (active !== side) setActive(side);
      move(side, ev.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    card.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      close();
    });
    card.querySelector(".m2-desc").addEventListener("click", (ev) => {
      const action = ev.target.closest(".inv-action");
      if (action) perform(side, action.dataset.action);
    });
  }

  function renderSide(side) {
    const card = document.querySelector(`.inv-card[data-side="${side}"]`);
    const data = sides[side];
    card.hidden = !data;
    if (!data) return;
    if (!card.firstElementChild) shell(card, side);
    card.classList.toggle("is-idle", active !== side);
    card.querySelector(".m2-title").textContent = data.label;

    const ratio = data.maxWeight ? Math.min(1, data.weight / data.maxWeight) : 0;
    card.querySelector(".inv-gauge-text").textContent =
      `${kilos(data.weight)}${data.maxWeight ? " / " + kilos(data.maxWeight) : ""} kg · ${pad2(data.items.length)}/${pad2(data.slots)}`;
    const fill = card.querySelector(".inv-gauge-fill");
    fill.style.width = `${Math.round(ratio * 100)}%`;
    fill.classList.toggle("is-full", ratio >= 0.95 || data.items.length >= data.slots);
    card.querySelector(".inv-gauge-bar").style.visibility = data.maxWeight ? "visible" : "hidden";

    const list = card.querySelector(".m2-list");
    const idx = indexOf(side);
    if (idx >= 0) selected[side] = data.items[idx].item;
    list.replaceChildren(...(data.items.length ? data.items.map((entry, i) => row(side, entry, i === idx)) : [emptyRow(side)]));
    scrollIntoView(card, list);

    const entry = current(side);
    const desc = card.querySelector(".m2-desc");
    desc.innerHTML = entry
      ? `<div class="inv-actions">${actionsFor(side, entry).map(([key, label, action]) => `<span class="inv-action" data-action="${action}"><span class="m2-cap">${key}</span>${label}</span>`).join("")}</div>`
      : "";
    card.querySelector(".m2-keys").innerHTML = [["↑↓", "Choose"], ["←→", "Amount"], ["Tab", "Switch"], ["⌫", "Close"]]
      .filter(([key]) => key !== "Tab" || sides.other)
      .map(([key, label]) => `<span class="m2-key"><span class="m2-cap">${key}</span>${label}</span>`)
      .join("");
    card.querySelector(".m2-count").textContent = data.items.length ? `No. ${pad2(idx + 1)} / ${pad2(data.items.length)}` : "";
  }

  function row(side, entry, isSelected) {
    const li = document.createElement("li");
    li.className = "m2-item" + (isSelected ? " is-selected" : "");
    li.dataset.item = entry.item;
    let right;
    if (isSelected && entry.count > 1) {
      const n = amountOf(entry);
      right = `<span class="m2-slider"><span class="m2-arrow left${n <= 1 ? " is-off" : ""}" data-dir="-1"></span><span class="m2-slider-value">${n} of ${entry.count}</span><span class="m2-arrow right${n >= entry.count ? " is-off" : ""}" data-dir="1"></span></span>`;
    } else {
      right = `<span class="inv-count">x${entry.count}</span>`;
    }
    li.innerHTML = `<span class="m2-label">${esc(entry.label)}</span>${right}<span class="inv-weight">${weightText(entry.weight * entry.count)}</span>`;
    return li;
  }

  function emptyRow(side) {
    const div = document.createElement("div");
    div.className = "inv-empty";
    div.textContent = side === "pocket" ? "Your pockets are empty." : "Nothing here.";
    return div;
  }

  function scrollIntoView(card, list) {
    const sel = list.querySelector(".is-selected");
    if (sel) {
      if (sel.offsetTop - 4 < list.scrollTop) list.scrollTop = sel.offsetTop - 4;
      else if (sel.offsetTop + sel.offsetHeight + 4 > list.scrollTop + list.clientHeight) list.scrollTop = sel.offsetTop + sel.offsetHeight + 4 - list.clientHeight;
    }
    const wrap = card.querySelector(".m2-list-wrap");
    wrap.classList.toggle("more-up", list.scrollTop > 1);
    wrap.classList.toggle("more-down", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  }

  function render() {
    renderSide("pocket");
    renderSide("other");
  }

  function setActive(side) {
    if (!sides[side] || active === side) return;
    active = side;
    render();
  }

  function select(side, item) {
    if (selected[side] === item) return;
    selected[side] = item;
    Sfx.move();
    renderSide(side);
  }

  function move(side, dir) {
    const list = items(side);
    if (!list.length) return;
    const i = (indexOf(side) + dir + list.length) % list.length;
    select(side, list[i].item);
  }

  function adjust(side, dir) {
    const entry = current(side);
    if (!entry || entry.count <= 1) return Sfx.denied();
    const next = Math.min(entry.count, Math.max(1, amountOf(entry) + dir));
    if (next === amountOf(entry)) return Sfx.denied();
    amounts[entry.item] = next;
    Sfx.adjust();
    renderSide(side);
  }

  function press(side) {
    const li = document.querySelector(`.inv-card[data-side="${side}"] .m2-item.is-selected`);
    if (!li) return;
    li.classList.remove("is-pressed");
    void li.offsetWidth;
    li.classList.add("is-pressed");
  }

  function perform(side, action) {
    const entry = current(side);
    if (!entry) return Sfx.denied();
    const count = amountOf(entry);
    const allowed = actionsFor(side, entry).some(([, , a]) => a === action);
    if (!allowed) return Sfx.denied();
    press(side);
    Sfx.submit();
    switch (action) {
      case "use": return request("use", { item: entry.item });
      case "give": return request("give", { item: entry.item, count });
      case "drop": return request("drop", { item: entry.item, count });
      case "put": return request("move", { item: entry.item, count, to: "other" });
      case "take": return request("move", { item: entry.item, count, to: "pocket" });
    }
  }

  function primary(side) {
    const first = actionsFor(side, current(side))[0];
    if (first) perform(side, first[2]);
    else Sfx.denied();
  }

  function close() {
    Sfx.back();
    send("ui:close");
  }

  document.addEventListener("keydown", (ev) => {
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    const handlers = {
      ArrowUp: () => move(active, -1),
      ArrowDown: () => move(active, 1),
      ArrowLeft: () => adjust(active, -1),
      ArrowRight: () => adjust(active, 1),
      Enter: () => primary(active),
      Tab: () => setActive(active === "pocket" ? "other" : "pocket") || Sfx.move(),
      g: () => perform(active, "give"),
      d: () => perform(active, "drop"),
      p: () => perform(active, "put"),
      Backspace: close,
      Escape: close,
      i: close,
    };
    const handler = handlers[key];
    if (!handler) return;
    ev.preventDefault();
    handler();
  });

  window.addEventListener("inv:data", (event) => {
    const data = event.detail || {};
    if (!data.pocket) return;
    sides.pocket = data.pocket;
    sides.other = data.other || null;
    if (!sides.other && active === "other") active = "pocket";
    if (firstRender) {
      firstRender = false;
      if (sides.other) active = "other";
      Sfx.open();
    }
    for (const side of ["pocket", "other"]) {
      for (const entry of items(side)) if (amounts[entry.item] > entry.count) amounts[entry.item] = entry.count;
    }
    render();
  });

  window.addEventListener("inv:config", (event) => Object.assign(config, event.detail || {}));

  window.Inventory = { config, get state() { return { sides, selected, active }; } };
  send("ui:ready", {});
})();
