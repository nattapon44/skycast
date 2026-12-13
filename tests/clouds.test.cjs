const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const layer = 'global_longwave_imagery_mosaic';
const at = '2024-04-11T17:00:00Z';
const end = Date.parse(at);
const hoursAgo = n => new Date(end - n * 3600000).toISOString().replace('.000', '');
const domain = (times = [5,4,3,2,1,0].map(hoursAgo)) =>
  '<WMS_Capabilities><Capability><Layer><Layer><Name>' + layer +
  '</Name><Dimension name="time" units="ISO8601">' + times.join(',') +
  '</Dimension></Layer></Layer></Capability></WMS_Capabilities>';

let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

async function setup(t, options = {}) {
  const page = await browser.newPage({ reducedMotion: options.reduced ? 'reduce' : 'no-preference' });
  t.after(() => page.close());
  await page.clock.setFixedTime(new Date(at));
  await page.setContent(await fs.readFile(path.join(root, 'index.html'), 'utf8'));
  await page.addScriptTag({ path: path.join(root, 'i18n.js') });
  await page.addScriptTag({ path: path.join(root, 'clouds.js') });
  const png = Buffer.from(await page.evaluate(blank => {
    const canvas = document.createElement('canvas');
    canvas.width = 1536; canvas.height = 644;
    if (!blank) canvas.getContext('2d').fillRect(0, 0, 1536, 644);
    return canvas.toDataURL().split(',')[1];
  }, !!options.blank), 'base64');
  const requests = [], frames = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://nowcoast.noaa.gov/geoserver/observations/satellite/ows?**', async route => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (url.searchParams.get('REQUEST') === 'GetCapabilities') {
      return route.fulfill({ contentType:'text/xml', body:options.catalog?.(requests.length) ?? options.xml ?? domain() });
    }
    frames.push(url.searchParams.get('TIME'));
    const reply = await options.reply?.(url, png, frames.length);
    await route.fulfill(reply ?? {contentType:'image/png', body:png}).catch(() => {});
  });
  await page.evaluate(() => {
    const events = new Map(), sources = new Map(), layers = new Map();
    const canvas = document.createElement('canvas');
    window.qa = {bounds:[90,0,111,30], fits:[], worlds:[], hold:false, order:[], closed:0, paints:[], hidden:false};
    const q = window.qa;
    const close = ImageBitmap.prototype.close;
    ImageBitmap.prototype.close = function () { q.closed++; return close.call(this); };
    q.renderListeners = () => events.get('render')?.size ?? 0;
    q.emit = name => [...(events.get(name) ?? [])].forEach(fn => fn());
    q.map = {
      on(k, fn) { if (!events.has(k)) events.set(k, new Set()); events.get(k).add(fn); },
      off(k, fn) { events.get(k)?.delete(fn); },
      getBounds() {const [w,s,e,n] = q.bounds; return {getWest:()=>w,getSouth:()=>s,getEast:()=>e,getNorth:()=>n};},
      getCanvas:()=>({clientWidth:innerWidth,clientHeight:600,addEventListener:(...args)=>canvas.addEventListener(...args)}),
      resize() {}, stop() {},
      easeTo(options) {
        q.worlds.push(options); q.bounds=[-180,-85,180,85]; q.emit('moveend');
      },
      fitBounds(bounds, options) {
        (q.fits ??= []).push({bounds,options}); q.bounds=[94,3,108,23]; q.emit('moveend');
      },
      getLayer:k=>layers.get(k), getSource:k=>sources.get(k),
      addSource(k,v) { q.spec=v; sources.set(k,{updateImage:({image})=>{q.imageWidth=image.width;q.firstImage??=image;q.currentImage=image;q.uploads=(q.uploads||0)+1;}}); },
      addLayer(v,before) { q.before=before; layers.set(v.id,v); },
      removeLayer(k) {q.order.push('layer');layers.delete(k);},
      removeSource(k) {q.order.push('source');sources.delete(k);},
      getStyle:()=>({layers:[{id:'cities',type:'symbol'}]}),
      setPaintProperty(k,p,v) { q.paints.push([k,p,v]); },
      setLayoutProperty(k,p,v) { layers.get(k).layout = {[p]:v}; },
      isSourceLoaded:k=>sources.has(k),
      triggerRepaint() { if (!q.hold) requestAnimationFrame(()=>q.emit('render')); }
    };
    SkycastClouds.attach(q.map);
  });
  assert.deepEqual(errors, []);
  return {page, requests, frames, errors, click: id=>page.locator('#cloud-'+id).click(),
    status:()=>page.locator('#cloud-status').innerText(),
    choose: i=>page.locator('#cloud-timeline').evaluate((e, i)=>{e.value=i;e.dispatchEvent(new Event('input'));},i),
    shown: iso=>page.waitForFunction(v=>document.getElementById('cloud-time').dateTime===v,iso),
    failed:()=>page.waitForFunction(()=>document.getElementById('cloud-status').textContent==='ไม่มีภาพในช่วงนี้')};
}

