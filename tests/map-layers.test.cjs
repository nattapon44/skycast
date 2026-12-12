const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

const origin = 'http://127.0.0.1:8801';
const root = path.join(__dirname, '..');
const styleUrl = 'https://tiles.openfreemap.org/styles/liberty';
const files = new Set(['index.html','style.css','app.js','i18n.js','globe.js','solar.js','clouds.js','ask-sky.js','vendor/maplibre-6.8.0/maplibre-gl.css','vendor/maplibre-6.8.0/maplibre-gl.js']);
const style = {
  version:8,
  sources:{places:{type:'geojson',data:{type:'FeatureCollection',features:[
    {type:'Feature',properties:{name:'Test City'},geometry:{type:'Point',coordinates:[14,48]}}
  ]}}},
  layers:[
    {id:'land',type:'background',paint:{'background-color':'#dbeaf3'}},
    {id:'city',type:'symbol',source:'places',minzoom:3,layout:{'text-field':['get','name'],'text-font':['Arial'],'text-size':16}}
  ]
};
let browser;
before(async()=>{browser=await chromium.launch({channel:'chrome',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});});
after(async()=>{await browser?.close();});

// Production MapLibre renders real WebGL symbols. Only the basemap and weather data are fixtures.
async function openMap(t, options={}) {
  const page=await browser.newPage({viewport:options.mobile?{width:390,height:844}:{width:1440,height:900},isMobile:!!options.mobile,hasTouch:!!options.mobile,reducedMotion:'reduce'});
  t.after(()=>page.close());
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const png=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=1536;c.height=644;
    const ctx=c.getContext('2d');ctx.fillStyle='#696969';ctx.fillRect(0,0,c.width,c.height);
    return c.toDataURL().split(',')[1];
  }),'base64');
  await page.clock.setFixedTime(new Date('2024-04-11T17:00:00Z'));
  let batch=0;
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin){
      const name=url.pathname.slice(1)||'index.html';
      if(name==='clouds.js' && options.noClouds)return route.abort();
      if(files.has(name))return route.fulfill({path:path.join(root,name)});
    }
    if(url.href===styleUrl)return route.fulfill({json:style});
    if(url.hostname==='api.open-meteo.com'){
      const latitudes=url.searchParams.get('latitude').split(',');
      if(latitudes.length>1){
        batch++;
        if(options.failBatch?.(batch))return route.fulfill({status:503,body:''});
        return route.fulfill({json:latitudes.map((_,i)=>({current:{temperature_2m:(i*7)%45-4}}))});
      }
    }
    if(url.hostname==='nowcoast.noaa.gov'){
      if(url.searchParams.get('REQUEST')==='GetMap')return route.fulfill({contentType:'image/png',body:png});
      return route.fulfill({contentType:'text/xml',body:'<WMS_Capabilities><Layer><Name>global_longwave_imagery_mosaic</Name><Dimension name="time" units="ISO8601">2024-04-11T16:00:00Z,2024-04-11T17:00:00Z</Dimension></Layer></WMS_Capabilities>'});
    }
    return route.abort();
  });
  async function ready(){
    await page.waitForFunction(()=>!document.querySelector('#temperature-toggle').disabled && !document.querySelector('#global-refresh').disabled);
    // Capture the real map through its public camera method without a production test hook.
    await page.evaluate(async()=>{
      const proto=window.skycastMapLibre.Map.prototype;
      const original=proto.jumpTo;
      proto.jumpTo=function(...args){window.testMap=this;return original.apply(this,args);};
      try{document.querySelector('#world-reset').click();}finally{proto.jumpTo=original;}
    });
  }
  await page.goto(origin);await ready();
  return {page,errors,ready};
}

async function markerCounts(page) {
  return page.evaluate(async()=>({
    data:(await testMap.getSource('skycast-global').getData()).features.length,
    rendered:new Set(testMap.queryRenderedFeatures(undefined,{layers:['skycast-temperatures']}).map(f=>f.properties.id)).size
  }));
}

