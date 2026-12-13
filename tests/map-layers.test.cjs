const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {chromium} = require('playwright');

const origin = 'http://127.0.0.1:8801';
const root = path.join(__dirname, '..');
const styleUrl = 'https://tiles.openfreemap.org/styles/liberty';
const files = new Set(['index.html','style.css','app.js','i18n.js','globe.js','solar.js','clouds.js','ask-sky.js','vendor/maplibre-6.8.0/maplibre-gl.css','vendor/maplibre-6.8.0/maplibre-gl.js']);
for(const file of ['wind-data.js','wind-layer.js','wind.js'])files.add(file);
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
  await page.clock.setFixedTime(new Date(options.wind?'2026-12-12T18:10:00Z':'2024-04-11T17:00:00Z'));
  let batch=0;
  await page.context().route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(options.wind && url.hostname==='noaa-gfs-bdp-pds.s3.amazonaws.com'){
      options.requests=(options.requests||0)+1;
      const data=fs.readFileSync(path.join(__dirname,'fixtures/gfs-20261212-12z-f006-10m.grib2'));
      const headers={'Access-Control-Allow-Origin':'*'};
      if(url.pathname.endsWith('.idx')){
        const idx=['UGRD','VGRD','TMP'].map((p,i)=>(i+1)+':'+[0,data.readUInt32BE(12),data.length][i]+':d=2026121212:'+p+':10 m above ground:6 hour fcst:').join('\n');
        return route.fulfill({headers,contentType:'text/plain',body:idx});
      }
      return route.fulfill({status:206,headers,contentType:'application/octet-stream',body:data});
    }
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

async function verifyRenderedLayers(t,wind){
  const options={wind};
  const {page}=await openMap(t,options);
  assert.equal(options.requests||0,0);
  const frames=new Map();
  const triples=['000','100','110','010','011','001','101','111'];
  const keys=wind?triples.flatMap(k=>[k+'0',k+'1']):triples;
  const controls=['temperature','night','cloud',...(wind?['wind']:[])];
  for(const key of keys){
    for(const [i,id] of controls.entries()){
      const button=page.locator('#'+id+'-toggle'),on=key[i]==='1';
      if((await button.getAttribute('aria-pressed')==='true')!==on)await button.click();
    }
    if(key[2]==='1')await page.waitForFunction(()=>document.querySelector('#cloud-time').hasAttribute('datetime'));
    if(key[3]==='1'){
      await page.locator('.map-viewport').scrollIntoViewIfNeeded();
      await page.waitForFunction(()=>document.querySelector('#wind-valid').hasAttribute('datetime'));
      assert.equal(await page.locator('#wind-play').getAttribute('aria-pressed'),'false');
    }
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
    for(let i=0;i<controls.length;i++){
      if(key[i]==='1')continue;
      const other=frames.get(key.slice(0,i)+'1'+key.slice(i+1));
      let changed=0;
      for(let j=0;j<frame.length;j+=4)if(Math.abs(frame[j]-other[j])+Math.abs(frame[j+1]-other[j+1])+Math.abs(frame[j+2]-other[j+2])>15)changed++;
      assert(changed>20,'no rendered difference for '+key+' / layer '+i);
    }
  }
  if(wind)assert.equal(options.requests,2,'one cached NOAA snapshot across 16 states');
}
test('the three independent controls change WebGL pixels in every combination',t=>verifyRenderedLayers(t,false));
test('real NOAA particles change WebGL pixels in each of the 16 layer combinations',t=>verifyRenderedLayers(t,true));

