// Two maps behind one set of calls: OpenStreetMap (free, no key) and Google Maps (needs a key).
// Each has: position, route, track, follow, resize, and findRoute(stops) -> {path, metres, names, note}.
(function () {
  const ROUTE = '#1c63e0', DONE = '#0c0d0a';
  const arrow = '<svg viewBox="-20 -20 40 40" width="44" height="44"><circle r="17" fill="#fff" stroke="#0c0d0a" stroke-width="3"/><path d="M0-12 9 10 0 5-9 10Z" fill="#c8201a"/></svg>';

  async function getJSON(url) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
    try {
      const r = await fetch(url, { signal: stop.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      throw new Error('Could not reach the map service. Check your mobile data and try again.');
    } finally { clearTimeout(timer); }
  }
  // Places matching what was typed, nearest first: [{name, at: [lat, lon]}]
  async function search(text, near) {
    const bias = near ? `&lat=${near[0].toFixed(2)}&lon=${near[1].toFixed(2)}` : '';
    const found = await getJSON(`https://photon.komoot.io/api/?limit=8&lang=en${bias}&q=${encodeURIComponent(text)}`);
    const seen = new Set(), out = [];
    for (const f of found.features || []) {
      const p = f.properties, c = f.geometry.coordinates;
      const name = [...new Set([p.name, p.housenumber && p.street ? p.housenumber + ' ' + p.street : p.street, p.district, p.city || p.county || p.state].filter(Boolean))].join(', ');
      const key = [p.name, Math.round(c[1] * 200), Math.round(c[0] * 200)].join();
      if (!name || seen.has(key)) continue;
      seen.add(key); out.push({ name, at: [c[1], c[0]] });
    }
    return out.slice(0, 5);
  }

  function openMap(el, start, onDrag) {
    const map = L.map(el, { zoomControl: false }).setView(start || [20, 0], start ? 16 : 2);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    map.on('dragstart', onDrag);
    const route = L.polyline([], { color: ROUTE, weight: 9, opacity: .75 }).addTo(map);
    const track = L.polyline([], { color: DONE, weight: 5 }).addTo(map);
    let me = null, flag = null, placed = !!start;
    return {
      kind: 'osm',
      position(ll, heading, follow) {
        if (!me) me = L.marker(ll, { icon: L.divIcon({ className: 'me', html: arrow, iconSize: [44, 44] }), interactive: false }).addTo(map);
        me.setLatLng(ll);
        if (heading != null) me.getElement().firstChild.style.transform = `rotate(${heading}deg)`;
        if (follow) placed ? map.panTo(ll, { animate: true, duration: .5 }) : map.setView(ll, 16);
        placed = placed || follow;
      },
      route(path) {
        route.setLatLngs(path);
        if (flag) flag.remove(), flag = null;
        if (path.length) flag = L.circleMarker(path[path.length - 1], { radius: 11, color: '#0c0d0a', weight: 4, fillColor: '#e4f222', fillOpacity: 1 }).addTo(map);
      },
      fit(path) { placed = true; map.stop(); map.invalidateSize({ animate: false }); map.fitBounds(L.latLngBounds(path), { padding: [30, 30], animate: false }); },
      track(path) { track.setLatLngs(path); },
      centre(ll) { map.setView(ll, 16); },
      resize() { map.invalidateSize({ animate: false }); },
      async findRoute(stops, near) {
        const points = [], names = [];
        for (const s of stops) {
          if (s.at) { points.push(s.at); names.push(s.text); continue; }
          const hits = await search(s.text, near);
          if (!hits.length) throw new Error(`“${s.text}” was not found. Try adding the area or city.`);
          points.push(hits[0].at); names.push(hits[0].name);
        }
        const list = points.map(p => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
        const r = await getJSON(`https://routing.openstreetmap.de/routed-bike/route/v1/driving/${list}?overview=full&geometries=geojson`);
        if (!r.routes || !r.routes.length) throw new Error('No cycling route was found between those places.');
        return { path: r.routes[0].geometry.coordinates.map(c => [c[1], c[0]]), metres: r.routes[0].distance, names, note: '' };
      },
    };
  }

  function loadGoogle(key) {
    if (window.google && google.maps) return Promise.resolve();
    return new Promise((ok, fail) => {
      window.__mapsReady = ok;
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__mapsReady`;
      s.onerror = () => fail(new Error('Google Maps did not load.'));
      document.head.append(s);
      setTimeout(() => fail(new Error('Google Maps took too long.')), 15000);
    });
  }

  async function googleMap(el, start, onDrag, key) {
    await loadGoogle(key);
    const { Map: GMap, Polyline } = await google.maps.importLibrary('maps');
    const { Marker } = await google.maps.importLibrary('marker');
    const ll = p => ({ lat: p[0], lng: p[1] });
    const map = new GMap(el, { center: ll(start || [20, 0]), zoom: start ? 16 : 2, disableDefaultUI: true, gestureHandling: 'greedy', clickableIcons: false });
    map.addListener('dragstart', onDrag);
    const route = new Polyline({ map, strokeColor: ROUTE, strokeWeight: 9, strokeOpacity: .75 });
    const track = new Polyline({ map, strokeColor: DONE, strokeWeight: 5 });
    let me = null, flag = null, placed = !!start;
    return {
      kind: 'google',
      position(p, heading, follow) {
        const icon = { path: 'M0-12 9 10 0 5-9 10Z', scale: 1.8, fillColor: '#c8201a', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3, rotation: heading || 0 };
        if (!me) me = new Marker({ map, icon, clickable: false, zIndex: 9 });
        me.setPosition(ll(p));
        if (heading != null) me.setIcon(icon);
        if (follow) { if (!placed) map.setZoom(16); map.panTo(ll(p)); placed = true; }
      },
      route(path) {
        route.setPath(path.map(ll));
        if (flag) flag.setMap(null), flag = null;
        if (path.length) flag = new Marker({ map, position: ll(path[path.length - 1]), title: 'Destination' });
      },
      fit(path) { placed = true; const b = new google.maps.LatLngBounds(); path.forEach(p => b.extend(ll(p))); map.fitBounds(b, 30); },
      track(path) { track.setPath(path.map(ll)); },
      centre(p) { map.setZoom(16); map.setCenter(ll(p)); },
      resize() {},
      async findRoute(stops) {
        const { Route } = await google.maps.importLibrary('routes');
        const spot = s => s.at ? ll(s.at) : s.text;
        const ask = async travelMode => {
          const { routes } = await Route.computeRoutes({
            origin: spot(stops[0]), destination: spot(stops[stops.length - 1]),
            intermediates: stops.slice(1, -1).map(s => ({ location: spot(s) })),
            travelMode, fields: ['path', 'distanceMeters'],
          });
          return routes && routes[0] && routes[0].path && routes[0].path.length ? routes[0] : null;
        };
        let r = null, note = '', err = null;
        try { r = await ask('BICYCLING'); } catch (e) { err = e; }
        if (!r) {
          try { r = await ask('WALKING'); note = 'Google has no cycling directions here, so this is its walking route.'; } catch (e) { err = e; }
        }
        if (!r) throw new Error(err ? 'Google could not find that route: ' + err.message : 'Google found no route between those places.');
        const n = v => typeof v === 'function' ? v() : v;
        return { path: r.path.map(p => [n(p.lat), n(p.lng)]), metres: r.distanceMeters, names: stops.map(s => s.text), note };
      },
    };
  }

  window.Maps = { open: openMap, google: googleMap, search };
})();
