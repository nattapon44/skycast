const {test,afterEach}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const data=require('../wind-data.js'),field=require('../wind-layer.js');
const run=Date.UTC(2026,11,12,12),now=run+6.1*3600000,lead=6;
const buf=fs.readFileSync(path.join(__dirname,'fixtures/gfs-20261212-12z-f006-10m.grib2'));
const split=buf.readUInt32BE(12);
const exact=b=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);
// Public NOAA/NCEP GFS 1p00 20261212/12 f006, original consecutive 10 m U and V records.
// Independent Unidata NetCDF grid values, row-major 90°N to 90°S.
const text=['1:0:d=2026121212:TMP:surface:6 hour fcst:',
 '2:200:d=2026121212:UGRD:10 m above ground:6 hour fcst:',
 '3:'+(200+split)+':d=2026121212:VGRD:10 m above ground:6 hour fcst:',
 '4:'+(200+buf.length)+':d=2026121212:TMP:surface:6 hour fcst:'].join('\n');
const original=global.fetch;
afterEach(()=>{global.fetch=original;});
function provider(range,idx=text){
 const calls=[];global.fetch=async(url,opts)=>{
  calls.push({url,opts});
  if(url.endsWith('.idx'))return new Response(idx,{headers:{'Content-Type':'text/plain'}});
  return range(opts);
 };return calls;
}
const response=(body=buf,headers={})=>new Response(body,{status:206,headers:{'Content-Type':'application/octet-stream',...headers}});
const load=()=>data.load(now,new AbortController().signal);
test('NOAA 10 m GRIB and verified wind at the Thailand grid point',async()=>{
 const calls=provider(()=>response());const s=await load();
 assert.equal(calls.length,2);assert.equal(calls[1].opts.headers.Range,'bytes=200-'+(199+buf.length));assert.equal(s.valid,run+6*3600000);
 const at=76*360+101;assert(Math.abs(s.u[at]+.9011157)<.0001);assert(Math.abs(s.v[at]-1.1280347)<.0001);
 assert(s.u instanceof Float32Array&&s.v.length===65160);
});
test('decode rejects truncation, malformed sizes, wrong flags, grid, template, bitmap, component, level and run',()=>{
 const u=buf.subarray(0,split);assert.throws(()=>data.decode(exact(u.subarray(0,-1)),run,lead,2));
 for(const offset of [0,7,12,16,37+32,37+54,37+71,109+10,109+22,143+10,143+22,192+5,split-1]){
  const b=Buffer.from(u);b[offset]^=1;assert.throws(()=>data.decode(exact(b),run,lead,2),'offset '+offset);
 }
 assert.throws(()=>data.decode(exact(u),run,3,2));assert.throws(()=>data.decode(exact(u),run+3600000,lead,2));
 assert.throws(()=>data.decode(exact(buf.subarray(split)),run,6,2));
});
test('strict index offsets, duplicate fields and time identity',()=>{
 for(const input of [text.replace('2:200','2:0'),text.replaceAll('2026121212','2026121218'),text.replace('VGRD','UGRD'),text.replace('2:200','2:NaN'),text.replace(/4:\d+:/,'4:99999999:')])
  assert.throws(()=>data.ranges(input,{run,lead}));
});
test('oversize header/stream, incorrect Content-Range, short body and unexpected HTTP 200',async()=>{
 for(const factory of [()=>response(buf,{'content-length':'44000000'}),()=>response(Buffer.alloc(buf.length+1)),()=>response(buf,{'content-range':'bytes 100-110/500'}),()=>response(buf.subarray(1)),()=>new Response('whole file')]){
  provider(factory);await assert.rejects(load);
 }
});
test('UTC midnight discovery, unavailable run and bounded provider failure',async()=>{
 const at=Date.UTC(2026,11,13,1);const list=data.candidates(at);
 assert.deepEqual(list.map(x=>new Date(x.run).getUTCHours()),[18,12]);assert.deepEqual(list.map(x=>x.lead),[6,12]);
 for(const [status,max] of [[404,2],[429,1],[503,1]]){
  let n=0;global.fetch=async()=>{n++;return new Response(null,{status});};await assert.rejects(load);assert.equal(n,max);
 }
});
test('cancelling an active snapshot aborts its request',async()=>{
 const c=new AbortController();let pending;
 global.fetch=(url,opts)=>new Promise((resolve,reject)=>{pending=opts.signal;pending.addEventListener('abort',()=>reject(pending.reason));});
 const result=data.load(now,c.signal);c.abort();await assert.rejects(result);assert(pending.aborted);
});
test('an incompletely published index permits one previous run, mismatched forecast time does not',async()=>{
 for(const [idx,attempts] of [[text.split('\n').slice(0,3).join('\n'),2],[text.replaceAll('6 hour fcst','9 hour fcst'),1]]){
  let calls=0;
  global.fetch=async()=>++calls===1?new Response(idx,{headers:{'Content-Type':'text/plain'}}):new Response(null,{status:404});
  await assert.rejects(load);assert.equal(calls,attempts);
 }
});
test('freshness is governed by run and valid UTC, including hard expiry',()=>{
 const s={run,valid:run+6*3600000};assert.equal(data.freshness(s,now),'fresh');
 assert.equal(data.freshness(s,s.valid+3*3600000),'stale');assert.equal(data.freshness(s,s.valid+7*3600000),'expired');
 assert.equal(data.freshness(s,s.valid-1),'expired');
});
test('year rollover advances valid time and keeps the previous UTC cycle until publication delay passes',()=>{
 const midnight=Date.UTC(2027,0,1),hour=3600000;
 const previous=midnight-6*hour;
 assert.deepEqual(data.candidates(midnight-1)[0],{run:previous,valid:midnight-3*hour,lead:3});
 assert.deepEqual(data.candidates(midnight)[0],{run:previous,valid:midnight,lead:6});
 assert.deepEqual(data.candidates(midnight+3*hour),[
  {run:midnight,valid:midnight+3*hour,lead:3},
  {run:previous,valid:midnight+3*hour,lead:9}
 ]);
});
test('bilinear vectors, latitude ordering, seam, calm and missing corners',()=>{
 const u=new Float32Array(65160),v=u.slice(),s={u,v},out=[];
 for(let j=0;j<181;j++)for(let i=0;i<360;i++){u[j*360+i]=Math.cos(i*Math.PI/180);v[j*360+i]=90-j;}
 assert(field.sample(s,180.5,14.25,out));assert.equal(out[1],14.25);
 const a=[...out];field.sample(s,-179.5,14.25,out);assert.deepEqual(out,a);
 field.sample(s,359.5,0,out);const b=out[0];field.sample(s,-.5,0,out);assert.equal(out[0],b);
 u[90*360+1]=NaN;assert(!field.sample(s,.5,0,out));assert(field.sample(s,0,0,out));
 v.fill(0);u.fill(0);assert(field.sample(s,0,0,out));assert.equal(Math.hypot(...out),0);
 for(const [east,north] of [[1,0],[-1,0],[0,1],[0,-1],[0,0]]){
  assert(field.advance(0,0,east,north,60,out));assert.equal(Math.sign(out[0]),east);assert.equal(Math.sign(out[1]),north);
 }
 assert(!field.advance(0,85,0,100,1000,out));
});