test('cached weather markers still render if the optional satellite script fails to load',async t=>{
  const options={};
  const {page,ready,errors}=await openMap(t,options);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('skycast:globalTempCache:v2')).points.length),78);
  options.noClouds=true;
  await page.reload();await ready();
  await page.waitForFunction(()=>testMap.queryRenderedFeatures(undefined,{layers:['skycast-temperatures']}).length>0);
  assert.equal((await markerCounts(page)).data,78);
  assert(await page.locator('#cloud-toggle').isDisabled());
  assert.deepEqual(errors,[]);
});

test('successful temperature batches render on a cold start and refresh restores all 78',async t=>{
  const options={failBatch:n=>n===2};
  const {page}=await openMap(t,options);
  await page.waitForFunction(()=>testMap.queryRenderedFeatures(undefined,{layers:['skycast-temperatures']}).length>0);
  assert.equal((await markerCounts(page)).data,48);
  assert.equal(await page.locator('#temperature-status').innerText(),'48/78');
  await page.locator('#global-refresh').click();
  await page.waitForFunction(()=>document.querySelector('#temperature-status').hidden && !document.querySelector('#global-refresh').disabled);
  assert.equal((await markerCounts(page)).data,78);
  options.failBatch=()=>true;
  await page.locator('#global-refresh').click();
  await page.waitForFunction(()=>!document.querySelector('#global-refresh').disabled);
  assert.equal((await markerCounts(page)).data,78);
  assert.match(await page.locator('#global-status').innerText(),/บันทึกไว้/);
});

test('the three independent controls change WebGL pixels in every combination',async t=>{
  const {page}=await openMap(t);
  const frames=new Map();
  for(const key of ['000','100','110','010','011','001','101','111']){
    for(const [i,id] of ['temperature','night','cloud'].entries()){
      const button=page.locator('#'+id+'-toggle'),on=key[i]==='1';
      if((await button.getAttribute('aria-pressed')==='true')!==on)await button.click();
    }
    if(key[2]==='1')await page.waitForFunction(()=>document.querySelector('#cloud-time').hasAttribute('datetime'));
    await page.evaluate(()=>testMap.jumpTo({center:[0,0],zoom:1.25}));
    await page.waitForFunction(()=>testMap.loaded()&&!testMap.isMoving());
    const result=await page.evaluate(()=>new Promise(resolve=>{
      testMap.once('render',()=>{
        const c=document.createElement('canvas');c.width=256;c.height=144;
        const ctx=c.getContext('2d');ctx.drawImage(testMap.getCanvas(),0,0,c.width,c.height);
        const q=id=>testMap.queryRenderedFeatures(undefined,{layers:[id]}).length;
        resolve({pixels:Array.from(ctx.getImageData(0,0,c.width,c.height).data),markers:q('skycast-temperatures'),night:q('skycast-night')});
      });
      testMap.triggerRepaint();
    }));
    assert.equal(result.markers>0,key[0]==='1',key);
    assert.equal(result.night>0,key[1]==='1',key);
    frames.set(key,Buffer.from(result.pixels));
  }
  for(const [key,frame] of frames){
    for(let i=0;i<3;i++){
      if(key[i]==='1')continue;
      const other=frames.get(key.slice(0,i)+'1'+key.slice(i+1));
      let changed=0;
      for(let j=0;j<frame.length;j+=4)if(Math.abs(frame[j]-other[j])+Math.abs(frame[j+1]-other[j+1])+Math.abs(frame[j+2]-other[j+2])>15)changed++;
      assert(changed>20,'no rendered difference for '+key+' / layer '+i);
    }
  }
});