test('opt-in, canonical extent, placement, rendered time, language and cleanup', async t => {
  const {page, requests, frames, click, shown} = await setup(t);
  assert.equal(await page.locator('#cloud-toggle').getAttribute('aria-pressed'),'false');
  await page.evaluate(()=>{qa.bounds=[440,3,480,23];qa.hold=true;});
  assert.equal(requests.length,0);
  await click('toggle'); await page.waitForFunction(()=>qa.imageWidth===1536);
  assert.deepEqual(await page.evaluate(()=>qa.fits),[]);
  assert.deepEqual(await page.evaluate(()=>qa.worlds[0]),{center:[0,0],zoom:Math.log2(1280/512),bearing:0,pitch:0,offset:[0,0],duration:0});
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),null);
  await page.evaluate(()=>{qa.hold=false;qa.emit('render');});
  await shown(at);
  assert.equal(requests.length,3);assert.deepEqual(frames,[at]);
  const [meta,image]=requests.map(u=>u.searchParams);
  assert.equal(meta.get('REQUEST'),'GetCapabilities');
  assert.equal(meta.get('VERSION'),'1.3.0');
  assert.equal(image.get('TIME'),at);
  assert.equal(image.get('SRS'),'EPSG:3857');assert.equal(image.get('LAYERS'),layer);
  assert.deepEqual(['WIDTH','HEIGHT','FORMAT'].map(k=>image.get(k)),['1536','644','image/png']);
  const [x1,y1,x2,y2]=image.get('BBOX').split(',').map(Number);
  const lon=x=>x/6378137*180/Math.PI,lat=y=>Math.atan(Math.sinh(y/6378137))*180/Math.PI;
  [lon(x1)+180,lat(y1)+60,lon(x2)-180,lat(y2)-60].forEach(d=>assert(Math.abs(d)<1e-6));
  assert.deepEqual(await page.evaluate(()=>qa.spec.coordinates),[[-180,60],[180,60],[180,-60],[-180,-60]]);
  assert.equal(await page.evaluate(()=>qa.before),'cities');
  await page.locator('[data-language=en]').click();
  assert.match(await page.locator('#cloud-toggle').getAttribute('aria-label'),/Infrared cloud imagery/);
  assert.match(await page.locator('#cloud-time').innerText(),/Apr 12|12 Apr/);
  assert.match(await page.locator('#cloud-time').innerText(),/00:00 ICT/);
  await click('settings'); await page.locator('#cloud-opacity').fill('75');
  assert.deepEqual(await page.evaluate(()=>qa.paints.at(-1)),['skycast-infrared','raster-opacity',0.75]);
  assert.equal(await page.locator('#night-toggle').getAttribute('aria-pressed'),'true');
  await click('toggle');
  assert.deepEqual(await page.evaluate(()=>[qa.order,qa.closed]),[['layer','source'],1]);
  assert.equal(requests.length,3);
});