function measureWindStrokes() {
  const canvas=document.createElement('canvas');
  canvas.style.cssText='width:96px;height:20px';
  canvas.width=96*devicePixelRatio;canvas.height=20*devicePixelRatio;
  document.body.append(canvas);
  const gl=canvas.getContext('webgl2',{antialias:false});
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(.5,.5,.5,1);
  const scale=gl.drawingBufferWidth/canvas.clientWidth;
  const bounds={getWest:()=>-180,getEast:()=>180,getNorth:()=>60,getSouth:()=>-60};
  const map={getBounds:()=>bounds,getCanvas:()=>canvas,getZoom:()=>2,on(){},off(){}};
  const u=new Float32Array(360*181),field={u,v:new Float32Array(u.length)};
  const layer=SkycastWindLayer.create(field,()=>false,()=>true,()=>{throw Error('wind shader');});
  const previous=Math.random,rows=[];
  layer.onAdd(map,gl);
  try {
    for(const [speed,span] of [[2,113],[5,113],[10,197],[16,152]]){
      u.fill(speed);
      // A single horizontal trail projected to 60 CSS pixels on neutral gray.
      const sx=2*60/96*(2*Math.PI*6371008.8)/(speed*7*12000);
      let width=0,mid=0,halo=0,peak=0,color=[];
      const samples=12;
      for(let phase=0;phase<samples;phase++){
        let n=0;
        Math.random=()=>n++<3 ? .5 : .8;
        layer.reset();gl.clear(gl.COLOR_BUFFER_BIT);
        const ty=2*(phase+.5)/samples/canvas.height;
        const mainMatrix=new Float32Array([sx,0,0,0,0,1,0,0,0,0,1,0,2*80/96-1-sx/2,ty-.5,0,1]);
        layer.render(gl,{defaultProjectionData:{mainMatrix}});
        const bytes=new Uint8Array(canvas.height*4);
        for(const x of [76,50]){
          gl.readPixels(x*scale,0,1,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
          for(let i=0;i<bytes.length;i+=4){
            const hi=Math.max(bytes[i],bytes[i+1],bytes[i+2]),lo=Math.min(bytes[i],bytes[i+1],bytes[i+2]);
            if(x===76){
              if(hi-lo>=span*.5)width++;
              if(lo>=145)halo++;
              if(hi-lo>peak){peak=hi-lo;color=Array.from(bytes.slice(i,i+3));}
            }
            else mid+=(hi-lo)/span;
          }
        }
      }
      rows.push({speed,color,width:width/(samples*scale),mid:mid/(samples*scale),halo:halo/(samples*scale)});
    }
    return {scale,range:[...gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE)],rows,error:gl.getError()};
  }finally{Math.random=previous;layer.onRemove(map,gl);canvas.remove();}
}

test('WebGL wind cores, four colors and halo stay visible at each touch-screen DPR',async()=>{
  const palette=[[40,62,153],[0,113,113],[205,88,8],[170,18,75]];
  for(const dpr of [1,2,3]){
    const page=await browser.newPage({hasTouch:true,isMobile:true,deviceScaleFactor:dpr});
    try{
      await page.addScriptTag({path:path.join(root,'wind-layer.js')});
      const result=await page.evaluate(measureWindStrokes);
      assert.equal(result.error,0);
      assert.equal(result.scale,dpr);
      for(const [i,row] of result.rows.entries()){
        const label=JSON.stringify({dpr,...row});
        assert(row.width>=1.5&&row.width<=1.8,label);
        assert(row.mid>1&&row.mid<row.width,label);
        assert(row.halo>.5&&row.halo<2,label);
        assert.equal(row.color.length,3);
        assert(row.color.every((c,j)=>Math.abs(c-palette[i][j])<12),label);
      }
    }finally{await page.close();}
  }
});

test('wind restores GPU drawing after style replacement and context loss, then releases the layer',async t=>{
  const options={wind:true};
  const {page,errors}=await openMap(t,options);
  await page.evaluate(()=>{
    const add=testMap.addLayer;
    window.windEvents=[];
    for(const type of ['remove','style.load','webglcontextlost','webglcontextrestored','error']){
      testMap.on(type,e=>windEvents.push([type,e.error?.message]));
    }
    window.windDraws=0;
    testMap.addLayer=function(layer,...args){
      if(layer.id==='skycast-wind'){
        const render=layer.render;
        layer.render=function(gl,...params){
          const draw=gl.drawArraysInstanced;
          gl.drawArraysInstanced=function(mode,first,count,instances){
            if(mode===gl.TRIANGLE_STRIP&&count===4&&instances>0)window.windDraws++;
            return draw.call(gl,mode,first,count,instances);
          };
          try{return render.call(this,gl,...params);}finally{gl.drawArraysInstanced=draw;}
        };
      }
      return add.call(this,layer,...args);
    };
  });
  await page.locator('#wind-toggle').click();await page.locator('.map-viewport').scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>windDraws>0);
  await page.evaluate(url=>{windDraws=0;testMap.setStyle(url,{diff:false});},styleUrl);
  await page.waitForFunction(()=>windDraws>0&&testMap.loaded());
  await page.evaluate(()=>new Promise(resolve=>{
    const canvas=testMap.getCanvas(),ext=canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    canvas.addEventListener('webglcontextlost',()=>setTimeout(()=>ext.restoreContext(),150),{once:true});
    canvas.addEventListener('webglcontextrestored',()=>{windDraws=0;resolve();},{once:true});
    ext.loseContext();
  }));
  try{await page.waitForFunction(()=>windDraws>0&&testMap.loaded(),null,{timeout:8000});}
  catch(err){throw Error(err.message+' '+JSON.stringify({errors,state:await page.evaluate(()=>({
    drawn:windDraws,loaded:testMap.loaded(),events:windEvents,layers:testMap.getStyle()?.layers.map(l=>l.id),
    wind:!!testMap.getLayer('skycast-wind'),status:document.querySelector('#wind-status').textContent
  }))}));}
  assert((await markerCounts(page)).rendered>0);
  assert.equal(options.requests,2);
  await page.locator('#wind-toggle').click();
  assert.equal(await page.evaluate(()=>!!testMap.getLayer('skycast-wind')),false);
  assert.deepEqual(errors,[]);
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

test('desktop panel sits below the map and folds; switching to a narrow viewport restores the timeline',async t=>{
  const {page}=await openMap(t);await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').hasAttribute('datetime'));
  const time=await page.locator('#cloud-time').getAttribute('datetime');
  assert(await page.locator('#cloud-panel').evaluate(panel=>
    getComputedStyle(panel).position==='static' &&
    panel.getBoundingClientRect().top>=document.querySelector('#globe').getBoundingClientRect().bottom-1));
  await page.locator('#cloud-fold').click();assert(await page.locator('#cloud-timeline').isHidden());
  await page.setViewportSize({width:390,height:844});await page.locator('#cloud-timeline').waitFor();
  assert.equal(await page.locator('#cloud-settings').getAttribute('aria-expanded'),'false');
  await page.setViewportSize({width:1440,height:900});
  await page.locator('.cloud-foot a').waitFor();assert(await page.locator('#cloud-fold').isVisible());
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),time);
});

