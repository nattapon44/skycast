'use strict';
// Set this to the manually deployed Worker URL ending in /ask. No credentials here.
const ASK_SKY_ENDPOINT = 'https://skycast-ask-sky.nattapon-su.workers.dev/ask';
(() => {
 let weather=null,place=selected||DEFAULT,history=[],controller=null,serial=0,retryQuestion='',restoreFocus;
 const panel=document.createElement('dialog');panel.id='ask-panel';panel.setAttribute('aria-labelledby','ask-title');panel.setAttribute('aria-modal','false');
 panel.innerHTML=`<div class="ask-header"><div><h2 id="ask-title">✦ Ask SKY</h2><p>อากาศตรงนี้ ถามฉันได้เลย</p><strong id="ask-location"></strong></div><button id="ask-close" aria-label="ปิด Ask SKY">×</button></div><div id="ask-log" role="log" aria-live="polite" aria-label="บทสนทนา Ask SKY"><div id="ask-welcome"><p>อยากรู้อะไรเกี่ยวกับอากาศตรงนี้?</p><div class="ask-prompts"><button>☔ ควรพกร่มไหม?</button><button>🏃 ช่วงไหนเหมาะออกไปวิ่ง?</button><button>👕 วันนี้ซักผ้าดีไหม?</button><button>🌤 พรุ่งนี้ดีกว่าวันนี้ไหม?</button></div></div></div><div class="ask-status-row"><p id="ask-status" role="status"></p><button id="ask-retry" hidden>ลองอีกครั้ง</button></div><form id="ask-form"><label class="sr-only" for="ask-question">คำถามเกี่ยวกับอากาศ สูงสุด 500 ตัวอักษร</label><input id="ask-question" maxlength="500" placeholder="ถามเรื่องอากาศตรงนี้…" autocomplete="off" required><button id="ask-send" type="submit" aria-label="ส่งคำถาม">ส่ง ↑</button></form><div class="ask-footer"><button id="ask-clear">ล้างบทสนทนา</button><span>ใช้ข้อมูล SKYCAST · พยากรณ์อาจเปลี่ยนแปลง</span></div><p class="ask-privacy">เมื่อส่งคำถาม ข้อความและพยากรณ์ของสถานที่นี้จะส่งไปยัง Cloudflare AI</p>`;
 const launcher=document.createElement('button');launcher.id='ask-launcher';launcher.textContent='✦ Ask SKY';launcher.setAttribute('aria-controls','ask-panel');launcher.setAttribute('aria-haspopup','dialog');
 const overlay=document.createElement('div');overlay.id='ask-overlay';
 overlay.append(launcher,panel);document.body.append(overlay);I18n.bindStatic(panel);
 const q=s=>panel.querySelector(s),samePlace=(a,b)=>a?.latitude===b?.latitude&&a?.longitude===b?.longitude;
 function label(l){return !l||l.name==='สถานที่ที่เลือก'||l.name==='ตำแหน่งปัจจุบัน'?`${num(l?.latitude,2)}°, ${num(l?.longitude,2)}°`:displayName(l);}
 let statusView=()=>'';
 function status(view){statusView=view;q('#ask-status').textContent=view();}
 function controls(){q('#ask-location').textContent='◎ '+label(place);q('#ask-send').disabled=!!controller||!weather||!ASK_SKY_ENDPOINT;q('.ask-prompts').querySelectorAll('button').forEach(b=>b.disabled=!!controller||!weather||!ASK_SKY_ENDPOINT);if(!ASK_SKY_ENDPOINT)status(()=>I18n.t('AI ยังไม่ได้เชื่อมต่อใน Local Preview'));else if(!weather)status(()=>I18n.t('รอข้อมูลพยากรณ์ของสถานที่นี้ก่อนถาม Ask SKY'));}
 function cancel(){q('#ask-status').removeAttribute('data-pending');serial++;controller?.abort();controller=null;q('#ask-retry').hidden=true;retryQuestion='';}
 function clear(){cancel();history=[];q('#ask-log').querySelectorAll('.ask-bubble').forEach(e=>e.remove());q('#ask-welcome').hidden=false;status(()=>'');controls();}
 function resize(){if(!panel.open)return;const v=window.visualViewport,keyboard=panel.dataset.keyboard==='true';panel.style.setProperty('--ask-available',`${keyboard?(v?.height||innerHeight):innerHeight}px`);panel.style.setProperty('--ask-top',`${keyboard?(v?.offsetTop||0):0}px`);}
 launcher.onclick=()=>{restoreFocus=document.activeElement;if(!panel.open)panel.show();resize();controls();const log=q('#ask-log');requestAnimationFrame(()=>{log.scrollTop=log.scrollHeight;});q('#ask-question').focus();};const closeButton=q('#ask-close');const closePanel=e=>{e?.preventDefault();q('#ask-question')?.blur();if(panel.open)panel.close();};closeButton.addEventListener('pointerdown',closePanel);closeButton.addEventListener('click',closePanel);panel.addEventListener('close',()=>restoreFocus?.focus());panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();panel.close();}});
 window.visualViewport?.addEventListener('resize',resize);window.addEventListener('resize',resize);const askQuestion=q('#ask-question');let keyboardResizeTimer;askQuestion.addEventListener('focus',()=>{panel.dataset.keyboard='true';resize();requestAnimationFrame(resize);clearTimeout(keyboardResizeTimer);keyboardResizeTimer=setTimeout(resize,300);});askQuestion.addEventListener('blur',()=>{clearTimeout(keyboardResizeTimer);delete panel.dataset.keyboard;resize();});
 // Blurring the input resizes the compact sheet and moves the button before click.
 panel.addEventListener('pointerdown',event=>{
  if(event.button===0 && document.activeElement===askQuestion &&
     matchMedia('(max-width:430px)').matches && event.target.closest('button')){
   event.preventDefault();
  }
 });
 function bubble(role,text){const p=document.createElement('p');p.className='ask-bubble '+role;p.textContent=text;p.setAttribute('aria-label',role==='user'?I18n.t('คุณ'):'Ask SKY');q('#ask-log').append(p);q('#ask-log').scrollTop=q('#ask-log').scrollHeight;q('#ask-welcome').hidden=true;return p;}

 function reveal(answer,signal,language){
  const log=q('#ask-log'),message=bubble('assistant','');
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){message.textContent=answer;log.scrollTop=log.scrollHeight;return Promise.resolve();}
  const chunks=typeof Intl.Segmenter==='function'?Array.from(new Intl.Segmenter(language,{granularity:'word'}).segment(answer),s=>s.segment):Array.from(answer);
  const batch=Math.max(4,Math.ceil(chunks.length/100));let index=0,follow=true,lastTop=log.scrollTop;
  log.setAttribute('aria-busy','true');
  return new Promise((resolve,reject)=>{let tick;
   const scroll=()=>{if(log.scrollTop<lastTop-1)follow=false;else if(log.scrollHeight-log.clientHeight-log.scrollTop<24)follow=true;lastTop=log.scrollTop;};
   const cleanup=()=>{clearTimeout(tick);log.removeEventListener('scroll',scroll);signal.removeEventListener('abort',abort);log.removeAttribute('aria-busy');};
   const abort=()=>{cleanup();message.remove();reject(new DOMException('Cancelled','AbortError'));};
   const step=()=>{if(signal.aborted){abort();return;}const end=Math.min(index+batch,chunks.length);message.textContent+=chunks.slice(index,end).join('');index=end;if(follow){log.scrollTop=log.scrollHeight;lastTop=log.scrollTop;}if(index===chunks.length){message.textContent=answer;cleanup();resolve();}else tick=setTimeout(step,30);};
   log.addEventListener('scroll',scroll,{passive:true});signal.addEventListener('abort',abort,{once:true});tick=setTimeout(step,30);
  });
 }
 const number=n=>valid(n)?n:null;
 function context(){const {data,savedAt,stale}=weather,c=data.current,h=data.hourly,d=data.daily;
 const fields=(source,list,i)=>Object.fromEntries(list.map(k=>[k,number(i===undefined?source[k]:source[k]?.[i])]));
 const current={time:c.time,...fields(c,['temperature_2m','apparent_temperature','weather_code','relative_humidity_2m','precipitation','wind_speed_10m','cloud_cover'])};
 const hourly=h.time.map((time,i)=>({time,i})).filter(x=>x.time>=c.time.slice(0,13)+':00').slice(0,24).map(({time,i})=>({time,...fields(h,['temperature_2m','apparent_temperature','precipitation_probability','precipitation','weather_code','wind_speed_10m','uv_index'],i)}));
 const daily=d.time.slice(0,7).map((date,i)=>({date,...fields(d,['temperature_2m_min','temperature_2m_max','precipitation_probability_max','precipitation_sum','weather_code','uv_index_max'],i),sunrise:d.sunrise?.[i]||null,sunset:d.sunset?.[i]||null}));
 return {location:{name:label(place),latitude:place.latitude,longitude:place.longitude,timezone:data.timezone},current,hourly,daily,fetchedAt:new Date(savedAt).toISOString(),stale:!!stale||Date.now()-savedAt>TTL};
 }
 async function ask(text,retry=false){text=text.trim();if(controller||!text||text.length>500)return;if(!weather||!ASK_SKY_ENDPOINT){controls();return;}const id=++serial;const ctrl=new AbortController();controller=ctrl;q('#ask-retry').hidden=true;const payload={question:text,language:I18n.language,...context(),askedAt:new Date().toISOString(),history:history.slice(-8).map(m=>({...m,content:m.content.slice(0,m.role==='user'?500:1500)}))};if(!retry)bubble('user',text);q('#ask-question').value='';controls();status(()=>I18n.t('✦ Ask SKY กำลังดูพยากรณ์...'));q('#ask-status').setAttribute('data-pending','');const timer=setTimeout(()=>ctrl.abort(),30000);
 try{const response=await fetch(ASK_SKY_ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:ctrl.signal,credentials:'omit'});if(!response.ok)throw Error(response.status===429?'limit':'unavailable');const body=await response.json();if(typeof body.answer!=='string'||!body.answer.trim()||body.answer.length>5000)throw Error('data');if(id!==serial)return;clearTimeout(timer);q('#ask-status').removeAttribute('data-pending');status(()=>'');await reveal(body.answer,ctrl.signal,payload.language);if(id!==serial)return;history.push({role:'user',content:text},{role:'assistant',content:body.answer});history=history.slice(-8);status(()=>weather.stale?I18n.t('คำตอบใช้ข้อมูลพยากรณ์ที่บันทึกไว้'):'');retryQuestion='';
 }catch(error){if(id!==serial)return;retryQuestion=text;status(()=>error.message==='limit'?I18n.t('Ask SKY ถึงขีดจำกัดการใช้งาน กรุณารอสักครู่แล้วลองอีกครั้ง'):I18n.t('Ask SKY ใช้งานไม่ได้ชั่วคราว แต่ข้อมูลพยากรณ์ปกติยังใช้งานได้'));q('#ask-retry').hidden=false;}finally{clearTimeout(timer);if(id===serial){q('#ask-status').removeAttribute('data-pending');controller=null;controls();}}
 }
 q('#ask-form').onsubmit=e=>{e.preventDefault();ask(q('#ask-question').value);};q('.ask-prompts').onclick=e=>{if(e.target.matches('button'))ask(e.target.textContent);};q('#ask-retry').onclick=()=>ask(retryQuestion,true);q('#ask-clear').onclick=clear;
 document.addEventListener('skycast:location',e=>{const changed=!samePlace(place,e.detail);cancel();weather=null;place=e.detail;if(changed)clear();controls();});
 document.addEventListener('skycast:weather',e=>{if(!samePlace(place,e.detail.location))return;weather=e.detail;place=e.detail.location;status(()=>e.detail.stale?I18n.t('กำลังใช้ข้อมูลพยากรณ์ที่บันทึกไว้'):'');controls();});
 document.addEventListener('skycast:language',()=>{
  q('#ask-status').textContent=statusView();q('#ask-location').textContent='◎ '+label(place);
  q('#ask-log').querySelectorAll('.ask-bubble.user').forEach(p=>p.setAttribute('aria-label',I18n.t('คุณ')));
  resize();
 });
 const initial=cached(place);if(initial&&usable(initial.data)&&$('#weather').getAttribute('aria-busy')==='false')weather={data:initial.data,savedAt:initial.timestamp,stale:Date.now()-initial.timestamp>TTL};controls();
})();