test('wind tears down every owned GPU object and map listener exactly once',()=>{
 const previous=global.matchMedia;global.matchMedia=()=>({matches:false});
 try{
  const live=new Set(),listeners=new Map();
  const map={on:(name,fn)=>listeners.set(name,fn),off:(name,fn)=>{assert.equal(listeners.get(name),fn);listeners.delete(name);}};
  const gl={getParameter:()=>null,getShaderParameter:()=>true,getProgramParameter:()=>true,getUniformLocation:()=>({})};
  for(const type of ['Shader','Program','Buffer','VertexArray']){
   gl['create'+type]=()=>{const obj={type};live.add(obj);return obj;};
   gl['delete'+type]=obj=>{assert.equal(obj.type,type);assert(live.delete(obj));};
  }
  for(const op of ['shaderSource','compileShader','attachShader','linkProgram','bindVertexArray','bindBuffer',
   'bufferData','bufferSubData','enableVertexAttribArray','vertexAttribPointer','vertexAttribDivisor'])gl[op]=()=>{};
  const layer=field.create({},()=>false,()=>false,()=>assert.fail('wind setup'));
  layer.onAdd(map,gl);assert.equal(live.size,3);assert.equal(listeners.size,2);
  layer.onRemove(map,gl);layer.dispose();
  assert.equal(live.size,0);assert.equal(listeners.size,0);
 }finally{if(previous)global.matchMedia=previous;else delete global.matchMedia;}
});

test('on a high refresh display wind waits for its deadline and cancels pending callbacks on removal',t=>{
 let now=100,callbacks=0,paints=0,playing=true;
 const pending=new Map();
 const temporary={
  document:{timeline:{get currentTime(){return now;}}},
  matchMedia:()=>({matches:true}),
  requestAnimationFrame:fn=>{pending.set(++callbacks,fn);return callbacks;},
  cancelAnimationFrame:id=>pending.delete(id)
 };
 for(const [name,value] of Object.entries(temporary)){
  const original=Object.getOwnPropertyDescriptor(globalThis,name);
  Object.defineProperty(globalThis,name,{value,configurable:true});
  t.after(()=>{if(original)Object.defineProperty(globalThis,name,original);else delete globalThis[name];});
 }
 t.mock.method(performance,'now',()=>now);
 const map={on(){},off(){},triggerRepaint(){paints++;},getZoom:()=>2,
  getBounds:()=>({getWest:()=>-180,getEast:()=>180,getNorth:()=>60,getSouth:()=>-60}),
  getCanvas:()=>({width:390,clientWidth:390,clientHeight:600})};
 const gl=new Proxy({}, {get:()=>()=>true});
 const layer=field.create({u:new Float32Array(65160),v:new Float32Array(65160)},()=>playing,()=>true,()=>assert.fail('shader setup'));
 const render=()=>layer.render(gl,{defaultProjectionData:{mainMatrix:[]}});
 layer.onAdd(map,gl);
 render();assert.equal(pending.size,1);assert.equal(paints,0);
 for(let tick=1;tick<=7;tick++){
  now=100+tick*1000/240;
  const [id,fn]=pending.entries().next().value;
  pending.delete(id);fn(now);
  assert.equal(paints,tick===7?1:0);
 }
 now=100+1000/30;render();assert.equal(pending.size,1);
 playing=false;layer.resume();assert.equal(pending.size,0);
 render();assert.equal(pending.size,0);
 playing=true;layer.resume();render();assert.equal(pending.size,1);
 layer.onRemove(map,gl);assert.equal(pending.size,0);
});
