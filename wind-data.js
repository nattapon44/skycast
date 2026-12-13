'use strict';
// Narrow GRIB2 reader for the NCEP regular 1° instantaneous GFS 10 m product.
const SkycastWindData = (() => {
  const nx=360, ny=181, cells=nx*ny, hour=3600000, limit=1048576;
  const origin='https://noaa-gfs-bdp-pds.s3.amazonaws.com';
  function requireValue(ok, reason) { if (!ok) throw new Error(reason); }
  function signed(n,bits) { const sign=2**(bits-1); return n>=sign ? sign-n : n; }
  function unpack(s,data) {
    const count=s.getUint32(31), order=s.getUint8(47), extra=s.getUint8(48);
    requireValue(s.getUint32(5)===cells && s.getUint16(9)===3 &&
      s.getUint8(20)===0 && s.getUint8(21)===1 && s.getUint8(22)===0 &&
      count>0 && count<=cells && order===2 && extra>=1 && extra<=4,'Unsupported wind packing');
    const ref=s.getFloat32(11), binary=2**signed(s.getUint16(15),16), decimal=10**-signed(s.getUint16(17),16);
    requireValue(Number.isFinite(ref) && binary>0 && decimal>0 && Number.isFinite(binary*decimal),'Invalid scales');
    let bit=40;
    function read(width) {
      requireValue(width<=32 && bit+width<=data.byteLength*8,'Invalid packed field');
      let value=0;
      while (width) {
        const offset=bit%8, take=Math.min(8-offset,width);
        value=value*2**take+((data.getUint8(bit>>>3) >>> (8-offset-take)) & ((1<<take)-1));
        bit+=take; width-=take;
      }
      return value;
    }
    const first=read(extra*8), second=read(extra*8), minimum=signed(read(extra*8),extra*8);
    function groups(width) {
      const values=new Uint32Array(count);
      for(let j=0;j<count;j++) values[j]=read(width);
      bit=Math.ceil(bit/8)*8;
      return values;
    }
    const bases=groups(s.getUint8(19)), widths=groups(s.getUint8(36)), lengths=groups(s.getUint8(46));
    const out=new Float32Array(cells);
    let index=0,prev=0,prev2=0;
    for (let g=0;g<count;g++) {
      const width=widths[g]+s.getUint8(35);
      const n=g===count-1?s.getUint32(42):s.getUint32(37)+lengths[g]*s.getUint8(41);
      requireValue(width<=32 && n<=cells-index,'Invalid group dimensions');
      for(let j=0;j<n;j++) {
        const delta=bases[g]+read(width)+minimum;
        const value=index===0?first:index===1?second:delta+2*prev-prev2;
        const wind=(ref+value*binary)*decimal;
        requireValue(Number.isSafeInteger(value) && Number.isFinite(wind) && Math.abs(wind)<=150,'Invalid wind component');
        out[index++]=wind; prev2=prev; prev=value;
      }
    }
    requireValue(index===cells && Math.ceil(bit/8)===data.byteLength,'Wind group length mismatch');
    return out;
  }
  function decode(buffer,run,lead,component) {
    requireValue(buffer.byteLength>=180 && buffer.byteLength<=limit,'Wind message size');
    const d=new DataView(buffer);
    requireValue(d.getUint32(0)===0x47524942 && d.getUint8(6)===0 && d.getUint8(7)===2 &&
      d.getUint32(8)===0 && d.getUint32(12)===buffer.byteLength &&
      d.getUint32(buffer.byteLength-4)===0x37373737,'Invalid GRIB2 message');
    let pos=16;
    function section(id,exact) {
      requireValue(pos+5<=buffer.byteLength-4,'Truncated section');
      const n=d.getUint32(pos);
      requireValue(d.getUint8(pos+4)===id && n>=5 && pos+n<=buffer.byteLength-4 &&
        (!exact||n===exact),'Unexpected GRIB2 section');
      const view=new DataView(buffer,pos,n); pos+=n; return view;
    }
    const t=section(1,21);
    const reference=new Date(run);
    requireValue(t.getUint16(5)===7 && t.getUint8(11)===1 && t.getUint16(12)===reference.getUTCFullYear() &&
      t.getUint8(14)===reference.getUTCMonth()+1 && t.getUint8(15)===reference.getUTCDate() &&
      t.getUint8(16)===reference.getUTCHours() && t.getUint8(17)===0 && t.getUint8(18)===0,'Unexpected forecast run');
    const g=section(3,72);
    requireValue(g.getUint8(5)===0 && g.getUint32(6)===cells && g.getUint8(10)===0 && g.getUint16(12)===0 &&
      g.getUint32(30)===nx && g.getUint32(34)===ny && g.getUint32(38)===0 &&
      g.getUint32(42)===0xffffffff && g.getUint32(46)===90000000 && g.getUint32(50)===0 &&
      g.getUint8(54)===48 && signed(g.getUint32(55),32)===-90000000 &&
      g.getUint32(59)===359000000 && g.getUint32(63)===1000000 && g.getUint32(67)===1000000 &&
      g.getUint8(71)===0,'Unsupported wind grid or scanning mode');
    const v=section(4,34);
    requireValue(v.getUint16(5)===0 && v.getUint16(7)===0 && v.getUint8(9)===2 &&
      v.getUint8(10)===component && [2,3].includes(component) && v.getUint8(17)===1 &&
      v.getUint32(18)===lead && v.getUint8(22)===103 && v.getUint8(23)===0 &&
      v.getUint32(24)===10 && v.getUint8(28)===255,'Wind parameter, level or time mismatch');
    const packing=section(5,49);
    requireValue(section(6,6).getUint8(5)===255,'Unsupported missing-value bitmap');
    const data=section(7);
    requireValue(pos===buffer.byteLength-4,'Trailing GRIB2 data');
    return unpack(packing,data);
  }

  function candidates(now) {
    const valid=Math.floor(now/(3*hour))*3*hour;
    const first=Math.floor((now-3*hour)/(6*hour))*6*hour;
    return [first,first-6*hour].map(run=>({run,valid,lead:(valid-run)/hour}));
  }
  function key(run) { return new Date(run).toISOString().slice(0,13).replace(/[-T]/g,''); }
  function ranges(text,{run,lead}) {
    requireValue(text.length<=131072,'Index size');
    const lines=text.trimEnd().split(/\r?\n/);
    requireValue(lines.length<=4096,'Too many index entries');
    const records=lines.map((line,i)=>{
      const [id,offset,date,param,level,time]=line.split(':');
      requireValue(Number(id)===i+1 && /^\d+$/.test(offset) && Number.isSafeInteger(Number(offset)) &&
        date==='d='+key(run),'Invalid wind index');
      return {offset:Number(offset),param,level,time};
    });
    requireValue(records[0]?.offset===0 && records.every((r,i)=>!i||r.offset>records[i-1].offset),'Unordered wind index');
    return ['UGRD','VGRD'].map(param=>{
      const hits=records.filter(r=>r.param===param && r.level==='10 m above ground');
      if(!hits.length)throw Object.assign(Error('Incomplete wind index'),{unpublished:true});
      requireValue(hits.length===1 && (hits[0].time===lead+' hour fcst'||(lead===0&&hits[0].time==='anl')),'Wind index identity');
      const start=hits[0].offset, end=records[records.indexOf(hits[0])+1]?.offset;
      if(end===undefined)throw Object.assign(Error('Incomplete wind index'),{unpublished:true});
      requireValue(Number.isSafeInteger(end) && end-start>=180 && end-start<=limit,'Invalid wind offsets');
      return {start,end}; // exclusive end
    });
  }
  async function load(now,signal) {
    const overall=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
    let total=0, indexBytes=0,requests=0;
    async function bytes(url,span) {
      const stop=new AbortController();
      const deadline=AbortSignal.any([stop.signal,overall,AbortSignal.timeout(7000)]);
      const cap=Math.min(span?span.end-span.start:131072,limit-total);
      requireValue(cap>0 && (!span||cap===span.end-span.start),'Snapshot exceeds budget');
      requests++;
      try {
        const res=await fetch(url,{headers:span?{Range:'bytes='+span.start+'-'+(span.end-1)}:{},signal:deadline,
          credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store'});
        if(res.status===404)throw Object.assign(Error('Forecast not published'),{unpublished:true});
        requireValue(res.status===(span?206:200) && res.body,'Unexpected forecast response');
        const contentType=(res.headers.get('content-type')||'').split(';')[0].toLowerCase();
        requireValue(['binary/octet-stream','application/octet-stream',...(span?[]:['text/plain'])].includes(contentType),'Forecast response type');
        const length=res.headers.get('content-length');
        requireValue(length===null || (/^\d+$/.test(length) && Number(length)<=cap && (!span||Number(length)===cap)),'Invalid response length');
        const range=res.headers.get('content-range');
        if(span && range!==null) {
          const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
          requireValue(m && Number(m[1])===span.start && Number(m[2])===span.end-1 && Number(m[3])>=span.end,'Incorrect Content-Range');
        }
        const target=new Uint8Array(cap),reader=res.body.getReader();
        let n=0;
        while(true) {
          const chunk=await reader.read();
          if(chunk.done)break;
          requireValue(chunk.value.length<=cap-n,'Wind download exceeds limit');
          target.set(chunk.value,n);n+=chunk.value.length;total+=chunk.value.length;
        }
        requireValue(n>0 && (!span||n===cap),'Incomplete wind response');
        if(!span)indexBytes+=n;
        return target.slice(0,n);
      } finally { stop.abort(); }
    }
    for(const snapshot of candidates(now)) {
      const stamp=key(snapshot.run),h=stamp.slice(8);
      const url=origin+'/gfs.'+stamp.slice(0,8)+'/'+h+'/atmos/gfs.t'+h+'z.pgrb2.1p00.f'+String(snapshot.lead).padStart(3,'0');
      try {
        const spans=ranges(new TextDecoder('utf-8',{fatal:true}).decode(await bytes(url+'.idx')),snapshot);
        let buffers;
        if(spans[0].end===spans[1].start) {
          const pair=await bytes(url,{start:spans[0].start,end:spans[1].end});
          const split=spans[0].end-spans[0].start;
          buffers=[pair.slice(0,split).buffer,pair.slice(split).buffer];
        } else {
          buffers=[];
          for(const span of spans)buffers.push((await bytes(url,span)).buffer);
        }
        const start=performance.now();
        const [u,v]=buffers.map((b,i)=>decode(b,snapshot.run,snapshot.lead,i+2));
        overall.throwIfAborted();
        return {...snapshot,u,v,nx,ny,units:'m/s',height:10,requests,indexBytes,bytes:total,decodeMs:performance.now()-start};
      } catch(e) { if(!e.unpublished)throw e; }
    }
    throw Error('No available GFS run');
  }
  function freshness(snapshot,now) {
    if(!snapshot||now-snapshot.valid>6*hour||snapshot.valid>now||now-snapshot.run>18*hour)return 'expired';
    return now-snapshot.valid>=3*hour||now-snapshot.run>12*hour?'stale':'fresh';
  }
  return {decode,load,candidates,ranges,freshness};
})();
if(typeof module!=='undefined' && module.exports)module.exports=SkycastWindData;
if(typeof DedicatedWorkerGlobalScope!=='undefined' && self instanceof DedicatedWorkerGlobalScope) {
  self.onmessage=async({data:now})=>{
    try {
      const snapshot=await SkycastWindData.load(now,new AbortController().signal);
      self.postMessage({snapshot},[snapshot.u.buffer,snapshot.v.buffer]);
    } catch(e) { self.postMessage({error:e.message}); }
  };
}