test('all 78 anchors render when individually in view at city zoom',async t=>{
  const {page}=await openMap(t);
  const result=await page.evaluate(async()=>{
    const m=testMap,features=(await m.getSource('skycast-global').getData()).features,missing=[];
    const fills=[[210,230,255],[211,240,244],[237,243,245],[252,228,185],[248,201,183]];
    const checked=new Set(),wrongColors=[];
    for(const f of features){
      const center=f.geometry.coordinates;
      await new Promise(resolve=>{m.once('idle',resolve);m.jumpTo({center,zoom:6});});
      const hits=m.queryRenderedFeatures(m.project(center),{layers:['skycast-temperatures']});
      if(!hits.some(hit=>hit.properties.id===f.properties.id))missing.push(f.properties.name);
      const band=[5,18,26,33].filter(cut=>f.properties.temperature>=cut).length;
      if(checked.has(band))continue;
      checked.add(band);
      const matchingPixels=await new Promise(resolve=>{
        m.once('render',()=>{
          const c=document.createElement('canvas');c.width=48;c.height=40;
          const glCanvas=m.getCanvas(),ctx=c.getContext('2d'),p=m.project(center),ratio=m.getPixelRatio();
          ctx.drawImage(glCanvas,(p.x-24)*ratio,(p.y-20)*ratio,48*ratio,40*ratio,0,0,48,40);
          const rgba=ctx.getImageData(0,0,48,40).data;
          let count=0;
          for(let i=0;i<rgba.length;i+=4){
            if(fills[band].every((v,k)=>Math.abs(v-rgba[i+k])<=2))count++;
          }
          resolve(count);
        });
        m.triggerRepaint();
      });
      if(matchingPixels<10)wrongColors.push(f.properties.name);
    }
    return {missing,wrongColors,bands:checked.size};
  });
  assert.equal((await markerCounts(page)).data,78);
  assert.deepEqual(result,{missing:[],wrongColors:[],bands:5});
});

test('style replacement restores selected symbols, city labels, visibility and cloud time',async t=>{
  const {page,errors}=await openMap(t);
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').hasAttribute('datetime'));
  await page.locator('#night-toggle').click();
  await page.evaluate(()=>{
    const center=[14,48];testMap.jumpTo({center,zoom:5});
    testMap.fire('click',{lngLat:{lng:14,lat:48},point:testMap.project(center)});
    testMap.jumpTo({center,zoom:5});
  });
  const shown=await page.locator('#cloud-time').getAttribute('datetime');
  await page.evaluate(url=>testMap.setStyle(url,{diff:false}),styleUrl);
  await page.waitForFunction(()=>testMap.loaded()&&testMap.getLayer('skycast-infrared')&&document.querySelector('#cloud-time').hasAttribute('datetime'));
  const result=await page.evaluate(()=>{
    const hits=id=>testMap.queryRenderedFeatures(undefined,{layers:[id]}).length;
    return {night:hits('skycast-night'),selected:hits('skycast-selected-dot'),ring:hits('skycast-selected-ring'),city:hits('city'),markers:hits('skycast-temperatures'),zoom:testMap.getZoom()};
  });
  assert.equal(result.night,0);assert.equal(result.zoom,5);
  for(const key of ['selected','ring','city','markers'])assert(result[key]>0,key);
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),shown);
  await page.locator('[data-action=clear]').click();
  await page.waitForFunction(()=>!testMap.queryRenderedFeatures(undefined,{layers:['skycast-selected-dot']}).length);
  assert.deepEqual(errors,[]);
});

