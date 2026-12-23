(function () {
  const { Ride, RouteGuide, splits } = Engine;
  const $ = id => document.getElementById(id);
  const DEMO = new URLSearchParams(location.search).has('demo');
  const box = k => (DEMO && k !== 'settings' ? 'ride.demo.' : 'ride.') + k; // simulated data stays apart
  const store = {
    get(k, or) { try { return JSON.parse(localStorage.getItem(box(k))) ?? or; } catch { return or; } },
    set(k, v) { try { localStorage.setItem(box(k), JSON.stringify(v)); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(box(k)); } catch {} },
  };
  const settings = Object.assign({ weight: 70, units: 'km', theme: 'day', key: '' }, store.get('settings', {}));

  let ride = null, last = null, lastAt = 0, gpsError = '', watching = false;
  let map = null, mapWanted = 0, follow = true, guide = null, plan = null;
  let lock = null, savedAt = 0, drawn = 0, shown = null;

  // ---- formatting
  const unit = () => settings.units === 'mi' ? 1609.344 : 1000;
  const dist = (m, places = 2) => (m / unit()).toFixed(places);
  const speed = v => (v * 3600 / unit()).toFixed(1);
  const speedUnit = () => settings.units === 'mi' ? 'mph' : 'km/h';
  const pad = n => String(n).padStart(2, '0');
  const clock = s => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`; };
  const when = t => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  let toastTimer;
  function toast(text) {
    $('toast').textContent = text; $('toast').hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
  }

  // ---- GPS
  function startGps() {
    if (watching) return;
    if (DEMO) { watching = true; return startDemo(); }
    if (!window.isSecureContext || !navigator.geolocation) {
      gpsError = 'GPS blocked';
      return toast('The phone only shares GPS with pages opened over https.');
    }
    watching = true; gpsError = '';
    navigator.geolocation.watchPosition(p => {
      const now = Date.now(), c = p.coords;
      onFix({ lat: c.latitude, lon: c.longitude, acc: c.accuracy, speed: c.speed, heading: c.heading,
        t: Math.abs(now - p.timestamp) < 60000 ? p.timestamp : now });
    }, e => {
      if (e.code === 1) {
        gpsError = 'GPS blocked';
        toast('Location is blocked. Allow it for this app in your phone settings, then reopen the app.');
      }
    }, { enableHighAccuracy: true, maximumAge: 0 });
  }

  function onFix(f) {
    last = f; lastAt = Date.now(); gpsError = '';
    if (ride) ride.add(f);
    if (map) {
      map.position([f.lat, f.lon], f.heading != null && !isNaN(f.heading) ? f.heading : null, follow);
      if (ride && ride.track.length !== drawn) { drawn = ride.track.length; map.track(ride.track.map(p => [p[0], p[1]])); }
    }
    if (guide) {
      const g = guide.locate(f.lat, f.lon);
      $('s-togo').textContent = dist(g.left, 1);
      $('offroute').hidden = !(ride && ride.state === 'riding' && g.off > Math.max(60, f.acc * 2));
    }
    save(); render();
  }

  // Simulated rider: goes along the planned route, or round a loop if there is none.
  function startDemo() {
    let lat = 12.9763, lon = 77.5929, dir = 90, along = 0, n = 0;
    setInterval(() => {
      n++;
      const v = Math.max(0, 6.2 + 1.6 * Math.sin(n / 14) + .5 * Math.sin(n / 3));
      if (guide) {
        along = Math.min(guide.total, along + v);
        const i = Math.max(1, guide.cum.findIndex(c => c >= along)), a = guide.path[i - 1], b = guide.path[i];
        const k = (along - guide.cum[i - 1]) / ((guide.cum[i] - guide.cum[i - 1]) || 1);
        lat = a[0] + (b[0] - a[0]) * k; lon = a[1] + (b[1] - a[1]) * k;
        dir = Math.atan2((b[1] - a[1]) * Math.cos(lat * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI;
      } else {
        dir += 1.5;
        lat += v * Math.cos(dir * Math.PI / 180) / 111195;
        lon += v * Math.sin(dir * Math.PI / 180) / (111195 * Math.cos(lat * Math.PI / 180));
      }
      onFix({ lat, lon, acc: 5, speed: v, heading: dir, t: Date.now() });
    }, 1000);
  }

  // ---- keep the screen on
  async function stayAwake(on) {
    try {
      if (on && !lock && navigator.wakeLock) {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; });
      } else if (!on && lock) { await lock.release(); lock = null; }
    } catch { lock = null; }
  }
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); save(true); return; }
    if (ride) stayAwake(true);
    if (ride && ride.state === 'riding' && hiddenAt && Date.now() - hiddenAt > 20000)
      toast('GPS stops while the screen is off. That stretch is counted as a straight line.');
  });
  addEventListener('pagehide', () => save(true));

  function save(force) {
    if (!ride || DEMO) return;
    const now = Date.now();
    if (!force && now - savedAt < 10000) return;
    savedAt = now;
    store.set('current', { at: now, ride });
  }

  // ---- drawing the numbers
  function put(id, text) {
    const e = $(id);
    if (e.textContent !== text) { e.textContent = text; e.classList.toggle('long', text.length > 5); }
  }
  function render() {
    const now = Date.now(), stale = !last || now - lastAt > 6000;
    let v = ride && ride.state === 'riding' ? ride.speed : 0;
    if (!ride && !stale && last.speed > .5) v = last.speed;
    const lost = ride && ride.state === 'riding' && stale;
    const [a, b] = speed(v).split('.');
    $('speed-int').textContent = lost ? '--' : a;
    $('speed-dec').textContent = lost ? '' : '.' + b;
    put('s-speed', lost ? '--' : a + '.' + b);
    put('s-dist', dist(ride ? ride.distance : 0, ride && ride.distance >= 100 * unit() ? 1 : 2));
    put('s-time', clock(ride ? ride.elapsed(now) : 0));
    put('s-kcal', String(Math.round(ride ? ride.kcal : 0)));
    put('s-avg', speed(ride ? ride.average() : 0));
    const gps = gpsError || (!watching ? 'GPS off' : stale ? 'Finding GPS' : last.acc > 35 ? 'GPS weak' : 'GPS good');
    $('gps').textContent = (DEMO ? 'Simulated' : gps) + (ride && ride.state === 'paused' ? ', paused' : '');
    document.body.dataset.state = ride ? ride.state : 'idle';
  }
  setInterval(render, 500);

  function applySettings() {
    const dark = settings.theme === 'night' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme:dark)').matches);
    document.documentElement.dataset.theme = dark ? 'night' : 'day';
    document.querySelector('meta[name=theme-color]').content = dark ? '#0c0d0a' : '#e4f222';
    document.querySelectorAll('.u-dist').forEach(e => { e.textContent = settings.units; });
    document.querySelectorAll('.u-speed').forEach(e => { e.textContent = speedUnit(); });
    $('speed-unit').textContent = speedUnit();
    if (guide) $('s-togo').textContent = dist(last ? guide.locate(last.lat, last.lon).left : guide.total, 1);
    render();
  }
  matchMedia('(prefers-color-scheme:dark)').addEventListener('change', applySettings);

  // ---- ride buttons
  $('btn-start').onclick = () => {
    startGps(); stayAwake(true);
    ride = new Ride(settings.weight, Date.now()); drawn = 0; follow = true; $('btn-centre').hidden = true;
    if (map) map.track([]);
    save(true); render();
  };
  $('btn-pause').onclick = () => { ride.pause(Date.now()); $('offroute').hidden = true; save(true); render(); };
  $('btn-resume').onclick = () => { startGps(); stayAwake(true); ride.resume(Date.now()); save(true); render(); };
  $('btn-end').onclick = () => $('dlg-end').showModal();
  $('end-no').onclick = () => $('dlg-end').close();
  $('end-yes').onclick = () => {
    $('dlg-end').close();
    if (!ride) return;
    const now = Date.now();
    ride.pause(now);
    const done = { id: ride.startedAt, start: ride.startedAt, end: now, time: ride.elapsed(now), moving: ride.moving,
      distance: ride.distance, avg: ride.average(), max: ride.max, kcal: ride.kcal, track: ride.track };
    if (!DEMO) {
      // Phone storage is small, so when it fills up the oldest rides are dropped first.
      let list = [done, ...store.get('history', [])].slice(0, 100);
      while (!store.set('history', list) && list.length > 1) list = list.slice(0, -1);
      store.del('current');
    }
    ride = null; stayAwake(false); $('offroute').hidden = true;
    if (map) map.track([]);
    render(); showSummary(done, 'Ride complete');
  };

  // ---- summary
  function showSummary(r, title) {
    shown = r;
    $('sum-title').textContent = title;
    $('sum-when').textContent = when(r.start);
    $('sum-dist').textContent = dist(r.distance);
    const time = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const rows = [['Ride time', clock(r.time)], ['Moving time', clock(r.moving)], ['Average speed', `${speed(r.avg)} ${speedUnit()}`],
      ['Top speed', `${speed(r.max)} ${speedUnit()}`], ['Calories (estimate)', `${Math.round(r.kcal)} kcal`], ['Started', time(r.start)], ['Finished', time(r.end)]];
    $('sum-table').tBodies[0].replaceChildren(...rows.map(([k, v]) => {
      const tr = document.createElement('tr'), th = document.createElement('th'), td = document.createElement('td');
      th.scope = 'row'; th.textContent = k; td.textContent = v; tr.append(th, td); return tr;
    }));
    $('summary').hidden = false; $('summary').scrollTop = 0;
    drawTrack(r.track); drawSplits(r.track);
  }
  function drawTrack(track) {
    const svg = $('sum-track'); svg.replaceChildren();
    svg.toggleAttribute('hidden', track.length < 3);
    if (track.length < 3) return;
    const k = Math.cos(track[0][0] * Math.PI / 180), xs = track.map(p => p[1] * k), ys = track.map(p => -p[0]);
    const min = a => a.reduce((m, v) => Math.min(m, v)), max = a => a.reduce((m, v) => Math.max(m, v));
    const x0 = min(xs), y0 = min(ys), w = max(xs) - x0, h = max(ys) - y0, W = svg.clientWidth, H = svg.clientHeight;
    const s = Math.min((W - 60) / (w || 1e-9), (H - 24) / (h || 1e-9));
    const at = i => [(W - w * s) / 2 + (xs[i] - x0) * s, (H - h * s) / 2 + (ys[i] - y0) * s];
    const make = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const a in attrs) e.setAttribute(a, attrs[a]); svg.append(e); };
    make('polyline', { points: track.map((_, i) => at(i).map(n => n.toFixed(1)).join()).join(' ') });
    [[0, '#17984e'], [track.length - 1, '#c8201a']].forEach(([i, fill]) => { const [cx, cy] = at(i); make('circle', { cx, cy, r: 9, fill, stroke: '#fff', 'stroke-width': 3 }); });
  }
  function drawSplits(track) {
    const box = $('sum-splits'), s = splits(track, unit()); box.replaceChildren();
    if (!s.length) return;
    const h = document.createElement('h2'); h.textContent = settings.units === 'mi' ? 'Time for each mile' : 'Time for each kilometre'; box.append(h);
    const most = Math.max(...s);
    s.forEach((t, i) => {
      const row = document.createElement('div'), n = document.createElement('span'), bar = document.createElement('b'), v = document.createElement('span');
      row.className = 'split'; n.textContent = i + 1; bar.style.width = t / most * 100 + '%'; v.textContent = clock(t);
      row.append(n, bar, v); box.append(row);
    });
  }
  $('sum-done').onclick = () => { $('summary').hidden = true; };
  let sure = 0;
  $('sum-delete').onclick = e => {
    if (Date.now() - sure > 4000) {
      sure = Date.now(); e.target.textContent = 'Sure?';
      setTimeout(() => { e.target.textContent = 'Delete'; }, 4000); return;
    }
    sure = 0; e.target.textContent = 'Delete';
    store.set('history', store.get('history', []).filter(r => r.id !== shown.id));
    $('summary').hidden = true;
  };
  $('sum-share').onclick = async () => {
    const r = shown, text = `Bike ride, ${when(r.start)}: ${dist(r.distance)} ${settings.units} in ${clock(r.time)}, average ${speed(r.avg)} ${speedUnit()}, top ${speed(r.max)} ${speedUnit()}, about ${Math.round(r.kcal)} kcal.`;
    try {
      if (navigator.share) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); toast('Ride details copied.'); }
    } catch (e) { if (e.name !== 'AbortError') toast('Sharing did not work on this phone.'); }
  };

  // ---- map
  async function openMap() {
    if (map) return map;
    const mine = ++mapWanted, start = last ? [last.lat, last.lon] : null;
    const onDrag = () => { follow = false; $('btn-centre').hidden = false; };
    let made;
    $('map').remove();
    const el = document.createElement('div'); el.id = 'map'; $('mapbox').prepend(el);
    if (settings.key) {
      window.gm_authFailure = () => {
        toast('Google refused the API key, so the free map is shown. Check the key in More.');
        settings.key = ''; map = null; openMap(); // for this visit only: the saved key is kept
      };
      try { made = await Maps.google(el, start, onDrag, settings.key); }
      catch (e) { toast(e.message + ' Showing the free map instead.'); }
    }
    if (mine !== mapWanted) return map;
    map = made || Maps.open(el, start, onDrag);
    if (last) map.position([last.lat, last.lon], last.heading ?? null, follow);
    if (ride) map.track(ride.track.map(p => [p[0], p[1]]));
    if (plan) { map.route(plan.path); if (!ride) { map.fit(plan.path); onDrag(); } }
    return map;
  }
  async function setView(view) {
    document.body.dataset.view = view;
    $('btn-view').textContent = view === 'map' ? 'Speed' : 'Map';
    if (view === 'map') { startGps(); (await openMap())?.resize(); }
  }
  $('btn-view').onclick = () => setView(document.body.dataset.view === 'map' ? 'dash' : 'map');
  $('btn-centre').onclick = () => {
    follow = true; $('btn-centre').hidden = true;
    if (last && map) map.centre([last.lat, last.lon]); else toast('Still finding your position.');
  };
  addEventListener('resize', () => map && map.resize());

  // ---- route
  function addField(label, value, placeholder, before, at) {
    const l = document.createElement('label'), i = document.createElement('input');
    l.textContent = label; i.type = 'text'; i.value = value; i.placeholder = placeholder; i.autocomplete = 'off'; i.enterKeyHint = 'search';
    const picks = document.createElement('div');
    picks.className = 'picks'; i.picked = at || null;
    let timer, turn = 0;
    i.oninput = () => {
      i.picked = null; clearTimeout(timer); const mine = ++turn, text = i.value.trim();
      if (text.length < 3) return picks.replaceChildren();
      timer = setTimeout(async () => {
        let hits = [];
        try { hits = await Maps.search(text, last && [last.lat, last.lon]); } catch {}
        if (mine !== turn) return;
        picks.replaceChildren(...hits.map(h => {
          const b = document.createElement('button');
          b.type = 'button'; b.textContent = h.name;
          b.onclick = () => { turn++; i.value = h.name; i.picked = h.at; picks.replaceChildren(); };
          return b;
        }));
      }, 400);
    };
    l.append(i);
    const box = document.createElement('div'); box.append(l, picks);
    $('stops').insertBefore(box, before || null); return i;
  }
  const saved = store.get('stops', [{ text: '' }, { text: '' }]);
  saved.forEach((s, n) => n === 0 ? addField('From', s.text, 'My location', null, s.at)
    : addField(n === saved.length - 1 ? 'To' : 'Stop', s.text, 'Place or address', null, s.at));
  $('add-stop').onclick = () => {
    if ($('stops').children.length >= 7) return;
    addField('Stop', '', 'Place or address', $('stops').lastElementChild).focus();
  };
  $('btn-route').onclick = () => { startGps(); $('route-msg').textContent = ''; $('dlg-route').showModal(); };
  document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });

  function usePlan(p) {
    plan = p; guide = p ? new RouteGuide(p.path) : null;
    document.body.toggleAttribute('data-route', !!p);
    $('offroute').hidden = true;
    if (p) { store.set('plan', p); put('s-togo', dist(guide.total, 1)); } else store.del('plan');
    if (map) map.route(p ? p.path : []);
  }
  let finding = false;
  $('route-form').onsubmit = async e => {
    e.preventDefault();
    if (finding) return;
    const typed = [...$('stops').querySelectorAll('input')].map(i => ({ text: i.value.trim(), at: i.picked })), msg = $('route-msg');
    if (!typed[typed.length - 1].text) { msg.textContent = 'Enter where you want to go.'; return; }
    if (!typed[0].text && !last) { msg.textContent = 'Still finding your position. Wait a moment, or type a starting place.'; return; }
    const stops = typed.map((s, i) => i === 0 && !s.text ? { text: 'My location', at: [last.lat, last.lon] } : s).filter(s => s.text);
    finding = true; msg.textContent = 'Finding your route…';
    try {
      const m = await openMap(), found = await Promise.race([
        m.findRoute(stops, last ? [last.lat, last.lon] : null),
        new Promise((_, fail) => setTimeout(() => fail(new Error('No answer from the map service. Check your mobile data' + (m.kind === 'google' ? ' and your Google key.' : '.'))), 25000)),
      ]);
      store.set('stops', typed.filter((s, i) => i === 0 || s.text));
      usePlan(found); $('dlg-route').close();
      await setView('map');
      follow = false; $('btn-centre').hidden = false; map.fit(found.path);
      const mins = Math.round(found.metres / 1000 / 16 * 60);
      toast(`${dist(found.metres, 1)} ${settings.units}, about ${mins} min at 16 km/h, to ${found.names[found.names.length - 1].split(',').slice(0, 3).join(',')}. ${found.note}`);
    } catch (err) { msg.textContent = err.message; }
    finding = false;
  };
  $('route-clear').onclick = () => { usePlan(null); $('dlg-route').close(); };

  // ---- settings and past rides
  const savedKey = settings.key;
  $('btn-menu').onclick = () => {
    $('set-weight').value = settings.weight; $('set-units').value = settings.units;
    $('set-theme').value = settings.theme; $('set-key').value = store.get('settings', {}).key ?? savedKey;
    const list = store.get('history', []);
    $('history').replaceChildren(...(list.length ? list : [null]).map(r => {
      const li = document.createElement('li');
      if (!r) { li.textContent = 'Your finished rides will be listed here.'; return li; }
      const b = document.createElement('button'), a = document.createElement('span'), d = document.createElement('span');
      a.textContent = when(r.start); d.textContent = `${dist(r.distance, 1)} ${settings.units}`;
      b.append(a, d); b.onclick = () => { $('dlg-menu').close(); showSummary(r, 'Past ride'); };
      li.append(b); return li;
    }));
    $('demo-link').textContent = DEMO ? 'Leave the simulated ride' : 'Try a simulated ride';
    $('demo-link').href = DEMO ? location.pathname : '?demo=1';
    $('demo-link').parentElement.hidden = !!ride && !DEMO;
    $('dlg-menu').showModal();
  };
  $('menu-done').onclick = () => $('dlg-menu').close();
  $('dlg-menu').onclose = () => {
    const w = parseFloat($('set-weight').value), key = $('set-key').value.trim(), changed = key !== settings.key;
    if (w >= 25 && w <= 250) settings.weight = w; else toast('Weight was not changed. Enter 25 to 250 kg.');
    if (ride) ride.weight = settings.weight;
    Object.assign(settings, { units: $('set-units').value, theme: $('set-theme').value, key });
    store.set('settings', settings); applySettings();
    if (changed) { map = null; if (document.body.dataset.view === 'map') openMap(); }
  };

  // ---- start up
  const old = !DEMO && store.get('current', null);
  if (old && old.ride) {
    ride = Ride.restore(old.ride); ride.pause(old.at); drawn = 0;
    toast('Your ride was recovered and is paused. Tap Resume to carry on.');
  }
  const oldPlan = store.get('plan', null);
  if (oldPlan) usePlan(oldPlan);
  applySettings();
  if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') startGps(); }).catch(() => {});
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
