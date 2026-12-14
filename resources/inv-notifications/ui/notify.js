(() => {
  'use strict';

  const config = {
    position: 'top-right',
    duration: 4500,
    max: 5,
    sounds: false,
    volume: 1,
  };

  const TYPES = {
    info:    { title: 'Notice' },
    success: { title: 'Done' },
    warning: { title: 'Caution' },
    error:   { title: 'Trouble' },
    money:   { title: 'Cash' },
  };

  const CASH_ICON = `
    <svg class="m2n-cash" viewBox="0 0 20 13" aria-hidden="true">
      <rect x=".75" y=".75" width="18.5" height="11.5" rx="1" class="m2n-cash-note"/>
      <rect x="2.6" y="2.6" width="14.8" height="7.8" rx=".5" class="m2n-cash-inner"/>
      <circle cx="10" cy="6.5" r="3.1" class="m2n-cash-seal"/>
      <text x="10" y="8.55" text-anchor="middle">$</text>
    </svg>`;

  let stack = null;
  let seq = 0;
  const live = new Map();

  function container() {
    if (!stack) {
      stack = document.createElement('div');
      document.body.appendChild(stack);
    }
    stack.className = `m2n-stack m2n-${config.position}`;
    return stack;
  }

  const isBottom = () => config.position.startsWith('bottom');

  // ~r~ red, ~g~ green, ~b~ blue, ~y~ yellow, ~o~ orange, ~p~ purple, ~c~ grey,
  // ~h~ bold, ~s~ / ~w~ reset, ~n~ newline
  // Text can carry player names, so it is escaped before the colour codes are applied (INV change).
  const escape = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function format(text) {
    let out = '';
    let open = 0;
    String(text).split(/~([a-z])~/).forEach((part, i) => {
      if (i % 2 === 0) { out += escape(part); return; }
      if (part === 'n') { out += '<br>'; return; }
      if (part === 's' || part === 'w') {
        out += '</span>'.repeat(open);
        open = 0;
        return;
      }
      if ('rgbyopch'.includes(part)) {
        out += `<span class="m2n-c-${part}">`;
        open++;
      }
    });
    return out + '</span>'.repeat(open);
  }

  // ---------------------------------------------------------------- sound

  let ctx = null;
  function tick(freq, gain, delay = 0) {
    if (!config.sounds) return;
    try {
      const a = ctx || (ctx = new (window.AudioContext || window.webkitAudioContext)());
      const t = a.currentTime + delay;
      const len = Math.floor(a.sampleRate * 0.03);
      const buf = a.createBuffer(1, len, a.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
      const src = a.createBufferSource();
      src.buffer = buf;
      const bp = a.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freq;
      bp.Q.value = 1.4;
      const g = a.createGain();
      g.gain.value = gain * config.volume;
      src.connect(bp).connect(g).connect(a.destination);
      src.start(t);
    } catch (_) { /* audio unavailable */ }
  }

  function bell(freq, gain, delay = 0) {
    if (!config.sounds) return;
    try {
      const a = ctx || (ctx = new (window.AudioContext || window.webkitAudioContext)());
      const t = a.currentTime + delay;
      const o = a.createOscillator();
      const g = a.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(gain * config.volume, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(g).connect(a.destination);
      o.start(t);
      o.stop(t + 0.52);
    } catch (_) { /* audio unavailable */ }
  }

  const SOUNDS = {
    info:    () => tick(2600, 0.06),
    success: () => { tick(2600, 0.06); tick(3400, 0.04, 0.07); },
    warning: () => { tick(1400, 0.08); tick(1400, 0.06, 0.09); },
    error:   () => { tick(800, 0.1); tick(700, 0.09, 0.1); },
    money:   () => { tick(1800, 0.07); bell(2637, 0.025, 0.06); },
  };

  // ---------------------------------------------------------------- core

  function startTimer(n) {
    clearTimeout(n.timer);
    if (n.duration > 0) n.timer = setTimeout(() => hide(n.id), n.duration);
  }

  function show(opts) {
    if (typeof opts === 'string') opts = { message: opts };
    const type = TYPES[opts.type] ? opts.type : 'info';
    const message = opts.message ?? '';
    const title = opts.title ?? TYPES[type].title;
    const duration = opts.duration ?? opts.length ?? config.duration;

    // Merge repeats of the same notice instead of stacking them
    for (const n of live.values()) {
      if (n.type === type && n.message === message && n.title === title && !n.leaving) {
        n.count++;
        const c = n.el.querySelector('.m2n-count');
        c.textContent = `×${n.count}`;
        c.classList.remove('bump');
        void c.offsetWidth;
        c.classList.add('bump');
        n.duration = duration;
        startTimer(n);
        (SOUNDS[type] || SOUNDS.info)();
        return n.id;
      }
    }

    const id = opts.id ?? `m2n-${++seq}`;
    if (live.has(id)) hide(id, true);

    const el = document.createElement('div');
    el.className = `m2n is-${type}`;
    el.innerHTML = `
      <div class="m2n-card">
        ${type === 'money' ? CASH_ICON : '<span class="m2n-icon"></span>'}
        <div class="m2n-body">
          <div class="m2n-head"><span class="m2n-title"></span><span class="m2n-count"></span></div>
          <div class="m2n-msg"></div>
        </div>
      </div>`;
    el.querySelector('.m2n-title').textContent = title;
    el.querySelector('.m2n-msg').innerHTML = format(message);
    if (!title) el.querySelector('.m2n-head').style.display = 'none';

    const root = container();
    if (isBottom()) root.appendChild(el);
    else root.prepend(el);

    const n = { id, el, type, message, title, duration, count: 1, leaving: false, timer: 0 };
    live.set(id, n);
    startTimer(n);
    (SOUNDS[type] || SOUNDS.info)();

    const active = [...live.values()].filter((x) => !x.leaving);
    while (active.length > config.max) hide(active.shift().id);

    return id;
  }

  function hide(id, instant = false) {
    const n = live.get(id);
    if (!n || n.leaving) return;
    n.leaving = true;
    clearTimeout(n.timer);

    if (instant) {
      n.el.remove();
      live.delete(id);
      return;
    }

    n.el.style.height = `${n.el.offsetHeight}px`;
    void n.el.offsetHeight;
    n.el.classList.add('is-leaving');
    n.el.style.height = '0px';
    n.el.style.paddingBottom = '0px';
    setTimeout(() => {
      n.el.remove();
      live.delete(id);
    }, 340);
  }

  function clear() {
    [...live.keys()].forEach((id) => hide(id, true));
  }

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.action === 'notify') show(d);
    else if (d.action === 'notifyHide') hide(d.id);
    else if (d.action === 'notifyClear') clear();
    else if (d.action === 'notifyConfig') {
      Object.assign(config, d.config);
      if (stack) container();
    }
  });

  window.M2Notify = {
    show,
    hide,
    clear,
    config,
    info:    (message, o = {}) => show({ ...o, message, type: 'info' }),
    success: (message, o = {}) => show({ ...o, message, type: 'success' }),
    warning: (message, o = {}) => show({ ...o, message, type: 'warning' }),
    error:   (message, o = {}) => show({ ...o, message, type: 'error' }),
    money:   (message, o = {}) => show({ ...o, message, type: 'money' }),
  };
})();