for (const mobile of [false,true]) {
  test('Ask SKY floats independently of document scroll on '+(mobile?'mobile':'desktop'),async t=>{
    const {page}=await openMap(t,{mobile});
    await page.locator('#cloud-toggle').click();
    await page.locator('#cloud-settings').click();
    await page.locator('#cloud-opacity').waitFor();
    const sizes=mobile?[[390,844],[390,730],[390,844],[844,390]]:[[1440,900]];
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height});
      const result=await page.evaluate(async()=>{
        const root=document.scrollingElement, overlay=document.querySelector('#ask-overlay');
        const button=document.querySelector('#ask-launcher'),main=document.querySelector('main');
        const stage=document.querySelector('.world-stage');
        window.scrollTo(0,0);
        const extent=root.scrollHeight, contentTop=main.offsetTop;
        overlay.hidden=true;
        const independent=root.scrollHeight===extent && main.offsetTop===contentTop;
        overlay.hidden=false;
        const max=extent-root.clientHeight;
        const positions=[0,stage.getBoundingClientRect().top-32,max/2,max].map(top=>{
          window.scrollTo({top,behavior:'instant'});
          const r=button.getBoundingClientRect();
          return {x:r.x,y:r.y,w:r.width,h:r.height,scroll:window.scrollY,body:document.body.scrollTop,
            hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===button,
            contentBehind:document.elementsFromPoint(r.left+8,r.top+r.height/2).some(e=>main.contains(e))};
        });
        const obstructed=[];
        for(const el of document.querySelectorAll('#cloud-play,#cloud-timeline,#cloud-opacity,#cloud-settings,.cloud-provider,#cloud-view,#global-refresh,#globe .maplibregl-ctrl button,#globe .maplibregl-ctrl-attrib a')){
          const bounds=el.getBoundingClientRect();
          if(!bounds.width||!bounds.height)continue;
          const fab=button.getBoundingClientRect();
          const previous=scrollY;
          let onScroll;
          const scrolled=new Promise(resolve=>{onScroll=resolve;window.addEventListener('scroll',onScroll,{once:true});});
          window.scrollBy({top:bounds.top+bounds.height/2-fab.top-fab.height/2,behavior:'instant'});
          // The test clock virtualizes animation frames. Wait for the browser's actual scroll event.
          if(scrollY!==previous)await scrolled;else window.removeEventListener('scroll',onScroll);
          const r=el.getBoundingClientRect();
          if(Math.max(r.left,fab.left)<Math.min(r.right,fab.right)&&Math.max(r.top,fab.top)<Math.min(r.bottom,fab.bottom))
            obstructed.push({control:el.id||el.className,rect:r.toJSON(),launcher:fab.toJSON(),
              parentStyle:el.parentElement.getAttribute('style'),parentWidth:el.parentElement.offsetWidth});
        }
        return {positions,independent,obstructed,rootMount:overlay.parentNode===document.body&&overlay.contains(button)&&!main.contains(overlay)};
      });
      assert(result.rootMount&&result.independent);
      assert(result.positions.some(p=>p.contentBehind),'page content should pass beneath the launcher');
      assert(result.positions[3].scroll>result.positions[1].scroll&&result.positions[1].scroll>0);
      for(const p of result.positions){
        assert.equal(p.body,0);assert(p.hit);assert(p.h>=44);
        assert.equal(width-p.x-p.w,mobile?14:22);assert.equal(height-p.y-p.h,mobile?16:20);
      }
      assert.deepEqual(result.obstructed,[]);
    }
    await page.locator('#ask-launcher').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='ask-question');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='ask-launcher');
  });
}


test('mobile satellite bar keeps observations and controls below the canvas in both orientations',async t=>{
  const {page,errors}=await openMap(t,{mobile:true});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').hasAttribute('datetime'));
  for(const [width,height] of [[320,568],[375,667],[390,844],[430,932],[568,320],[667,375],[844,390],[932,430]]){
    await page.setViewportSize({width,height});
    for(const language of ['en','th']){
      await page.locator('[data-language="'+language+'"]').click();
      for(const expanded of [false,true]){
        if(expanded)await page.locator('#cloud-settings').click();
        const layout=await page.evaluate(()=>{
          const el=id=>document.getElementById('cloud-'+id);
          const panel=el('panel'),box=panel.getBoundingClientRect(),map=document.querySelector('#globe').getBoundingClientRect();
          const fab=document.querySelector('#ask-launcher').getBoundingClientRect();
          const controls=['play','timeline','settings',...(el('options').hidden?[]:['opacity'])].map(id=>el(id).getBoundingClientRect());
          return {position:getComputedStyle(panel).position,top:box.top,mapBottom:map.bottom,height:box.height,
            overflow:panel.scrollWidth>panel.clientWidth+1||document.documentElement.scrollWidth>innerWidth,
            touch:controls.every(r=>r.height>=44&&r.width>=44),
            clear:[...controls,el('time').getBoundingClientRect()].every(r=>
              r.right<=fab.left||r.bottom<=fab.top||r.top>=fab.bottom||r.left>=fab.right),
            shown:el('time').dateTime,settingsOpen:!el('options').hidden,
            credit:!!el('options').querySelector('a[href*="www.ospo.noaa.gov"]')};
        });
        assert.equal(layout.position,'static');assert(layout.top>=layout.mapBottom-1);
        assert.equal(layout.settingsOpen,expanded);assert(layout.credit&&layout.shown);
        assert(layout.clear&&layout.touch&&!layout.overflow,JSON.stringify({width,height,language,layout}));
        if(!expanded)assert(layout.height>=80&&layout.height<=101,'compact height '+layout.height);
      }
      await page.locator('#cloud-settings').click();
    }
  }
  await page.locator('#cloud-play').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime==='2024-04-11T16:00:00Z');
  await page.locator('#cloud-play').click();
  assert.equal(await page.locator('#cloud-play').getAttribute('data-playing'),'false');
  await page.locator('#cloud-timeline').focus();await page.keyboard.press('End');
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime==='2024-04-11T17:00:00Z');
  await page.locator('#cloud-settings').click();
  await page.locator('#cloud-opacity').focus();await page.keyboard.press('Home');
  assert.equal(await page.evaluate(()=>testMap.getPaintProperty('skycast-infrared','raster-opacity')),0.1);
  assert.deepEqual(errors,[]);
});