test('chronological playback reuses six images including initial frame, pauses on interaction and hiding',async t=>{
  const {page,frames,click,shown,choose}=await setup(t);
  await click('toggle');await shown(at);await click('play');
  await shown(hoursAgo(1)); await shown(at); await shown(hoursAgo(5));
  assert.deepEqual(frames,[at,...[5,4,3,2,1].map(hoursAgo)]);
  await page.evaluate(()=>qa.emit('movestart'));
  assert.equal(await page.locator('#cloud-play').innerText(),'เล่นภาพ');
  await page.evaluate(()=>qa.emit('moveend'));
  await click('play');await choose(4);await shown(hoursAgo(1));
  assert.equal(await page.locator('#cloud-play').innerText(),'เล่นภาพ');
  await click('play');await shown(at);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(await page.locator('#cloud-play').innerText(),'เล่นภาพ');
  assert.equal(frames.length,6);
  await click('toggle');assert.equal(await page.evaluate(()=>qa.closed),6);
});

test('playback decodes one frame ahead without advancing the image, timestamp or playback bar',async t=>{
  const {page,frames,click,shown,choose}=await setup(t);
  await page.evaluate(()=>{
    const decode=window.createImageBitmap,timeout=window.setTimeout;
    qa.decoded=0;
    window.createImageBitmap=async(...args)=>{
      const bitmap=await decode(...args);qa.decoded++;return bitmap;
    };
    // Hold only the playback deadline. Fetch, validation and browser decode still run.
    window.setTimeout=(fn,ms,...args)=>{
      if(ms===1000){qa.next=fn;return 0;}
      return timeout(fn,ms,...args);
    };
  });
  await click('toggle');await shown(at);
  await click('play');await shown(hoursAgo(5));
  await page.waitForFunction(()=>qa.uploads===2);
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime!=='' && qa.decoded>=3,null,{polling:20});
  assert.deepEqual(frames,[at,hoursAgo(5),hoursAgo(4)]);
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),hoursAgo(5));
  assert.equal(await page.locator('#cloud-timeline').inputValue(),'0');
  assert.equal(await page.locator('#cloud-status').textContent(),'');
  await page.evaluate(()=>qa.next());
  await shown(hoursAgo(4));
  await click('play');
  const uploads=await page.evaluate(()=>qa.uploads);
  await choose(1);
  assert.equal(await page.evaluate(()=>qa.uploads),uploads);
  await click('toggle');
  assert.equal(await page.evaluate(()=>qa.closed===qa.decoded),true);
});

test('an interrupted lookahead keeps the displayed frame and never retries a failed slot',async t=>{
  const {page,frames,click,shown,failed,choose}=await setup(t,{reply:async(u,p,n)=>n===3?{status:503,body:''}:undefined});
  await click('toggle');await shown(at);await click('play');await shown(hoursAgo(5));
  await failed();
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),hoursAgo(5));
  assert.equal(await page.locator('#cloud-requested').getAttribute('datetime'),hoursAgo(4));
  assert.equal(await page.locator('#cloud-play').getAttribute('data-playing'),'false');
  await choose(1);await failed();assert.equal(frames.length,3);
  await choose(2);await shown(hoursAgo(3));assert.equal(frames.length,4);
  await click('toggle');assert.equal(await page.evaluate(()=>qa.closed),3);
});

test('disabling during lookahead cancels the playback deadline and frees every completed frame',async t=>{
  let started,release;
  const startedRequest=new Promise(resolve=>{started=resolve;});
  const {page,frames,click,shown}=await setup(t,{reply:async(u,p,n)=>{
    if(n===3){started();await new Promise(resolve=>{release=resolve;});}
  }});
  await click('toggle');await shown(at);await click('play');await shown(hoursAgo(5));
  await startedRequest;
  try{await click('toggle');}finally{release();}
  await page.waitForTimeout(1150);
  assert.equal(frames.length,3);
  assert.deepEqual(await page.evaluate(()=>[qa.closed,qa.renderListeners(),qa.uploads]),[2,0,2]);
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),null);
});

test('actual observation gaps and reduced motion allow manual selection',async t=>{
  const {page,frames,click,shown,choose,failed}=await setup(t,{reduced:true,xml:domain([5,4,3,2,0].map(hoursAgo))});
  await click('toggle');await shown(at);
  assert(await page.locator('#cloud-play').isDisabled());
  await choose(4);await failed();assert.equal(frames.length,1);
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),at);
  await choose(3);await shown(hoursAgo(2));
});

