'use strict';
const SkycastWind = (() => {
  const hour=3600000;
  function attach(map) {
    const el=id=>document.getElementById('wind-'+id);
    const button=el('toggle'),panel=el('panel'),motion=matchMedia('(prefers-reduced-motion: reduce)');
    let enabled=false,playing=!motion.matches,inView=false,lost=false,active=null,cached=null,layer=null;
    let message='',expiry,refresh,lastAttempt=-Infinity,disposed=false;
    const visible=()=>enabled&&inView&&!document.hidden&&!lost;
    const launcher=document.getElementById('ask-launcher');
    const scale=panel.querySelector('.wind-scale');
    function fitLegend(){
      if(!enabled||!launcher)return;
      const box=scale.getBoundingClientRect(),fab=launcher.getBoundingClientRect();
      const crosses=box.top<fab.bottom&&box.bottom>fab.top&&fab.width>0;
      const available=crosses?Math.floor(fab.left-box.left-8):Infinity;
      scale.style.maxWidth=available<380?Math.max(0,available)+'px':'';
      scale.classList.toggle('compact',available<202);
    }
    function paint(){
      button.setAttribute('aria-pressed',String(enabled));panel.hidden=!enabled;
      el('play').disabled=!layer;
      el('play').setAttribute('aria-label',I18n.t(playing?'หยุดภาพลม':'เล่นภาพลม'));
      el('play').setAttribute('aria-pressed',String(playing));
      const stale=layer&&SkycastWindData.freshness(cached,Date.now())==='stale';
      el('status').textContent=[message,stale?'แสดงข้อมูลลมรอบก่อน':''].filter(Boolean).map(I18n.t).join(' · ');
      const thai=I18n.language==='th';
      const format=new Intl.DateTimeFormat(I18n.locale,{month:'short',day:'numeric',hour:'2-digit',
        minute:'2-digit',hourCycle:'h23',timeZone:thai?'Asia/Bangkok':'UTC'});
      for(const key of ['run','valid']){
        const time=el(key);
        if(layer&&cached){
          time.dateTime=new Date(cached[key]).toISOString();
          time.textContent=format.format(cached[key])+(thai?' ICT (UTC+7)':' UTC');
        }else{time.textContent='—';time.removeAttribute('datetime');}
      }
    }
    function remove(){
      if(map.getLayer('skycast-wind'))map.removeLayer('skycast-wind');
      layer?.dispose();layer=null;
    }
    function install(){
      if(!enabled||lost||!cached||!map.getLayer('skycast-temperatures')||SkycastWindData.freshness(cached,Date.now())==='expired')return;
      if(map.getLayer('skycast-wind'))return;
      layer?.dispose();
      const field=cached;
      const next=SkycastWindLayer.create(field,()=>playing,visible,()=>{
        if(layer===next){remove();message='แสดงลมไม่ได้';paint();}
      });
      layer=next;
      const before=map.getStyle().layers.find(l=>l.type==='symbol')?.id;
      try{map.addLayer(next,before);map.triggerRepaint();}
      catch{remove();message='แสดงลมไม่ได้';}
    }
    function cancel(){active?.abort();active=null;}
    function getSnapshot(now,signal) {
      // A file: document cannot launch a sibling-file Worker in default Edge.
      // Use the same bounded reader on that origin, without relaxing its security settings.
      if(location.protocol==='file:')return SkycastWindData.load(now,signal);
      return new Promise((resolve,reject)=>{
        const worker=new Worker('wind-data.js');
        function finish(fn,value){clearTimeout(timer);signal.removeEventListener('abort',abort);worker.terminate();fn(value);}
        const abort=()=>finish(reject,new DOMException('Cancelled','AbortError'));
        const timer=setTimeout(()=>finish(reject,Error('Wind load timeout')),16000);
        signal.addEventListener('abort',abort,{once:true});
        worker.onerror=()=>finish(reject,Error('Wind worker unavailable'));
        worker.onmessage=({data})=>data.snapshot?finish(resolve,data.snapshot):finish(reject,Error(data.error));
        worker.postMessage(now);
      });
    }
    async function check(){
      clearTimeout(refresh);
      if(!enabled)return;
      const now=Date.now(),state=SkycastWindData.freshness(cached,now);
      if(state==='expired'&&cached){remove();cached=null;}
      if(cached)install();
      paint();
      // No timer while hidden/off-screen. Recheck freshness when returning.
      if(!visible())return;
      refresh=setTimeout(check,3*hour-(now%(3*hour))+100);
      if(state==='fresh'||active)return;
      if(now-lastAttempt<60000){message='ข้อมูลลมไม่พร้อมใช้งาน';paint();return;}
      lastAttempt=now;
      const task=new AbortController();active=task;message='กำลังโหลดลมพยากรณ์…';paint();
      try{
        const snapshot=await getSnapshot(now,task.signal);
        if(active!==task)return;
        remove();cached=snapshot;clearTimeout(expiry);
        expiry=setTimeout(()=>{cached=null;if(enabled){remove();check();}},Math.max(1,snapshot.valid+6*hour+1-Date.now()));
        message='';install();
      }catch{if(active===task)message='ข้อมูลลมไม่พร้อมใช้งาน';}
      finally{if(active===task){active=null;paint();}}
    }
    function visibility(){
      if(!visible())clearTimeout(refresh);
      layer?.resume();if(enabled){check();map.triggerRepaint();}
    }
    const observer=new IntersectionObserver(entries=>{inView=entries[0].isIntersecting;visibility();});
    observer.observe(map.getCanvas());
    function toggle(){
      enabled=!enabled;
      if(enabled){playing=!motion.matches;check();}
      else{if(active)lastAttempt=-Infinity;cancel();clearTimeout(refresh);remove();message='';paint();}
    }
    function play(){playing=!playing;layer?.resume();map.triggerRepaint();paint();}
    function reduced(){if(motion.matches){playing=false;layer?.resume();map.triggerRepaint();paint();}}
    function restore(){if(!disposed&&enabled&&!lost){install();paint();}}
    function contextLost(){lost=true;layer?.dispose();layer=null;visibility();}
    function contextRestored(){lost=false;restore();visibility();}
    function leave(){if(enabled)toggle();}
    function dispose(){
      disposed=true;leave();observer.disconnect();clearTimeout(expiry);cached=null;
      layout.disconnect();
      events.abort();map.off('style.load',restore);map.off('webglcontextlost',contextLost);
      map.off('webglcontextrestored',contextRestored);map.off('remove',dispose);
    }
    const events=new AbortController(),opts={signal:events.signal};
    const layout=new ResizeObserver(fitLegend);
    layout.observe(panel);
    window.addEventListener('scroll',fitLegend,{...opts,passive:true});
    window.addEventListener('resize',fitLegend,opts);
    window.visualViewport?.addEventListener('resize',fitLegend,opts);
    el('play').addEventListener('click',play,opts);
    el('info').addEventListener('click',()=>{
      const details=el('details');
      details.hidden=!details.hidden;
      el('info').setAttribute('aria-expanded',String(!details.hidden));
    },opts);
    motion.addEventListener('change',reduced,opts);document.addEventListener('visibilitychange',visibility,opts);
    document.addEventListener('skycast:language',paint,opts);window.addEventListener('pagehide',leave,opts);
    map.on('style.load',restore);map.on('webglcontextlost',contextLost);map.on('webglcontextrestored',contextRestored);map.on('remove',dispose);
    return toggle;
  }
  return {attach};
})();