test('desktop panel floats and folds; switching to a narrow viewport restores the timeline',async t=>{
  const {page}=await openMap(t);await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').hasAttribute('datetime'));
  const time=await page.locator('#cloud-time').getAttribute('datetime');
  assert.equal(await page.locator('#cloud-panel').evaluate(p=>getComputedStyle(p).position),'absolute');
  await page.locator('#cloud-fold').click();assert(await page.locator('#cloud-timeline').isHidden());
  await page.setViewportSize({width:390,height:844});await page.locator('#cloud-timeline').waitFor();
  assert.equal(await page.locator('#cloud-settings').getAttribute('aria-expanded'),'false');
  await page.setViewportSize({width:1440,height:900});
  await page.locator('.cloud-foot a').waitFor();assert(await page.locator('#cloud-fold').isVisible());
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),time);
});

test('mobile satellite rows use the available width and refresh stays tappable beside Ask SKY',async t=>{
  const {page}=await openMap(t,{mobile:true});
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime);
  for(const [width,height] of [[320,568],[375,667],[390,844],[430,932],[568,320],[667,375],[844,390],[932,430]]){
    await page.setViewportSize({width,height});
    for(const language of ['th','en']){
      await page.locator('[data-language="'+language+'"]').click();
      const result=await page.evaluate(async()=>{
        const el=s=>document.querySelector(s),rect=s=>el(s).getBoundingClientRect();
        const settle=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        el('#cloud-panel').scrollIntoView({block:'center',behavior:'instant'});
        await settle();
        const panel=rect('#cloud-panel'),gear=rect('#cloud-settings'),track=rect('#cloud-timeline');
        const time=el('#cloud-time'),text=document.createRange();text.selectNodeContents(time);
        const mark=el('.cloud-provider');
        const fullWidth=Math.abs(track.right-gear.right)<1 && Math.abs(panel.right-gear.right-12)<1 &&
          Math.abs(track.left-rect('#cloud-play').right-12)<1;
        const endpoints=['#cloud-start','#cloud-end'].every(s=>rect(s).height>0 && el(s).dateTime);
        const singleLine=text.getClientRects().length===1;
        const refresh=el('#global-refresh'),fab=rect('#ask-launcher');
        window.scrollBy({top:refresh.getBoundingClientRect().top+refresh.offsetHeight/2-fab.top-fab.height/2,behavior:'instant'});
        await settle();
        const r=refresh.getBoundingClientRect();
        const tappable=[r.left+2,r.right-2].every(x=>document.elementFromPoint(x,r.top+r.height/2)===refresh);
        return {fullWidth,endpoints,singleLine,tappable,credit:mark.offsetHeight>=44&&mark.href.includes('ospo.noaa.gov'),
          observed:time.dateTime,title:el('.cloud-mobile-caption strong').textContent};
      });
      assert.deepEqual(result,{fullWidth:true,endpoints:true,singleLine:true,tappable:true,credit:true,
        observed:'2024-04-11T17:00:00Z',title:language==='th'?'ภาพเมฆดาวเทียม':'Satellite Clouds'},
        JSON.stringify({width,height,language,result}));
    }
  }
});