test('rapid scrubs coalesce, superseded and disabled requests cannot display',async t=>{
  let release, started;
  const pending = new Promise(resolve=>{started=resolve;});
  const {page,frames,click,shown,choose}=await setup(t,{reply:async(u,p,n)=>{if(n===2){started();await new Promise(r=>{release=r;});}}});
  await click('toggle');await shown(at);await choose(1);await pending;
  await choose(1);await choose(3);release();await shown(hoursAgo(2));
  assert.deepEqual(frames,[at,hoursAgo(4),hoursAgo(2)]);
  await click('toggle'); await page.evaluate(()=>{qa.hold=true;});
  await click('toggle');await page.waitForFunction(()=>!!qa.map.getLayer('skycast-infrared'));
  await click('toggle');await page.evaluate(()=>qa.emit('render'));
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),null);
  assert.equal(await page.evaluate(()=>!!qa.map.getSource('skycast-infrared')),false);
});

for (const [name,opts] of [
  ['unexpected metadata',{xml:'<Error>provider unavailable</Error>'}],
  ['oversized metadata',{xml:'x'.repeat(131073)}],
  ['transparent no-data PNG',{blank:true}],
  ['invalid observation date',{xml:domain(['2024-02-31T12:00:00Z'])}],
  ['invalid image MIME',{reply:()=>({contentType:'text/html',body:'unavailable'})}],
  ['oversized image',{reply:()=>({contentType:'image/png',body:Buffer.alloc(1572865)})}],
  ['wrong decoded dimensions',{reply:(u,p)=>{const body=Buffer.from(p);body.writeUInt32BE(4000,16);return {contentType:'image/png',body};}}],
  ['corrupt PNG',{reply:(u,p)=>({contentType:'image/png',body:p.subarray(0,33)})}]
]) test(name+' leaves map controls usable',async t=>{
  const {page,click,failed,errors}=await setup(t,opts);
  await click('toggle');await failed();await page.evaluate(()=>{qa.bounds=[-80,75,-70,83];qa.emit('moveend');});
  await click('view');
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),null);
  assert.equal(await page.evaluate(()=>!!qa.map.getLayer('skycast-infrared')),false);
  assert.deepEqual(errors,[]);await click('toggle');
});

test('rate limiting survives toggling and honours Retry-After',async t=>{
  const {page,requests,click}=await setup(t,{reply:()=>({status:429,headers:{'Retry-After':'120'}})});
  await click('toggle');await page.waitForFunction(()=>document.getElementById('cloud-status').textContent.includes('รอผู้ให้บริการ'));
  await click('toggle');await click('toggle');assert.equal(requests.length,2);
});

test('closing during an in-flight image keeps the layer off after completion',async t=>{
  let started, release;
  const pending = new Promise(resolve=>{started=resolve;});
  const {page,click,requests}=await setup(t,{reply:async()=>{
    started(); await new Promise(resolve=>{release=resolve;});
  }});
  await click('toggle'); await pending; await click('toggle'); release();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),null);
  assert.equal(await page.evaluate(()=>!!qa.map.getSource('skycast-infrared')),false);
  assert.equal(requests.length,2);
});

test('a missing playback slot pauses on the last rendered observation',async t=>{
  const {page,click,shown,choose,frames,failed}=await setup(t,{
    xml:domain([5,4,3,2,0].map(hoursAgo))
  });
  await click('toggle');await shown(at);await choose(3);await shown(hoursAgo(2));
  await click('play');await failed();
  assert.equal(await page.locator('#cloud-play').innerText(),'เล่นภาพ');
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),hoursAgo(2));
  assert.deepEqual(frames,[at,hoursAgo(2)]);
});

test('play starts at the first real observation when the window begins with a gap',async t=>{
  const {page,click,shown,frames}=await setup(t,{xml:domain([3,2,1,0].map(hoursAgo))});
  await click('toggle');await shown(at);
  assert.equal(await page.locator('#cloud-timeline').getAttribute('max'),'3');
  await click('play');await shown(hoursAgo(3));await click('play');
  assert.deepEqual(frames,[at,hoursAgo(3)]);
});