test('both playback panels share a desktop row and never shrink or cover the map',async t=>{
  const {page,errors}=await openMap(t,{wind:true});
  const original=await page.locator('#globe').evaluate(e=>e.clientHeight);
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime);
  const full=await page.locator('#cloud-panel').boundingBox();
  await page.locator('#wind-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#wind-valid').dateTime);
  for(const width of [1440,1920,1040,1024,768,1440]){
    await page.setViewportSize({width,height:width===1920?1080:900});
    for(const language of ['th','en']){
      await page.locator('[data-language="'+language+'"]').click();
      for(const expanded of [false,true]){
        if(expanded){
          await page.locator('#cloud-settings').click();
          await page.locator('#wind-info').click();
        }
        await page.locator('.map-playback').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
        const result=await page.evaluate(()=>{
          const el=id=>document.getElementById(id),box=id=>el(id).getBoundingClientRect();
          const map=box('globe'),cloud=box('cloud-panel'),wind=box('wind-panel');
          const controls=['cloud-play','cloud-timeline','cloud-settings','wind-play','wind-info'];
          if(!el('cloud-options').hidden)controls.push('cloud-opacity');
          return {height:map.height,below:Math.min(cloud.top,wind.top)>=map.bottom-1,
            compact:Math.max(cloud.height,wind.height),width:cloud.width,
            side:Math.abs(wind.top-cloud.top)<1&&cloud.right<=wind.left+1,stack:cloud.bottom<=wind.top+1,
            overflow:['cloud-panel','wind-panel'].some(id=>el(id).scrollWidth>el(id).clientWidth+1),
            touch:controls.every(id=>{const r=box(id);return r.height>=44&&r.width>=44&&
              el(id).contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})};
        });
        const why=JSON.stringify({width,language,expanded,result});
        assert(result.below&&result.touch&&!result.overflow,why);
        assert.equal(result.height,original,why);
        assert(width>=1040?result.side:result.stack,why);
        if(width===1440)assert(result.width<full.width);
        if(!expanded&&width>=1040)assert(result.compact<=116,why);
      }
      await page.locator('#wind-info').click();await page.locator('#cloud-settings').click();
    }
  }
  assert.deepEqual(errors,[]);
});

