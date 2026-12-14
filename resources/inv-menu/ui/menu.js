(() => {
  'use strict';

  const config = {
    resourceName: typeof GetParentResourceName === 'function' ? GetParentResourceName() : 'm2_menu',
    keyboard: true,
    mouse: true,
    sounds: true,
    volume: 1,
    kicker: 'Empire Bay · 1951',
    visibleRows: 8,
  };

  const root = document.getElementById('menu-root');
  const stack = [];

  let transport = (event, payload) =>
    fetch(`https://${config.resourceName}/${event}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(payload),
    }).catch(() => {});

  // ---------------------------------------------------------------- sound

  const Sfx = (() => {
    let ctx = null;
    const ac = () => ctx || (ctx = new (window.AudioContext || window.webkitAudioContext)());

    // Typewriter-style key strike: filtered noise burst, optional low "thump" for the platen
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
        bp.type = 'bandpass';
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

    // Carriage-return bell
    function bell(gain = 0.035) {
      if (!config.sounds) return;
      try {
        const a = ac();
        const t = a.currentTime;
        [2093, 4186].forEach((f, i) => {
          const o = a.createOscillator();
          const g = a.createGain();
          o.type = 'sine';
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

  // ---------------------------------------------------------------- helpers

  const isSelectable = (el) => el && el.type !== 'separator' && !el.disabled && !el.unselectable;

  const selectedIndex = (menu) => menu.data.elements.findIndex((e) => e.selected);

  const current = (menu) => menu.data.elements[selectedIndex(menu)];

  const payload = (menu) => ({
    _namespace: menu.namespace,
    _name: menu.name,
    current: current(menu),
    elements: menu.data.elements,
  });

  const post = (event, data) => {
    try { transport(event, data); } catch (_) { /* transport error */ }
  };

  const top = () => stack[stack.length - 1];

  const find = (namespace, name) => stack.findIndex((m) => m.namespace === namespace && m.name === name);

  function normalize(data) {
    const d = Object.assign({ title: '', align: 'top-left', elements: [] }, data);
    d.elements = (d.elements || []).map((e) => Object.assign({}, e));

    d.elements.forEach((e) => {
      if (e.type === 'slider' && typeof e.value !== 'number') {
        e.value = Array.isArray(e.options) ? 0 : (e.min || 0);
      }
      if (e.type === 'checkbox') e.value = !!e.value;
    });

    let sel = d.elements.findIndex((e) => e.selected && isSelectable(e));
    if (sel === -1) sel = d.elements.findIndex(isSelectable);
    d.elements.forEach((e, i) => { e.selected = i === sel; });
    return d;
  }

  function sliderText(e) {
    if (Array.isArray(e.options)) {
      const o = e.options[e.value];
      return o && typeof o === 'object' ? (o.label ?? o.value) : o;
    }
    return e.format ? String(e.format).replace('%s', e.value) : e.value;
  }

  function sliderBounds(e) {
    return Array.isArray(e.options)
      ? { min: 0, max: e.options.length - 1, step: 1 }
      : { min: e.min ?? 0, max: e.max ?? 100, step: e.step ?? 1 };
  }

  // ---------------------------------------------------------------- render

  function buildShell(menu) {
    const wrap = document.createElement('div');
    wrap.className = `m2-menu m2-align-${menu.data.align}`;
    wrap.dataset.namespace = menu.namespace;
    wrap.dataset.name = menu.name;
    wrap.innerHTML = `
      <div class="m2-card">
        <span class="m2-corner tl"></span><span class="m2-corner tr"></span>
        <span class="m2-corner bl"></span><span class="m2-corner br"></span>
        <header class="m2-header">
          <div class="m2-kicker"></div>
          <h1 class="m2-title"></h1>
          <div class="m2-rule"><i></i></div>
        </header>
        <div class="m2-list-wrap"><ul class="m2-list"></ul></div>
        <div class="m2-desc"></div>
        <footer class="m2-footer">
          <div class="m2-keys">
            <span class="m2-key"><span class="m2-cap">↑↓</span>Choose</span>
            <span class="m2-key"><span class="m2-cap">Enter</span>Select</span>
            <span class="m2-key"><span class="m2-cap">⌫</span>Back</span>
          </div>
          <div class="m2-count"></div>
        </footer>
      </div>`;

    // Titles/labels accept HTML, same as esx_menu_default
    wrap.querySelector('.m2-kicker').innerHTML = menu.data.subtitle ?? menu.data.kicker ?? config.kicker;
    wrap.querySelector('.m2-title').innerHTML = menu.data.title;

    if (config.mouse) bindMouse(menu, wrap);
    return wrap;
  }

  function renderItem(e, i) {
    const li = document.createElement('li');
    li.className = 'm2-item';
    li.dataset.index = i;

    if (e.type === 'separator') {
      li.classList.add('m2-separator');
      li.innerHTML = `<span class="m2-label">${e.label ?? ''}</span>`;
      return li;
    }

    if (e.selected) li.classList.add('is-selected');
    if (e.disabled) li.classList.add('is-disabled');

    let right = '';
    if (e.type === 'slider') {
      const { min, max } = sliderBounds(e);
      right = `<span class="m2-slider">
        <span class="m2-arrow left${e.value <= min ? ' is-off' : ''}" data-dir="-1"></span>
        <span class="m2-slider-value">${sliderText(e)}</span>
        <span class="m2-arrow right${e.value >= max ? ' is-off' : ''}" data-dir="1"></span>
      </span>`;
    } else if (e.type === 'checkbox') {
      right = `<span class="m2-check${e.value ? ' is-on' : ''}"></span>`;
    } else if (e.rightLabel != null) {
      right = `<span class="m2-right">${e.rightLabel}</span>`;
    } else if (e.submenu || e.arrow) {
      right = '<span class="m2-chevron"></span>';
    }

    li.innerHTML = `<span class="m2-label">${e.label ?? ''}</span>${right}`;
    return li;
  }

  function renderList(menu) {
    const els = menu.data.elements;
    const list = menu.el.querySelector('.m2-list');
    const frag = document.createDocumentFragment();
    els.forEach((e, i) => frag.appendChild(renderItem(e, i)));
    list.replaceChildren(frag);

    const rows = menu.data.visibleRows ?? config.visibleRows;
    menu.el.style.setProperty('--rows', rows);

    const idx = selectedIndex(menu);
    const sel = list.children[idx];
    if (sel) {
      const pad = 4;
      if (sel.offsetTop - pad < list.scrollTop) list.scrollTop = sel.offsetTop - pad;
      else if (sel.offsetTop + sel.offsetHeight + pad > list.scrollTop + list.clientHeight) {
        list.scrollTop = sel.offsetTop + sel.offsetHeight + pad - list.clientHeight;
      }
    }

    const wrap = menu.el.querySelector('.m2-list-wrap');
    wrap.classList.toggle('more-up', list.scrollTop > 1);
    wrap.classList.toggle('more-down', list.scrollTop + list.clientHeight < list.scrollHeight - 1);

    const cur = els[idx];
    menu.el.querySelector('.m2-desc').innerHTML = (cur && cur.description) || menu.data.description || '';

    const selectable = els.filter(isSelectable);
    const pos = selectable.indexOf(cur) + 1;
    const pad2 = (n) => String(n).padStart(2, '0');
    menu.el.querySelector('.m2-count').textContent = selectable.length ? `No. ${pad2(pos)} / ${pad2(selectable.length)}` : '';
  }

  function showTopOnly() {
    stack.forEach((m, i) => { m.el.hidden = i !== stack.length - 1; });
    const t = top();
    if (t) renderList(t);
  }

  // ---------------------------------------------------------------- actions

  function open(namespace, name, data) {
    const existing = find(namespace, name);
    if (existing !== -1) {
      stack[existing].el.remove();
      stack.splice(existing, 1);
    }
    const menu = { namespace, name, data: normalize(data) };
    menu.el = buildShell(menu);
    root.appendChild(menu.el);
    stack.push(menu);
    showTopOnly();
    Sfx.open();
  }

  function close(namespace, name) {
    const i = find(namespace, name);
    if (i === -1) return;
    const [menu] = stack.splice(i, 1);
    const wasTop = i === stack.length;
    if (wasTop) {
      menu.el.classList.add('is-closing');
      setTimeout(() => menu.el.remove(), 160);
    } else {
      menu.el.remove();
    }
    showTopOnly();
  }

  function closeAll() {
    stack.splice(0).forEach((m) => m.el.remove());
  }

  function move(menu, dir) {
    const els = menu.data.elements;
    if (!els.some(isSelectable)) return;
    let i = selectedIndex(menu);
    do { i = (i + dir + els.length) % els.length; } while (!isSelectable(els[i]));
    select(menu, i);
  }

  function select(menu, i) {
    if (i === selectedIndex(menu) || !isSelectable(menu.data.elements[i])) return;
    menu.data.elements.forEach((e, j) => { e.selected = j === i; });
    renderList(menu);
    Sfx.move();
    post('menu_change', payload(menu));
  }

  function adjust(menu, dir) {
    const e = current(menu);
    if (!e) return;

    if (e.type === 'slider') {
      const { min, max, step } = sliderBounds(e);
      const next = Math.min(max, Math.max(min, +(e.value + dir * step).toFixed(6)));
      if (next === e.value) return Sfx.denied();
      e.value = next;
    } else if (e.type === 'checkbox') {
      e.value = !e.value;
    } else {
      return;
    }
    renderList(menu);
    Sfx.adjust();
    post('menu_change', payload(menu));
  }

  function submit(menu) {
    const e = current(menu);
    if (!e) return;
    if (e.type === 'checkbox') {
      e.value = !e.value;
      post('menu_change', payload(menu));
    }
    renderList(menu);
    const li = menu.el.querySelector('.m2-item.is-selected');
    if (li) {
      li.classList.remove('is-pressed');
      void li.offsetWidth;
      li.classList.add('is-pressed');
    }
    Sfx.submit();
    post('menu_submit', payload(menu));
  }

  function cancel(menu) {
    Sfx.back();
    post('menu_cancel', { _namespace: menu.namespace, _name: menu.name });
  }

  function control(ctrl) {
    const menu = top();
    if (!menu) return;
    switch (ctrl) {
      case 'TOP': return move(menu, -1);
      case 'DOWN': return move(menu, 1);
      case 'LEFT': return adjust(menu, -1);
      case 'RIGHT': return adjust(menu, 1);
      case 'ENTER': return submit(menu);
      case 'BACKSPACE': return cancel(menu);
    }
  }

  // ---------------------------------------------------------------- input

  function bindMouse(menu, wrap) {
    const list = wrap.querySelector('.m2-list');

    list.addEventListener('mousemove', (ev) => {
      const li = ev.target.closest('.m2-item');
      if (li && top() === menu) select(menu, +li.dataset.index);
    });

    list.addEventListener('click', (ev) => {
      if (top() !== menu) return;
      const arrow = ev.target.closest('.m2-arrow');
      if (arrow) return adjust(menu, +arrow.dataset.dir);
      if (ev.target.closest('.m2-item.is-selected')) submit(menu);
    });

    list.addEventListener('wheel', (ev) => {
      if (top() !== menu) return;
      ev.preventDefault();
      move(menu, ev.deltaY > 0 ? 1 : -1);
    }, { passive: false });

    wrap.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (top() === menu) cancel(menu);
    });
  }

  const KEYS = {
    ArrowUp: 'TOP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
    Enter: 'ENTER', Backspace: 'BACKSPACE', Escape: 'BACKSPACE',
  };

  document.addEventListener('keydown', (ev) => {
    if (!config.keyboard || !stack.length) return;
    const c = KEYS[ev.key];
    if (!c) return;
    ev.preventDefault();
    control(c);
  });

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object') return;
    switch (d.action) {
      case 'openMenu': return open(d.namespace, d.name, d.data);
      case 'closeMenu': return close(d.namespace, d.name);
      case 'closeAll': return closeAll();
      case 'controlPressed': return control(d.control);
      case 'setConfig': return Object.assign(config, d.config);
    }
  });

  window.M2Menu = {
    open,
    close,
    closeAll,
    control,
    config,
    setTransport(fn) { transport = fn; },
    get stack() { return stack.slice(); },
  };
})();