test('network timeout stops a session without automatic retries',async t=>{
  let release, started;
  const pending=new Promise(r=>{started=r;});
  const {page,click,failed,frames}=await setup(t,{reply:async()=>{started();await new Promise(r=>{release=r;});}});
  await page.clock.install({time:new Date(at)});
  await click('toggle');await pending;await page.clock.fastForward(12500);
  await failed();release();assert.equal(frames.length,1);await click('toggle');
});

test('every enable opens the world and only the region shortcut fits Thailand',async t=>{
  const {page,click,shown,requests}=await setup(t,{reduced:true});
  await click('toggle');await shown(at);await click('toggle');
  await page.evaluate(()=>{qa.bounds=[-80,30,-70,45];qa.emit('moveend');});
  await click('toggle');await shown(at);
  assert.equal(requests.length,6);
  assert.equal(await page.evaluate(()=>qa.worlds.length),2);
  assert.equal(await page.evaluate(()=>qa.fits.length),0);
  assert(await page.locator('#cloud-view').isVisible());
  await click('view');
  assert.deepEqual(await page.evaluate(()=>qa.fits[0].bounds),[[94,3],[108,23]]);
  assert.equal(await page.evaluate(()=>qa.fits[0].options.duration),0);
});

test('an unavailable selection during an upload keeps the last rendered image and its time',async t=>{
  const {page,click,shown,choose,failed}=await setup(t,{xml:domain([5,4,3,2,0].map(hoursAgo))});
  await click('toggle');await shown(at);await page.evaluate(()=>{qa.hold=true;});
  await choose(2);await page.waitForFunction(()=>qa.uploads===2);
  await choose(4);await failed();
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),at);
  assert.equal(await page.locator('#cloud-requested').getAttribute('datetime'),hoursAgo(1));
  assert.equal(await page.locator('#cloud-start').getAttribute('datetime'),hoursAgo(5));
  assert.equal(await page.locator('#cloud-end').getAttribute('datetime'),at);
  assert.deepEqual(await page.evaluate(()=>qa.order),[]);
  assert(await page.evaluate(()=>qa.currentImage===qa.firstImage));
});

test('repeated enable and disable releases cloud resources without accumulating render handlers', async t => {
  const {page, click, shown, requests} = await setup(t, {reduced:true});
  for (let cycle = 1; cycle <= 12; cycle++) {
    await click('toggle');
    await shown(at);
    await click('toggle');
    const after = await page.evaluate(() => ({
      source: !!qa.map.getSource('skycast-infrared'),
      raster: !!qa.map.getLayer('skycast-infrared'),
      backdrop: !!qa.map.getLayer('skycast-infrared-basemap'),
      renders: qa.renderListeners(), closed: qa.closed, fits: qa.fits.length
    }));
    assert.deepEqual(after, {source:false, raster:false, backdrop:false, renders:0, closed:cycle, fits:0});
  }
  assert.equal(requests.length, 36);
});

test('a composite that expires during download is discarded and keeps the displayed hour', async t => {
  const {page,click,shown,choose,failed} = await setup(t,{
    catalog: n => n < 5 ? domain() : domain([0,1].map(hoursAgo))
  });
  await click('toggle');await shown(at);await choose(0);await failed();
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),at);
  assert.equal(await page.locator('#cloud-requested').getAttribute('datetime'),hoursAgo(5));
});

test('longitudes across the dateline reuse the composite and polar-only views show no image', async t => {
  const {page,click,shown,requests} = await setup(t);
  await click('toggle');await shown(at);
  for (const bounds of [[170,-20,190,20],[500,-20,520,20],[-410,-20,-380,20]]) {
    await page.evaluate(b=>{qa.emit('movestart');qa.bounds=b;qa.emit('moveend');},bounds);
    await shown(at);
  }
  await page.evaluate(()=>{qa.bounds=[-30,76,40,84];qa.emit('moveend');});
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),null);
  assert.equal(await page.evaluate(()=>!!qa.map.getSource('skycast-infrared')),false);
  assert.equal(requests.length,3);
});