for(const mobile of [true,false]){
  test('single-line Ask SKY and combined wind/cloud controls on '+(mobile?'mobile':'desktop'),async t=>{
    const options={mobile,wind:true};
    const {page,errors}=await openMap(t,options);
    await page.locator('#wind-toggle').click();
    await page.locator('#cloud-toggle').click();
    await page.waitForFunction(()=>['wind-valid','cloud-time'].every(id=>document.getElementById(id).dateTime));
    const sizes=mobile?[[320,568],[375,667],[390,844],[430,932],[568,320],[667,375],[844,390],[932,430]]:[[1440,900],[1920,1080]];
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height});
      for(const language of ['th','en']){
        await page.locator('[data-language="'+language+'"]').click();
        await page.locator('#wind-info').click();
        const data=await page.evaluate(async()=>{
          const el=s=>document.querySelector(s),rect=s=>el(s).getBoundingClientRect();
          const fab=el('#ask-launcher'),range=document.createRange();
          range.selectNodeContents(fab);
          const controls=['#wind-play','#wind-info','#wind-details a','.wind-scale','#global-refresh','#cloud-play','#cloud-timeline','#cloud-settings'];
          const blocked=[],small=[];
          for(const selector of controls){
            const r=rect(selector),b=fab.getBoundingClientRect();
            const previous=scrollY;
            let done;
            const scrolled=new Promise(resolve=>{done=resolve;window.addEventListener('scroll',done,{once:true});});
            window.scrollBy({top:r.top+r.height/2-b.top-b.height/2,behavior:'instant'});
            if(previous!==scrollY)await scrolled;else window.removeEventListener('scroll',done);
            const c=rect(selector);
            if(c.width<44||c.height<44)small.push(selector);
            if(selector==='.wind-scale'&&el(selector).scrollWidth>c.width+1)blocked.push('legend overflow');
            if(c.right>b.left&&c.left<b.right&&c.bottom>b.top&&c.top<b.bottom)blocked.push([selector,c.toJSON(),el(selector).closest('#cloud-body,.cloud-mobile-heading')?.style.cssText]);
          }
          el('#wind-panel').scrollIntoView({block:'center',behavior:'instant'});
          const b=fab.getBoundingClientRect(),wind=rect('#wind-panel'),cloud=rect('#cloud-panel');
          return {blocked,small,lines:range.getClientRects().length,label:fab.textContent,
            padding:b.width-range.getBoundingClientRect().width,right:innerWidth-b.right,bottom:innerHeight-b.bottom,
            overflow:document.documentElement.scrollWidth>innerWidth||['#wind-panel','.wind-bar','#cloud-panel'].some(s=>el(s).scrollWidth>el(s).clientWidth+1),
            below:wind.top>=rect('#globe').bottom-1,stacked:wind.top>=cloud.bottom-1,
            legend:Array.from(document.querySelectorAll('.wind-scale span'),s=>s.textContent),
            colors:new Set(Array.from(document.querySelectorAll('.wind-scale span:not(:first-child)'),s=>getComputedStyle(s,'::before').backgroundColor)).size,
            valid:el('#wind-valid').dateTime,run:el('#wind-run').dateTime,
            times:['#wind-valid','#wind-run'].map(s=>el(s).innerText),title:el('.wind-title strong').innerText};
        });
        const details=JSON.stringify({width,height,language,data});
        assert.equal(data.lines,1,details);assert.equal(data.label,'✦ Ask SKY');
        assert(data.padding>=26&&data.below&&!data.overflow&&(!mobile||data.stacked),details);
        assert.deepEqual(data.blocked,[],details);assert.deepEqual(data.small,[],details);
        assert.equal(data.right,mobile?14:22);assert.equal(data.bottom,mobile?16:20);
        assert.equal(data.colors,4);assert.deepEqual(data.legend,['km/h','<10','10–25','25–50','≥50']);
        assert.equal(data.run,'2026-12-12T12:00:00.000Z');assert.equal(data.valid,'2026-12-12T18:00:00.000Z');
        assert.equal(data.title,language==='th'?'ลมพยากรณ์ที่ 10 ม.':'Forecast wind at 10 m');
        assert.match(data.times[0],language==='th'?/13.*01:00 ICT \(UTC\+7\)/:/12.*18:00 UTC/);
        assert.match(data.times[1],language==='th'?/12.*19:00 ICT \(UTC\+7\)/:/12.*12:00 UTC/);
        await page.locator('#wind-info').click();
        assert(await page.locator('#wind-details').isHidden());
        assert((await page.locator('#wind-panel').boundingBox()).height<=112,details);
      }
    }
    assert.equal(options.requests,2);assert.deepEqual(errors,[]);
  });
}

test('wind playback, satellite controls and cleanup remain independent',async t=>{
  const options={wind:true,mobile:true};
  const {page,errors}=await openMap(t,options);
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime);
  assert.equal(options.requests||0,0);
  await page.locator('#wind-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#wind-valid').dateTime);
  const time=await page.locator('#cloud-time').getAttribute('datetime');
  await page.locator('#wind-play').click();
  assert.equal(await page.locator('#wind-play').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#cloud-time').getAttribute('datetime'),time);
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>!testMap.getLayer('skycast-infrared')&&testMap.getLayer('skycast-wind'));
  await page.locator('#wind-play').click();
  await page.locator('#cloud-toggle').click();
  await page.waitForFunction(()=>document.querySelector('#cloud-time').dateTime);
  await page.locator('#wind-toggle').click();
  assert(await page.evaluate(()=>!testMap.getLayer('skycast-wind')&&!!testMap.getLayer('skycast-infrared')));
  assert.equal(options.requests,2);assert.deepEqual(errors,[]);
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
