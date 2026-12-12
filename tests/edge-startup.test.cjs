const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

const root=path.resolve(__dirname,'..');
const file=pathToFileURL(path.join(root,'index.html')).href;
const styleUrl='https://tiles.openfreemap.org/styles/liberty';
const place={type:'Feature',geometry:{type:'Point',coordinates:[0,0]},properties:{}};
const style={version:8,sources:{places:{type:'geojson',data:place}},layers:[
  {id:'land',type:'background',paint:{'background-color':'#dbeaf3'}},
  {id:'town',type:'circle',source:'places'}
]};
let browser,server,origin;
before(async()=>{
  server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';
    if(!/^(index\.html|[\w-]+\.(?:css|js)|vendor\/maplibre-6\.8\.0\/maplibre-gl\.(?:js|css))$/.test(name)){
      res.writeHead(404);return res.end();
    }
    res.setHeader('Content-Type',({'js':'application/javascript','css':'text/css','html':'text/html'})[path.extname(name).slice(1)]);
    fs.createReadStream(path.join(root,name)).on('error',()=>res.destroy()).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port+'/';
  // Playwright normally relaxes local-file access. The owner's Edge does not.
  browser=await chromium.launch({channel:'msedge',ignoreDefaultArgs:['--allow-file-access-from-files']});
});
after(async()=>{await browser?.close();server?.closeAllConnections();server?.close();});

async function start(t,url,options={}){
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  const errors=[],noaa=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);assert.deepEqual(noaa,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(new URL(r.url()).hostname.endsWith('.noaa.gov'))noaa.push(r.url());});
  await page.addInitScript(()=>{
    // Observe the real instance without adding a debug API to the application.
    document.addEventListener('load',e=>{
      if(e.target.tagName!=='SCRIPT'||!e.target.src.endsWith('/maplibre-gl.js'))return;
      const proto=skycastMapLibre.Map.prototype,fire=proto.fire;
      proto.fire=function(...args){window.qaMap=this;return fire.apply(this,args);};
    },true);
  });
  if(options.silentWorker)await page.addInitScript(()=>{
    const native=window.Worker;
    window.Worker=class extends native {postMessage(){}};
  });
  if(options.holdClouds)await page.route('**/clouds.js',async route=>{
    await options.holdClouds;
    await route.abort().catch(()=>{});
  });
  let batches=0;
  await page.route(styleUrl,route=>options.failStyle?route.fulfill({status:503,body:''}):route.fulfill({json:style}));
  await page.route('https://api.open-meteo.com/**',async route=>{
    const coords=new URL(route.request().url()).searchParams.get('latitude').split(',');
    if(coords.length===1)return route.fulfill({status:503,body:''});
    batches++;
    if(options.batch)await options.batch(batches);
    if(options.failWeather)return route.fulfill({status:503,body:''});
    return route.fulfill({json:coords.map(()=>({current:{temperature_2m:24}}))});
  });
  await page.goto(url,{waitUntil:'domcontentloaded'});
  return {page,batches:()=>batches};
}
async function rendered(page,count){
  await page.waitForFunction(expected=>{
    const map=window.qaMap,source=map?.getSource('skycast-global');
    if(!source||!map.getLayer('skycast-temperatures'))return false;
    return document.querySelector('#global-status').textContent.includes(expected+'/78')&&
      map.queryRenderedFeatures(undefined,{layers:['skycast-temperatures']}).length>0&&
      map.queryRenderedFeatures(undefined,{layers:['town']}).length>0&&
      document.querySelector('#map-status').textContent==='';
  },count);
  const features=await page.evaluate(async()=>(await qaMap.getSource('skycast-global').getData()).features.length);
  assert.equal(features,count);
}
for(const protocol of ['file','http']){
  test('Edge '+protocol+' cold and cached startup paints geography and temperature symbols with clouds off',async t=>{
    const {page,batches}=await start(t,protocol==='file'?file:origin);
    await rendered(page,78);
    assert.equal(batches(),3);
    await page.reload();
    await rendered(page,78);
    assert.equal(batches(),3);
    assert.equal(await page.locator('#cloud-toggle').getAttribute('aria-pressed'),'false');
  });
}
test('a slow second weather batch leaves the first 30 observations usable',async t=>{
  let resume;
  const gate=new Promise(resolve=>{resume=resolve;});
  const {page}=await start(t,file,{batch:n=>n===2?gate:undefined});
  try{
    await rendered(page,30);
    assert(await page.locator('#global-refresh').isDisabled());
  }finally{resume();}
  await rendered(page,78);
});
test('cold weather failure settles while the basemap and day/night remain usable',async t=>{
  const {page}=await start(t,file,{failWeather:true});
  await page.waitForFunction(()=>window.qaMap?.getLayer('skycast-night')&&
    qaMap.queryRenderedFeatures(undefined,{layers:['town']}).length>0&&
    !document.querySelector('#global-refresh').disabled&&!document.querySelector('#map-status').textContent);
  assert.match(await page.locator('#global-status').innerText(),/ไม่สำเร็จ/);
  assert.equal(await page.evaluate(()=>qaMap.queryRenderedFeatures(undefined,{layers:['skycast-temperatures']}).length),0);
});
test('style request failure settles with a map error while temperature data arrives',async t=>{
  const {page}=await start(t,origin,{failStyle:true});
  await page.waitForFunction(()=>/ไม่สำเร็จ|ไม่สามารถ/.test(document.querySelector('#map-status').textContent)&&
    document.querySelector('#global-status').textContent.includes('78/78'));
  assert(await page.locator('#temperature-toggle').isDisabled());
});

test('waiting for the optional cloud script cannot delay weather-map startup',async t=>{
  let resume;
  const holdClouds=new Promise(resolve=>{resume=resolve;});
  const {page}=await start(t,origin,{holdClouds});
  try{
    await rendered(page,78);
    assert(await page.locator('#cloud-toggle').isDisabled());
  }finally{resume();}
});
test('a silent MapLibre worker reaches an error even after style.load succeeds',async t=>{
  const {page}=await start(t,file,{silentWorker:true});
  await page.waitForFunction(()=>window.qaMap?.getLayer('skycast-temperatures')&&
    document.querySelector('#global-status').textContent.includes('78/78'));
  await page.waitForFunction(()=>document.querySelector('#map-status').textContent.includes('ไม่สามารถ'),null,{timeout:30000});
  assert(await page.locator('#temperature-toggle').isDisabled());
  assert.equal(await page.evaluate(()=>qaMap.queryRenderedFeatures(undefined,{layers:['skycast-temperatures']}).length),0);
});