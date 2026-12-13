'use strict';

const SkycastClouds = (() => {
  const service = 'https://nowcoast.noaa.gov/geoserver/observations/satellite/ows';
  const product = 'global_longwave_imagery_mosaic';
  const capabilities = service + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities';
  const id = 'skycast-infrared';
  const step = 3600000, frameLimit = 6;
  const width = 1536, height = 644, latitudeLimit = 60;
  const metadataLimit = 128 * 1024, imageLimit = 1536 * 1024;
  // Use NOAA’s stated coverage, not the wider storage envelope; retain its alpha mask.
  const corners = [[-180,latitudeLimit],[180,latitudeLimit],[180,-latitudeLimit],[-180,-latitudeLimit]];
  const iso = ms => new Date(ms).toISOString().slice(0, 19) + 'Z';
  const project = ([lon, lat]) => [6378137 * lon * Math.PI / 180,
    6378137 * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
  const bbox = [...project(corners[3]), ...project(corners[1])].map(n => n.toFixed(2)).join(',');
  const fail = () => { throw new Error('unavailable'); };

  async function availableTimes(signal) {
    const data = await bytes(capabilities, metadataLimit, ['text/xml','application/xml'], signal);
    const xml = new TextDecoder('utf-8', {fatal:true}).decode(data);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) fail();
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.documentElement.localName !== 'WMS_Capabilities') fail();
    const layers = [...doc.querySelectorAll('Layer')].filter(layer =>
      layer.querySelector(':scope > Name')?.textContent === product);
    if (layers.length !== 1) fail();
    const dimension = layers[0].querySelector(':scope > Dimension[name="time"][units="ISO8601"]');
    const times = dimension?.textContent.trim().split(',');
    if (!times?.length || times.length > 192) fail();
    const available = new Set();
    for (const raw of times) {
      const value = raw.trim().replace('.000Z','Z');
      const time = Date.parse(value);
      if (!Number.isFinite(time) || iso(time) !== value || time % step) fail();
      if (time <= Date.now()) available.add(time);
    }
    if (!available.size) fail();
    return available;
  }

  function observations(available) {
    const latest = Math.max(...available);
    // Keep missing hourly slots selectable. Never manufacture a neighbouring image.
    const frames = Array.from({length: frameLimit}, (_, i) => {
      const time = latest - (frameLimit - 1 - i) * step;
      return {time, available: available.has(time)};
    });
    return frames.slice(frames.findIndex(frame => frame.available));
  }

  function imageUrl(time) {
    const query = new URLSearchParams({SERVICE:'WMS', VERSION:'1.1.1', REQUEST:'GetMap',
      SRS:'EPSG:3857', BBOX:bbox, LAYERS:product, STYLES:'', FORMAT:'image/png',
      TRANSPARENT:'TRUE', WIDTH:String(width), HEIGHT:String(height), TIME:iso(time)});
    return service + '?' + query;
  }

  async function bytes(url, limit, mime, signal) {
    const response = await fetch(url, {signal, credentials:'omit', referrerPolicy:'no-referrer',
      cache:'no-store', redirect:'error'});
    if (response.status === 429) {
      const raw = response.headers.get('Retry-After');
      const until = raw && /^\d+$/.test(raw) ? Date.now() + Number(raw) * 1000 : Date.parse(raw);
      throw Object.assign(new Error('rate'), {until: Number.isFinite(until) ? until : Date.now() + 60000});
    }
    if (!response.ok || !mime.includes(response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()) ||
        Number(response.headers.get('Content-Length')) > limit || !response.body) fail();
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) { await reader.cancel(); fail(); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const part of chunks) { result.set(part, offset); offset += part.length; }
    return result;
  }

  async function decode(data) {
    const view = new DataView(data.buffer);
    if (data.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
        view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
        view.getUint32(16) !== width || view.getUint32(20) !== height) fail();
    for (let i = 8; i < data.length;) {
      if (i + 12 > data.length || view.getUint32(i + 4) === 0x6163544c) fail();
      i += view.getUint32(i) + 12;
      if (i > data.length) fail();
    }
    const bitmap = await createImageBitmap(new Blob([data], {type:'image/png'}));
    // A missing coverage can still be returned as a correctly sized PNG.
    // The no-data response is a valid, correctly sized, fully transparent PNG.
    const canvas = document.createElement('canvas');
    try {
      if (bitmap.width !== width || bitmap.height !== height) fail();
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', {willReadFrequently:true});
      ctx.drawImage(bitmap, 0, 0);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      let i = 3;
      while (i < pixels.length && !pixels[i]) i += 4;
      if (i >= pixels.length) fail();
    } catch (error) {
      bitmap.close(); throw error;
    } finally { canvas.width = canvas.height = 0; }
    return bitmap;
  }

  function attach(map) {
    const ui = name => document.getElementById('cloud-' + name);
    const toggle = ui('toggle'), panel = ui('panel'), slider = ui('timeline'), play = ui('play');
    const listeners = new AbortController(), motion = matchMedia('(prefers-reduced-motion: reduce)');
    const belowMap = matchMedia('(max-width:700px), (max-height:500px) and (pointer:coarse)');
    const footer = panel.querySelector('.cloud-foot'), credit = footer.querySelector('a');
    const mobileHeading = panel.querySelector('.cloud-mobile-heading');
    const observation = panel.querySelector('.cloud-observation');
    const launcher = document.getElementById('ask-launcher');
    const rows = [mobileHeading, ui('body'), panel.querySelector('.cloud-opacity-row'), ui('options').querySelector('details')];
    // Use the full row until the fixed launcher actually crosses it during scrolling.
    // Measure the row's border box, which stays full width as its inner padding changes.
    function updateLayout() {
      if (panel.hidden || !launcher) return;
      const fab = launcher.getBoundingClientRect();
      const insets = rows.map(row => {
        const r = row.getBoundingClientRect();
        return fab.width && r.top < fab.bottom && r.bottom > fab.top && r.right > fab.left
          ? Math.ceil(r.right - fab.left + 6) : 0;
      });
      rows.forEach((row, i) => {
        const gap = insets[i] + 'px';
        if (row.style.getPropertyValue('--launcher-gap') !== gap) row.style.setProperty('--launcher-gap', gap);
      });
    }
    function arrangeControls() {
      const options = ui('options');
      if (belowMap.matches) {
        mobileHeading.querySelector('.cloud-mobile-caption').append(ui('time'));
        mobileHeading.append(ui('settings'));
        options.querySelector('details').before(ui('view'));
        options.append(credit);
        ui('body').hidden = false;
        ui('fold').setAttribute('aria-expanded', 'true');
      } else {
        observation.append(ui('time'));
        footer.append(ui('settings'));
        panel.insertBefore(ui('view'), footer);
        footer.prepend(credit);
      }
      options.hidden = true;
      ui('settings').setAttribute('aria-expanded', 'false');
      paint();
    }
    let session = null, cooldown = 0, timer, renderListener, renderTimeout;
    let status = '', moving = false;
    const visible = () => {
      const b = map.getBounds();
      return b.getNorth() > -latitudeLimit && b.getSouth() < latitudeLimit;
    };
    const eligible = () => session && !document.hidden && !moving && visible();
    let clock, calendar, shortDate, locale;
    function caption(time) { return calendar.format(time) + ' ICT (UTC+7)'; }
    function paint() {
      if (locale !== I18n.locale) {
        locale = I18n.locale;
        const options = {timeZone:'Asia/Bangkok', hour:'2-digit', minute:'2-digit', hourCycle:'h23'};
        clock = new Intl.DateTimeFormat(locale,options);
        calendar = new Intl.DateTimeFormat(locale,{...options,day:'numeric',month:'short',year:'numeric'});
        shortDate = new Intl.DateTimeFormat(locale,{timeZone:'Asia/Bangkok',day:'numeric',month:'short'});
      }
      const s = session, inside = !!s && visible(), current = s?.shown;
      toggle.setAttribute('aria-pressed', String(!!s));
      panel.hidden = !s;
      play.disabled = !inside || s.frames.length < 2 || motion.matches || Date.now() < cooldown;
      const action = I18n.t(s?.playing ? 'หยุดภาพ' : 'เล่นภาพ');
      if (play.textContent !== action) play.textContent = action;
      if (play.dataset.playing !== String(!!s?.playing)) play.dataset.playing = String(!!s?.playing);
      slider.disabled = !inside || !s?.frames.length;
      const entry = s?.frames[Number(slider.value)];
      slider.setAttribute('aria-valuetext', entry ? caption(entry.time) : '—');
      const time = ui('time');
      time.title = current != null && inside ? caption(current) : '';
      const display = time.title && belowMap.matches
        ? shortDate.format(current) + ' · ' + clock.format(current) + ' ICT' : time.title || '—';
      if (time.textContent !== display) time.textContent = display;
      if (current != null && inside) {
        if (time.dateTime !== iso(current)) time.dateTime = iso(current);
      } else time.removeAttribute('datetime');
      const message = I18n.t(s && !inside ? 'อยู่นอกขอบเขตภาพดาวเทียม' : status);
      if (ui('status').textContent !== message) ui('status').textContent = message;
      const missing = inside && entry && (status === 'ไม่มีภาพในช่วงนี้' || status === 'รอผู้ให้บริการก่อนลองใหม่');
      const requested = ui('requested');
      requested.textContent = missing ? I18n.t('ภาพที่ขอไม่พร้อมใช้งาน') + ' · ' + caption(entry.time) : '';
      if (missing) requested.dateTime = iso(entry.time); else requested.removeAttribute('datetime');
      for (const [name, frame] of [['start',s?.frames[0]], ['end',s?.frames.at(-1)]]) {
        const label = ui(name);
        const text = frame ? clock.format(frame.time) : '—';
        if (label.textContent !== text) label.textContent = text;
        label.title = frame ? caption(frame.time) : '';
        if (frame) label.dateTime = iso(frame.time); else label.removeAttribute('datetime');
      }
      ui('view').hidden = inside && map.getBounds().getEast() - map.getBounds().getWest() < 180;
      ui('transport').hidden = !inside;
      updateLayout();
    }
    function stop() {
      clearTimeout(timer);
      if (session) {
        clearTimeout(session.prefetch);
        session.playing = false;
      }
      paint();
    }
    function cancelRender() {
      clearTimeout(renderTimeout);
      if (renderListener) map.off('render', renderListener);
      renderListener = null;
    }
    function removeImage() {
      cancelRender();
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    }
    function restoreShown(s) {
      cancelRender();
      const image = s.images.get(s.shown);
      if (image && map.getSource(id)) {
        try { map.getSource(id).updateImage({image}); map.triggerRepaint(); return; }
        catch { /* A lost style or GL context cannot display the previous frame. */ }
      }
      removeImage(); s.shown = null;
    }
    let portraitOverview = false;
    function restoreCameraLimits() {
      if (portraitOverview) {
        portraitOverview = false;
        map.setTransformConstrain(null);
      }
    }
    function showWorld() {
      map.resize();
      map.stop();
      const canvas = map.getCanvas();
      portraitOverview = canvas.clientHeight > canvas.clientWidth;
      if (portraitOverview) {
        // Mercator normally increases zoom to fill a tall viewport, cutting off continents.
        map.setTransformConstrain((center, zoom) => ({center, zoom}));
      }
      map.easeTo({center:[0,0], zoom:Math.log2(canvas.clientWidth / 512), bearing:0, pitch:0,
        offset:[0,0], duration:0});
    }
    function disable() {
      const old = session;
      session = null;
      restoreCameraLimits();
      clearTimeout(timer);
      clearTimeout(old?.prefetch);
      old?.request?.abort();
      removeImage();
      old?.images.forEach(image => image.close());
      old?.images.clear();
      slider.value = slider.max = '0';
      ui('body').hidden = false;
      ui('fold').setAttribute('aria-expanded','true');
      ui('options').hidden = true;
      ui('settings').setAttribute('aria-expanded','false');
      status = '';
      paint();
    }
    function present(s, index) {
      const frame = s.frames[index];
      if (!map.getSource(id)) {
        map.addSource(id, {type:'image', coordinates:corners});
        const before = map.getLayer('skycast-wind') ? 'skycast-wind' : map.getStyle().layers.find(l => l.type === 'symbol')?.id;
        map.addLayer({id, type:'raster', source:id, paint:{
          'raster-opacity': Number(ui('opacity').value) / 100, 'raster-fade-duration':0
        }}, before);
      }
      cancelRender();
      map.getSource(id).updateImage({image:s.images.get(frame.time)});
      renderListener = () => {
        if (session !== s || !eligible() || !map.getSource(id) || !map.isSourceLoaded(id)) return;
        cancelRender();
        s.shown = frame.time;
        status = '';
        paint();
        if (s.playing) schedule(s, index);
      };
      map.on('render', renderListener);
      renderTimeout = setTimeout(() => {
        if (session !== s) return;
        s.failed.add(frame.time); restoreShown(s); status = 'ไม่มีภาพในช่วงนี้'; stop();
      }, 12000);
      map.triggerRepaint();
    }

    // Prepare just the next observation during the current frame's dwell time.
    // Rendering and the timestamp still advance only at the playback deadline.
    function schedule(s, index) {
      const next = (index + 1) % s.frames.length;
      const frame = s.frames[next];
      if (frame.available && !s.images.has(frame.time) && !s.failed.has(frame.time)) {
        s.prefetch = setTimeout(() => {
          if (s.playing && s.target === index) load(s, next);
        }, 100);
      }
      timer = setTimeout(() => {
        if (session === s && s.playing && eligible()) select(next, true);
      }, 1000);
    }

    // Foreground selection and lookahead share one request and the same six slots.
    async function load(s, ahead) {
      if (s !== session || !eligible() || s.request || renderListener) return;
      if (Date.now() < cooldown) { status = 'รอผู้ให้บริการก่อนลองใหม่'; stop(); return; }
      const entry = s.frames[ahead ?? s.target];
      if (entry && (!entry.available || s.failed.has(entry.time))) {
        status = 'ไม่มีภาพในช่วงนี้'; stop(); return;
      }
      if (entry && s.images.has(entry.time)) {
        if (entry.time === s.shown && map.getSource(id)) {
          status = ''; paint();
          if (s.playing) schedule(s, s.target);
          return;
        }
        try { present(s, s.target); }
        catch { s.failed.add(entry.time); restoreShown(s); status = 'ไม่มีภาพในช่วงนี้'; stop(); }
        return;
      }
      if (!entry && s.metadataRequested) return;
      const ctrl = new AbortController();
      s.request = ctrl;
      const deadline = setTimeout(() => ctrl.abort(), 12000);
      try {
        if (!entry) {
          s.metadataRequested = true;
          status = 'กำลังตรวจสอบเวลาภาพ…'; paint();
          const times = await availableTimes(ctrl.signal);
          if (s !== session) return;
          s.frames = observations(times);
          s.target = s.frames.length - 1;
          slider.max = String(s.target);
          slider.value = String(s.target);
        } else {
          if (ahead == null && (!s.playing || s.shown == null)) {
            status = 'กำลังโหลดภาพดาวเทียม…'; paint();
          }
          const data = await bytes(imageUrl(entry.time), imageLimit, ['image/png'], ctrl.signal);
          // nowCOAST can substitute the nearest hour. Discard a response if its
          // requested hour rolled out of the catalog while the session was open.
          if (s !== session || !(await availableTimes(ctrl.signal)).has(entry.time)) fail();
          const bitmap = await decode(data);
          if (s !== session || ctrl.signal.aborted) { bitmap.close(); fail(); }
          s.images.set(entry.time, bitmap);
        }
      } catch (error) {
        if (entry) s.failed.add(entry.time);
        if (error.message === 'rate') cooldown = Math.max(cooldown, error.until);
        if (s !== session) return;
        if (!entry || entry === s.frames[s.target] || error.message === 'rate') {
          if (error.message === 'rate' && ahead != null && s.playing && s.target !== ahead) {
            s.target = ahead;
            slider.value = String(ahead);
          }
          status = error.message === 'rate' ? 'รอผู้ให้บริการก่อนลองใหม่' : 'ไม่มีภาพในช่วงนี้';
          stop(); return;
        }
      } finally {
        clearTimeout(deadline); ctrl.abort(); s.request = null;
      }
      if (eligible() && s === session && s.frames[s.target]?.time !== s.shown) load(s);
    }
    function select(index, playing = false) {
      const s = session;
      if (!s?.frames[index]) return;
      clearTimeout(timer);
      clearTimeout(s.prefetch);
      s.playing = playing;
      s.target = index;
      status = '';
      slider.value = String(index);
      // Drop an unconfirmed upload before starting a different selection.
      if (renderListener) restoreShown(s);
      paint(); load(s);
    }
    function interaction() {
      if (!session) return;
      stop();
      if (renderListener) restoreShown(session);
      if (session.shown != null) {
        status = '';
        session.target = session.frames.findIndex(f => f.time === session.shown);
        slider.value = String(session.target);
        paint();
      }
    }
    function moveStart() {
      moving = true; interaction();
    }
    function moveEnd() {
      moving = false;
      if (!session) return;
      if (portraitOverview && 512 * 2 ** map.getZoom() >= map.getCanvas().clientHeight) restoreCameraLimits();
      if (!visible()) { removeImage(); session.shown = null; }
      else {
        if (!session.shown || session.frames[session.target]?.time !== session.shown) load(session);
      }
      paint();
    }
    const on = (target, event, fn) => target.addEventListener(event, fn, {signal:listeners.signal});
    function fitThailand() {
      restoreCameraLimits();
      const padding = {top:20, left:16, right:16, bottom:24};
      map.fitBounds([[94,3],[108,23]], {padding, duration:motion.matches ? 0 : 550});
    }
    toggle.disabled = false;
    arrangeControls();
    on(belowMap, 'change', arrangeControls);
    on(window, 'scroll', updateLayout);
    on(window, 'resize', updateLayout);
    if (window.visualViewport) {
      on(window.visualViewport, 'resize', updateLayout);
      on(window.visualViewport, 'scroll', updateLayout);
    }
    const sizeObserver = new ResizeObserver(updateLayout);
    sizeObserver.observe(panel);
    on(toggle, 'click', () => {
      if (session) { disable(); return; }
      session = {frames:[], images:new Map(), failed:new Set(), target:0, shown:null, playing:false};
      paint();
      showWorld();
      load(session);
    });
    on(ui('view'), 'click', fitThailand);
    for (const [button, content] of [['fold','body'], ['settings','options']]) {
      on(ui(button), 'click', () => {
        const section = ui(content);
        section.hidden = !section.hidden;
        ui(button).setAttribute('aria-expanded',String(!section.hidden));
        updateLayout();
        if (button === 'fold' && section.hidden) {
          ui('options').hidden = true; ui('settings').setAttribute('aria-expanded','false');
        }
      });
    }
    on(play, 'click', () => {
      if (session?.playing) interaction();
      else if (session?.frames.length && !motion.matches) select((Number(slider.value) + 1) % session.frames.length, true);
    });
    on(slider, 'input', () => select(Number(slider.value)));
    on(ui('opacity'), 'input', e => {
      ui('percent').textContent = e.target.value + '%';
      if (map.getLayer(id)) map.setPaintProperty(id, 'raster-opacity', Number(e.target.value) / 100);
    });
    on(document, 'skycast:language', paint);
    on(document, 'visibilitychange', () => {
      if (document.hidden) interaction(); else moveEnd();
    });
    on(motion, 'change', () => { if (motion.matches) interaction(); else paint(); });
    on(map.getCanvas(), 'pointerdown', interaction);
    map.on('movestart', moveStart); map.on('moveend', moveEnd);
    // A style replacement drops the GPU source, but the decoded observations are still ours.
    function restoreStyle() {
      if (!session) return;
      cancelRender();
      stop();
      if (session.shown != null) {
        session.target = session.frames.findIndex(frame => frame.time === session.shown);
        slider.value = String(session.target);
      }
      session.shown = null;
      paint();
      load(session);
    }
    map.on('style.load', restoreStyle);
    on(window, 'pagehide', disable);
    function dispose() {
      disable(); listeners.abort(); toggle.disabled = true;
      sizeObserver.disconnect();
      map.off('style.load', restoreStyle);
      map.off('movestart', moveStart); map.off('moveend', moveEnd); map.off('remove', dispose);
    }
    map.on('remove', dispose);
    paint();
    return dispose;
  }
  return {attach};
})();
