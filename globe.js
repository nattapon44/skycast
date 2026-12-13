'use strict';
// A map selection is a draft until the user commits it through the existing load().
// Search/GPS and the map share the existing active location and forecast pipeline.
(() => {
 const VERSION='6.8.0', CACHE='skycast:globalTempCache:v2', BATCH=30;
 const anchors=[
 ['Bangkok',13.7563,100.5018],['Tokyo',35.6762,139.6503],['Seoul',37.5665,126.978],['Beijing',39.9042,116.4074],['Shanghai',31.2304,121.4737],['Taipei',25.033,121.5654],['Hong Kong',22.3193,114.1694],['Singapore',1.3521,103.8198],['Jakarta',-6.2088,106.8456],['Manila',14.5995,120.9842],['Hanoi',21.0278,105.8342],['Delhi',28.6139,77.209],['Mumbai',19.076,72.8777],['Dhaka',23.8103,90.4125],['Colombo',6.9271,79.8612],['Kathmandu',27.7172,85.324],['Karachi',24.8607,67.0011],['Ulaanbaatar',47.9184,106.9177],['Almaty',43.222,76.8512],['Tashkent',41.2995,69.2401],['Dubai',25.2048,55.2708],['Riyadh',24.7136,46.6753],['Tehran',35.6892,51.389],['Istanbul',41.0082,28.9784],['London',51.5074,-.1278],['Paris',48.8566,2.3522],['Berlin',52.52,13.405],['Rome',41.9028,12.4964],['Madrid',40.4168,-3.7038],['Oslo',59.9139,10.7522],['Reykjavik',64.1466,-21.9426],['Helsinki',60.1699,24.9384],['Warsaw',52.2297,21.0122],['Athens',37.9838,23.7275],['Moscow',55.7558,37.6173],['Cairo',30.0444,31.2357],['Casablanca',33.5731,-7.5898],['Dakar',14.7167,-17.4677],['Lagos',6.5244,3.3792],['Accra',5.6037,-.187],['Nairobi',-1.2921,36.8219],['Addis Ababa',8.9806,38.7578],['Kinshasa',-4.4419,15.2663],['Cape Town',-33.9249,18.4241],['Johannesburg',-26.2041,28.0473],['Antananarivo',-18.8792,47.5079],['New York',40.7128,-74.006],['Toronto',43.6532,-79.3832],['Chicago',41.8781,-87.6298],['Miami',25.7617,-80.1918],['Mexico City',19.4326,-99.1332],['Los Angeles',34.0522,-118.2437],['San Francisco',37.7749,-122.4194],['Vancouver',49.2827,-123.1207],['Denver',39.7392,-104.9903],['Anchorage',61.2181,-149.9003],['Honolulu',21.3099,-157.8581],['Nuuk',64.1835,-51.7216],['Havana',23.1136,-82.3666],['Panama City',8.9824,-79.5199],['Bogota',4.711,-74.0721],['Lima',-12.0464,-77.0428],['Sao Paulo',-23.5505,-46.6333],['Buenos Aires',-34.6037,-58.3816],['Santiago',-33.4489,-70.6693],['Manaus',-3.119,-60.0217],['Recife',-8.0476,-34.877],['Quito',-.1807,-78.4678],['Sydney',-33.8688,151.2093],['Melbourne',-37.8136,144.9631],['Perth',-31.9505,115.8605],['Darwin',-12.4634,130.8456],['Auckland',-36.8509,174.7645],['Suva',-18.1248,178.4501],['Port Moresby',-9.4438,147.1803],['Vladivostok',43.1155,131.8855],['Yakutsk',62.0355,129.6755],['Novosibirsk',55.0084,82.9357]
 ].map(([name,latitude,longitude],id)=>({id,name,latitude,longitude,rank:id%3===0?0:1}));
 // Cache IDs and DOM dataset strings must identify one of the fixed anchors.
 function anchorForId(value){
  const id=typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value)?Number(value):value;
  return typeof id==='number'&&Number.isInteger(id)&&id>=0&&id<anchors.length?anchors[id]:null;
 }
 let map,ready=false,focus=null,focusController,focusVersion=0,networkPromise,network=read(CACHE)||read('skycast:globalTempCache:v1'),networkChecked=false;
 const previews=new Map(), reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
 const messages=new Map();let summaryState=null,cardState=null;
 function message(selector,view){messages.set(selector,view);$(selector).textContent=view();}
 const status=view=>message('#map-status',view);
 const feature=(l,properties={})=>({type:'Feature',geometry:{type:'Point',coordinates:[l.longitude,l.latitude]},properties});
 const collection=features=>({type:'FeatureCollection',features});
 const coordinates=l=>`${Math.abs(l.latitude).toFixed(2)}°${l.latitude<0?'S':'N'} · ${Math.abs(l.longitude).toFixed(2)}°${l.longitude<0?'W':'E'}`;
 const same=(a,b)=>a&&b&&a.latitude===b.latitude&&a.longitude===b.longitude;
 const worldZoom=()=>Math.log2(Math.max($('#globe').clientWidth*.9,$('#globe').clientHeight*1.45)/512);
 function summary(l,data){summaryState=[l,data];const c=data?.current;if(!c)return;$('#location-summary').innerHTML='<b>◎ '+esc(displayName(l))+'</b><span>'+num(c.temperature_2m)+I18n.t('° · รู้สึกเหมือน ')+num(c.apparent_temperature)+I18n.t('°</span><span>☂ ฝน ')+num(data.daily?.precipitation_probability_max?.[0])+I18n.t('%</span><span>ความชื้น ')+num(c.relative_humidity_2m)+I18n.t('%</span><span>ลม ')+num(c.wind_speed_10m)+' km/h</span>';}
 function camera(l,world=false){if(!ready)return;const options={center:world?[0,12]:[l.longitude+360*Math.round((map.getCenter().lng-l.longitude)/360),l.latitude],zoom:world?worldZoom():3.2,bearing:0,pitch:0,duration:1100};if(reduced())map.jumpTo(options);else map.flyTo(options);}
 function showSelection(l,fly=true){focus=l;syncSave();if(!ready||!map.getLayer('skycast-selected-ring'))return;map.getSource('skycast-selected').setData(collection([feature(l)]));map.setPaintProperty('skycast-temperatures','text-opacity',.35);map.setPaintProperty('skycast-temperatures','icon-opacity',.35);if(fly)camera(l);clearTimeout(haloTimer);if(!reduced()){map.setPaintProperty('skycast-selected-ring','circle-radius',39);haloTimer=setTimeout(()=>{if(ready)map.setPaintProperty('skycast-selected-ring','circle-radius',30);},250);}}
 function clearFocus(){focusVersion++;focusController?.abort();focus=null;syncSave();$('#focus-card').hidden=true;if(ready&&map.getLayer('skycast-selected-dot')){map.getSource('skycast-selected').setData(collection([]));map.setPaintProperty('skycast-temperatures','text-opacity',1);map.setPaintProperty('skycast-temperatures','icon-opacity',1);}}
 function card(l,data=null,message=()=>I18n.t('กำลังโหลดอากาศ…'),retry=false){
 cardState=[l,data,message,retry];const box=$('#focus-card');box.hidden=false;
 const c=data?.current,d=data?.daily;if(data){summary(l,data);renderSaved();}
 box.innerHTML=I18n.template`<p class="eyebrow">สถานที่ที่เลือก</p><h3>${esc(displayName(l))}</h3><p class="focus-coords">${coordinates(l)}</p>${c?I18n.template`<div class="focus-temperature">${num(c.temperature_2m)}°<span>${condition(c.weather_code)[1]}</span></div><p>${condition(c.weather_code)[0]} · รู้สึกเหมือน ${num(c.apparent_temperature)}°</p><div class="focus-metrics"><span>ความชื้น <b>${num(c.relative_humidity_2m)}%</b></span><span>ลม <b>${num(c.wind_speed_10m)} km/h</b></span><span>ฝนปัจจุบัน <b>${num(c.precipitation,1)} mm</b></span><span>โอกาสฝนวันนี้ <b>${num(d?.precipitation_probability_max?.[0])}%</b></span></div><p class="focus-time">ข้อมูล ${timeLabel(c.time)} · ${esc(data.timezone||I18n.t('เวลาท้องถิ่น'))}</p>`:''}<p class="focus-message">${esc(message())}</p><div class="focus-actions">${retry?I18n.t('<button data-action="retry">ลองอีกครั้ง</button>'):''}<button class="primary" data-action="full">ดูพยากรณ์เต็ม ↓</button><button data-action="clear">ยกเลิกการเลือก</button><button data-action="save">${isSaved(l)?I18n.t('★ บันทึกแล้ว'):I18n.t('☆ บันทึกเมือง')}</button></div>`;
 }
 async function fetchJSON(q,signal){const r=await fetch('https://api.open-meteo.com/v1/forecast?'+q,{signal});if(!r.ok)throw Object.assign(Error('weather'),{status:r.status});return r.json();}
 async function preview(l,force=false){
 if(same(focus,l)&&focusController&&!force)return;
 const id=++focusVersion;focusController?.abort();focusController=new AbortController();const controller=focusController;
 showSelection(l);card(l);const k=key(l),full=cached(l),old=previews.get(k);let timeout;
 try{let data;if(!force&&full&&Date.now()-full.timestamp<TTL&&usable(full.data))data=full.data;else if(!force&&old&&Date.now()-old.timestamp<TTL)data=old.data;else{timeout=setTimeout(()=>controller.abort(),15000);data=await fetchJSON(new URLSearchParams({latitude:l.latitude,longitude:l.longitude,timezone:'auto',forecast_days:'1',current:'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m',daily:'temperature_2m_max,temperature_2m_min,precipitation_probability_max'}),controller.signal);if(!data.current||!valid(data.current.temperature_2m))throw Error('data');previews.set(k,{data,timestamp:Date.now()});if(previews.size>20)previews.delete(previews.keys().next().value);}
 if(id===focusVersion)card(l,data,()=>'');
 }catch{if(id===focusVersion)card(l,null,()=>I18n.t('โหลดอากาศของจุดนี้ไม่สำเร็จ กรุณาลองอีกครั้ง'),true);}finally{clearTimeout(timeout);if(id===focusVersion)focusController=null;}
 }
 function readings(entry){return (Array.isArray(entry?.points)?entry.points:[]).filter(p=>anchorForId(p?.id)&&valid(p.temperature));}
 function drawNetwork(){
  highlights();renderSaved();
  const points=readings(network);
  const badge=$('#temperature-status');
  badge.hidden=points.length===anchors.length;
  message('#temperature-status',()=>points.length?points.length+'/'+anchors.length:networkChecked?I18n.t('ไม่พร้อมใช้งาน'):'…');
  const source=map?.getSource('skycast-global');
  if(!source)return;
  const features=points.map(p=>{
   const anchor=anchorForId(p.id);
   return feature(anchor,{id:anchor.id,name:anchor.name,rank:anchor.rank,temperature:p.temperature,weatherCode:p.weatherCode,label:num(p.temperature)+'°'});
  });
  source.setData(collection(features));
 }
 async function batches(progress){
  const results=[];
  for(let start=0;start<anchors.length;start+=BATCH){
   const group=anchors.slice(start,start+BATCH);
   const query=new URLSearchParams({latitude:group.map(p=>p.latitude).join(','),longitude:group.map(p=>p.longitude).join(','),current:'temperature_2m,weather_code,precipitation,wind_speed_10m,wind_direction_10m,cloud_cover',forecast_days:'1'});
   try{
    const data=await fetchJSON(query,AbortSignal.timeout(20000));
    if(!Array.isArray(data)||data.length!==group.length)continue;
    results.push(...group.map((p,i)=>({...p,temperature:data[i]?.current?.temperature_2m,weatherCode:data[i]?.current?.weather_code,precipitation:data[i]?.current?.precipitation,wind:data[i]?.current?.wind_speed_10m,windDirection:data[i]?.current?.wind_direction_10m,cloudCover:data[i]?.current?.cloud_cover})));
    progress(results);
   }catch(error){if(error.status===429)break;}
  }
  return results;
 }
 async function loadNetwork(force=false){
  if(networkPromise)return networkPromise;
  const stamp=entry=>new Intl.DateTimeFormat(I18n.locale,{dateStyle:'short',timeStyle:'short'}).format(new Date(entry.timestamp));
  const report=()=>{drawNetwork();message('#global-status',()=>I18n.t('อุณหภูมิจาก')+' '+readings(network).length+'/'+anchors.length+' '+I18n.t('จุดทั่วโลก')+' · '+stamp(network));};
  if(!force&&network?.version===2&&readings(network).length===anchors.length&&Date.now()-network.timestamp<TTL){report();return;}
  $('#global-refresh').disabled=true;message('#global-status',()=>I18n.t('กำลังโหลดอุณหภูมิทั่วโลก…'));
  networkPromise=(async()=>{try{
   const previous=network;
   const points=await batches(partial=>{
    if(readings(previous).length||!readings({points:partial}).length)return;
    network={version:2,timestamp:Date.now(),points:partial.slice()};report();
   });
   const next={version:2,timestamp:Date.now(),points};
   const count=readings(next).length;
   networkChecked=true;
   if(count===anchors.length){network=next;save(CACHE,next);report();}
   else if(count&&readings(network).length!==anchors.length){network=next;report();}
   else{
    drawNetwork();
    message('#global-status',()=>readings(network).length?I18n.t('กำลังแสดงอุณหภูมิทั่วโลกที่บันทึกไว้')+' · '+stamp(network):I18n.t('โหลดอุณหภูมิทั่วโลกไม่สำเร็จ ยังแตะแผนที่เพื่อดูอากาศได้'));
   }
  }finally{$('#global-refresh').disabled=false;networkPromise=null;}})();return networkPromise;
 }
 document.addEventListener('skycast:location',e=>{focusVersion++;focusController?.abort();focusController=null;showSelection(e.detail);card(e.detail);});
 document.addEventListener('skycast:weather',e=>{const {location,data,stale}=e.detail;summary(location,data);renderSaved();if(same(focus,location))card(location,data,()=>stale?I18n.t('กำลังแสดงข้อมูลที่บันทึกไว้'):'');});
 $('#focus-card').addEventListener('click',e=>{const action=e.target.closest('[data-action]')?.dataset.action;if(action==='save'&&focus)toggleSaved(focus);else if(action==='clear')clearFocus();else if(action==='retry'&&focus)preview(focus,true);else if(action==='full'&&focus){load(focus);$('#weather').scrollIntoView({behavior:reduced()?'instant':'smooth',block:'start'});}});
 $('#world-reset').onclick=()=>camera(selected||DEFAULT,true);
 $('#global-refresh').onclick=()=>loadNetwork(true);

 const SAVED='skycast:saved:v1';let saved=(Array.isArray(read(SAVED))?read(SAVED):[]).filter(validLocation).slice(0,8),haloTimer,nightTimer,nightOn=true;
 const isSaved=l=>saved.some(p=>same(p,l));
 function syncSave(){const l=focus||selected;$('#save-current').textContent=isSaved(l)?I18n.t('★ บันทึกแล้ว'):I18n.t('☆ บันทึกสถานที่ที่เลือก');const b=$('#focus-card [data-action="save"]');if(b)b.textContent=isSaved(l)?I18n.t('★ บันทึกแล้ว'):I18n.t('☆ บันทึกเมือง');}
 function toggleSaved(l){if(!validLocation(l))return;let next;if(isSaved(l))next=saved.filter(p=>!same(p,l));else{if(saved.length>=8){message('#saved-status',()=>I18n.t('บันทึกได้สูงสุด 8 สถานที่ ลบสถานที่เดิมก่อนเพิ่มใหม่'));return;}next=[...saved,{id:l.id??null,name:l.name==='สถานที่ที่เลือก'?coordinates(l):l.name,latitude:l.latitude,longitude:l.longitude,context:l.context||'',timezone:l.timezone||previews.get(key(l))?.data?.timezone||cached(l)?.data?.timezone||''}];}try{localStorage.setItem(SAVED,JSON.stringify(next));saved=next;message('#saved-status',()=>'');}catch{message('#saved-status',()=>I18n.t('บันทึกสถานที่ไม่ได้ กรุณาตรวจสอบการอนุญาตพื้นที่เก็บข้อมูลของเบราว์เซอร์'));}renderSaved();syncSave();}
 function renderSaved(){$('#saved-places').innerHTML=saved.length?saved.map((l,i)=>{const n=network?.points?.find(p=>same(p,l)),c=cached(l),p=previews.get(key(l));const t=network&&Date.now()-network.timestamp<TTL?n?.temperature:null;const v=valid(t)?t:c&&Date.now()-c.timestamp<TTL?c.data?.current?.temperature_2m:p&&Date.now()-p.timestamp<TTL?p.data.current?.temperature_2m:null;return '<div class="saved-item"><button data-saved="'+i+'">★ '+esc(displayName(l))+(valid(v)?' '+num(v)+'°':'')+'</button><button data-remove="'+i+I18n.t('" aria-label="ลบ ')+esc(displayName(l))+'">×</button></div>';}).join(''):I18n.t('<p class="earth-caption">ยังไม่มีสถานที่ที่บันทึก · เลือกสถานที่แล้วกด ☆</p>');syncSave();}
 function highlights(){
  $('#earth-freshness').textContent=I18n.t('จากจุดสภาพอากาศที่ SKYCAST ติดตามทั่วโลก · ไม่ใช่สถิติสูงสุดของโลก')+(network?.timestamp&&Date.now()-network.timestamp>=TTL?I18n.t(' · กำลังแสดงข้อมูลที่บันทึกไว้'):'');
  const specs=[[I18n.t('ร้อนสุดจากจุดที่ติดตาม'),'temperature',1,'°C','🔥'],[I18n.t('เย็นสุดจากจุดที่ติดตาม'),'temperature',-1,'°C','❄'],[I18n.t('ฝนปัจจุบันสูงสุดจากจุดที่ติดตาม'),'precipitation',1,'mm','☂'],[I18n.t('ลมแรงสุดจากจุดที่ติดตาม'),'wind',1,'km/h','↗']];
  const points=(Array.isArray(network?.points)?network.points:[]).filter(p=>anchorForId(p?.id));
  const buttons=specs.map(([label,field,sign,unit,icon])=>{
   const p=points.filter(p=>valid(p[field])).reduce((best,p)=>!best||p[field]*sign>best[field]*sign?p:best,null);
   const button=document.createElement('button');button.type='button';button.className='earth-chip';
   if(p)button.dataset.highlight=String(anchorForId(p.id).id);else button.disabled=true;
   const caption=document.createElement('span');caption.textContent=icon+' '+label;
   const name=document.createElement('b');name.textContent=p?String(p.name??''):I18n.t('ไม่พร้อมใช้งาน');
   const value=document.createElement('strong');value.textContent=(p?num(p[field],field==='precipitation'?1:0):'—')+' ';
   const units=document.createElement('small');units.textContent=unit;value.append(units);
   button.append(caption,name,value);return button;
  });
  $('#earth-highlights').replaceChildren(...buttons);
 }
 $('#save-current').onclick=()=>toggleSaved(focus||selected);
 $('#saved-places').onclick=e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-remove'))toggleSaved(saved[Number(b.dataset.remove)]);else if(b.hasAttribute('data-saved'))load(saved[Number(b.dataset.saved)]);};
 $('#earth-highlights').onclick=e=>{const b=e.target.closest('[data-highlight]');if(b){const l=anchorForId(b.dataset.highlight);if(l){preview(l);$('#globe').scrollIntoView({behavior:reduced()?'instant':'smooth',block:'center'});}}};
 function updateNight(){if(!ready||document.hidden)return;try{map.getSource('skycast-night')?.setData(SkycastSolar.night());}catch{message('#night-status',()=>I18n.t('แสดงกลางวัน–กลางคืนไม่ได้ในขณะนี้'));}}
 function setupNight(){try{if(!map.getSource('skycast-night'))map.addSource('skycast-night',{type:'geojson',data:SkycastSolar.night()});const before=map.getStyle().layers.find(l=>l.type==='symbol')?.id;if(!map.getLayer('skycast-night'))map.addLayer({id:'skycast-night',type:'fill',source:'skycast-night',layout:{visibility:nightOn?'visible':'none'},paint:{'fill-color':'#0b1f3a','fill-opacity':.28,'fill-antialias':false}},before);clearInterval(nightTimer);nightTimer=setInterval(updateNight,60000);}catch{message('#night-status',()=>I18n.t('แสดงกลางวัน–กลางคืนไม่ได้ในขณะนี้'));}}
 $('#night-toggle').onclick=()=>{nightOn=!nightOn;$('#night-toggle').setAttribute('aria-pressed',String(nightOn));if(map?.getLayer('skycast-night'))map.setLayoutProperty('skycast-night','visibility',nightOn?'visible':'none');};
 const temperatures = $('#temperature-toggle');
 temperatures.onclick=()=>{
  const show = temperatures.getAttribute('aria-pressed') !== 'true';
  temperatures.setAttribute('aria-pressed',String(show));
  if(map?.getLayer('skycast-temperatures'))map.setLayoutProperty('skycast-temperatures','visibility',show?'visible':'none');
 };
 document.addEventListener('visibilitychange',updateNight);
 window.addEventListener('pagehide',()=>{clearInterval(nightTimer);clearTimeout(haloTimer);});
 window.addEventListener('pageshow',e=>{if(e.persisted&&ready){updateNight();nightTimer=setInterval(updateNight,60000);}});
 renderSaved();highlights();

 function localizeMapControls(){
  if(!map)return;
  map.getCanvas().setAttribute('aria-label',I18n.t('แผนที่โลกแบบโต้ตอบ ใช้ลูกศรเพื่อเลื่อน ปุ่มบวกและลบเพื่อซูม หรือค้นหาเมืองด้านบน'));
  for(const [selector,label] of [['.maplibregl-ctrl-zoom-in','ซูมเข้า'],['.maplibregl-ctrl-zoom-out','ซูมออก'],['.maplibregl-ctrl-attrib-button','แสดงที่มาแผนที่']]){const button=$('#globe '+selector);if(button){button.setAttribute('aria-label',I18n.t(label));button.title=I18n.t(label);}}
 }
 document.addEventListener('skycast:language',()=>{
  for(const [selector,view] of messages)$(selector).textContent=view();
  if(summaryState)summary(...summaryState);
  if(cardState&&!$('#focus-card').hidden)card(...cardState);
  renderSaved();highlights();localizeMapControls();
 });

 // Keep SDK assets local so a file: document never has to start a cross-origin module worker.
 function mapAsset(tag, url) {
  return new Promise((resolve,reject)=>{
   const el=document.createElement(tag);
   const finish=ok=>{clearTimeout(timer);el.onload=null;el.onerror=null;
    if(ok)resolve();else{el.remove();reject(Error('Map asset unavailable: '+url));}
   };
   const timer=setTimeout(()=>finish(false),15000);
   el.onload=()=>finish(true);el.onerror=()=>finish(false);
   if(tag==='link'){el.rel='stylesheet';el.href=url;}else el.src=url;
   document.head.append(el);
  });
 }
 // MapLibre routes worker tile requests through this protocol too. Preserve cancellation
 // on pan/style changes and apply the deadline through response-body consumption.
 function boundedBasemap(ml){
  const prefix='skycast-basemap://', origin='https://tiles.openfreemap.org/';
  ml.addProtocol('skycast-basemap',async(request,controller)=>{
   const url=request.url.slice(prefix.length);
   if(!url.startsWith(origin))throw Error('Unexpected basemap URL');
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
   const response=await fetch(url,{signal,headers:request.headers,credentials:'omit',cache:request.cache});
   if(!response.ok)throw Object.assign(Error('Basemap HTTP '+response.status),{status:response.status});
   const type=request.type;
   const data=await (type==='json'?response.json():type==='image'||type==='arrayBuffer'?response.arrayBuffer():response.text());
   return {data,cacheControl:response.headers.get('cache-control'),expires:response.headers.get('expires'),etag:response.headers.get('etag')};
  });
  return url=>({url:url.startsWith(origin)?prefix+url:url});
 }
 async function init(){
 const unavailable=()=>I18n.t('ไม่สามารถโหลดแผนที่โลกได้ในขณะนี้ · ใช้การค้นหาเมืองด้านบนได้');
 const loading=()=>I18n.t('กำลังโหลดแผนที่โลก…');
 let watchdog,checking=false,workerReady=false;
 function begin(){
  clearTimeout(watchdog);checking=true;workerReady=false;
  temperatures.disabled=true;$('#night-toggle').disabled=true;
  status(loading);watchdog=setTimeout(()=>status(unavailable),25000);
 }
 begin();
 try{
 const vendor='vendor/maplibre-'+VERSION+'/maplibre-gl';
 await Promise.all([mapAsset('link',vendor+'.css'),mapAsset('script',vendor+'.js')]);
 const ml=window.skycastMapLibre;
 map=new ml.Map({container:'globe',transformRequest:boundedBasemap(ml),style:'https://tiles.openfreemap.org/styles/liberty',center:[0,12],zoom:worldZoom(),minZoom:-3,maxZoom:12,attributionControl:false,renderWorldCopies:true,canvasContextAttributes:{antialias:true}});
 map.dragRotate.disable();map.touchZoomRotate.disableRotation();
 map.addControl(new ml.NavigationControl({showCompass:false}),'top-right');map.addControl(new ml.AttributionControl({compact:true}),'bottom-right');
 localizeMapControls();map.on('zoom',localizeMapControls);
 map.on('error',()=>status(()=>I18n.t('แผนที่บางส่วนโหลดไม่สำเร็จ · ยังใช้พยากรณ์ด้านล่างได้')));
 // A completed source and a painted basemap demonstrate that the worker is responding.
 // Other tiles, symbol fades and the optional satellite layer may still be busy.
 map.on('sourcedata',e=>{if(e.sourceId==='skycast-global'&&e.sourceDataType==='content')workerReady=true;});
 map.on('render',()=>{
  if(!checking||!workerReady||!ready||!map.getSource('skycast-global')||!map.isSourceLoaded('skycast-global'))return;
  const style=map.getStyle();
  const baseSources=Object.keys(style.sources).filter(id=>!id.startsWith('skycast-'));
  if(baseSources.length&&!baseSources.some(id=>map.isSourceLoaded(id))&&
     !map.queryRenderedFeatures().some(f=>baseSources.includes(f.source)))return;
  checking=false;clearTimeout(watchdog);temperatures.disabled=false;$('#night-toggle').disabled=!map.getLayer('skycast-night');
  const current=messages.get('#map-status');
  if(current===loading||current===unavailable)status(()=>'');
 });
 map.on('style.load',()=>{
 const firstStyle=!ready;
 if(!firstStyle)begin();
 map.setProjection({type:'mercator'});if(firstStyle)map.jumpTo({center:[0,12],zoom:worldZoom()});
 // Keep OpenFreeMap geography and attribution, with only the sea recolored.
 if(map.getLayer('water'))map.setPaintProperty('water','fill-color','#b6d9ec');
 const colors=[['cold','#d2e6ff','#4779ae'],['cool','#d3f0f4','#488891'],['mild','#edf3f5','#7b929d'],['warm','#fce4b9','#ae7730'],['hot','#f8c9b7','#b56343']];
 for(const [name,fill,border] of colors){if(map.hasImage('skycast-'+name))continue;const canvas=document.createElement('canvas');canvas.width=96;canvas.height=56;const ctx=canvas.getContext('2d');ctx.fillStyle=fill;ctx.strokeStyle=border;ctx.lineWidth=2;ctx.beginPath();ctx.roundRect(1,1,94,54,26);ctx.fill();ctx.stroke();map.addImage('skycast-'+name,ctx.getImageData(0,0,96,56),{pixelRatio:2});}
 if(!map.getSource('skycast-global'))map.addSource('skycast-global',{type:'geojson',data:collection([])});if(!map.getSource('skycast-selected'))map.addSource('skycast-selected',{type:'geojson',data:collection([])});
 if(!map.getLayer('skycast-temperatures'))map.addLayer({id:'skycast-temperatures',type:'symbol',source:'skycast-global',filter:['==',['get','rank'],0],layout:{'icon-image':['step',['get','temperature'],'skycast-cold',5,'skycast-cool',18,'skycast-mild',26,'skycast-warm',33,'skycast-hot'],'text-field':['get','label'],'text-font':['Noto Sans Regular'],'text-size':14,'text-padding':8,'icon-allow-overlap':false,'text-allow-overlap':false,'icon-text-fit':'both','icon-text-fit-padding':[4,7,4,7]},paint:{'text-color':['step',['get','temperature'],'#144879',15,'#0b1f3a',30,'#8a3c14']}});
 if(!map.getLayer('skycast-selected-ring'))map.addLayer({id:'skycast-selected-ring',type:'circle',source:'skycast-selected',paint:{'circle-radius':30,'circle-radius-transition':{duration:250},'circle-color':'#2563eb','circle-opacity':.23,'circle-stroke-width':3,'circle-stroke-color':'#2563eb'}});
 if(!map.getLayer('skycast-selected-dot'))map.addLayer({id:'skycast-selected-dot',type:'circle',source:'skycast-selected',paint:{'circle-radius':10,'circle-color':'#2563eb','circle-stroke-width':3,'circle-stroke-color':'#fff'}});
 map.setLayoutProperty('skycast-temperatures','visibility',temperatures.getAttribute('aria-pressed')==='true'?'visible':'none');
 ready=true;setupNight();
 drawNetwork();
 if(focus)showSelection(focus,firstStyle);
 const density=()=>{if(map.getLayer('skycast-temperatures'))map.setFilter('skycast-temperatures',map.getZoom()<2?['==',['get','rank'],0]:null);};
 density();
 // Satellite initialization cannot gate the base weather renderer.
 if(!firstStyle)return;
 const windButton=$('#wind-toggle');
 windButton.disabled=false;
 windButton.onclick=async()=>{
  windButton.disabled=true;
  try{
   await Promise.all(['wind-data.js','wind-layer.js','wind.js'].map(url=>mapAsset('script',url)));
   const toggleWind=SkycastWind.attach(map);
   windButton.onclick=toggleWind;windButton.disabled=false;toggleWind();
  }catch{
   $('#wind-panel').hidden=false;$('#wind-status').textContent=I18n.t('แสดงลมไม่ได้');
  }
 };
 mapAsset('script','clouds.js').then(()=>SkycastClouds.attach(map)).catch(()=>{
  const button=$('#cloud-toggle');button.disabled=true;button.setAttribute('aria-pressed','false');
 });
 map.on('resize',()=>{if(map.getZoom()<2)camera(null,true);});
 map.on('zoomend',density);
 map.on('click',e=>{if(!e.lngLat||!valid(e.lngLat.lat)||Math.abs(e.lngLat.lat)>90)return;const hit=map.queryRenderedFeatures(e.point,{layers:['skycast-temperatures']})[0];if(hit){const l=anchorForId(hit.properties.id);if(l)preview(l);}else{const longitude=((e.lngLat.lng+180)%360+360)%360-180;const l={latitude:e.lngLat.lat,longitude};preview({...l,name:'สถานที่ที่เลือก',context:coordinates(l)});}});
 map.on('mouseenter','skycast-temperatures',()=>map.getCanvas().style.cursor='pointer');map.on('mouseleave','skycast-temperatures',()=>map.getCanvas().style.cursor='');
 });
 }catch{clearTimeout(watchdog);status(()=>I18n.t('ไม่สามารถโหลดแผนที่โลกได้ในขณะนี้ · ใช้การค้นหาเมืองด้านบนได้'));}
 }
 const last=cached(selected||DEFAULT);if(last?.data)summary(selected||DEFAULT,last.data);
 init();loadNetwork();
})();

