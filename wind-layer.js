'use strict';
const SkycastWindLayer = (() => {
  const rad=Math.PI/180, radius=6371008.8, multiplier=12000, pole=85.05112878;
  const mod=(x,n)=>((x%n)+n)%n;
  const mercY=lat=>(1-Math.asinh(Math.tan(lat*rad))/Math.PI)/2;
  const latitude=y=>Math.atan(Math.sinh(Math.PI*(1-2*y)))/rad;
  function sample(field,lon,lat,out) {
    if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lat)>90)return false;
    const x=mod(lon,360),y=90-lat,i=Math.floor(x),j=Math.floor(y);
    const right=(i+1)%360,bottom=Math.min(180,j+1),fx=x-i,fy=y-j;
    function interpolate(values) {
      const mix=(a,b,f)=>f===0?a:a+(b-a)*f;
      return mix(mix(values[j*360+i],values[j*360+right],fx),
        mix(values[bottom*360+i],values[bottom*360+right],fx),fy);
    }
    out[0]=interpolate(field.u);out[1]=interpolate(field.v);
    return Number.isFinite(out[0])&&Number.isFinite(out[1]);
  }
  function advance(lon,lat,u,v,seconds,out) {
    const degrees=seconds/(radius*rad);
    out[0]=lon+u*degrees/Math.cos(lat*rad);
    out[1]=lat+v*degrees;
    return Math.abs(out[1])<=pole;
  }
  const vertex=`#version 300 es
    layout(location=0) in vec2 corner;
    layout(location=1) in vec4 startPoint;
    layout(location=2) in vec4 endPoint;
    uniform mat4 matrix;
    uniform float copyOffset;
    uniform vec2 pixel;
    uniform vec4 stroke;
    out float across;
    out float speed;
    out float alpha;
    void main(){
      vec4 a=matrix*vec4(startPoint.x+copyOffset,startPoint.y,0.,1.);
      vec4 b=matrix*vec4(endPoint.x+copyOffset,endPoint.y,0.,1.);
      // Expand perpendicular to the projected path, never along the wind vector.
      vec2 delta=(b.xy/b.w-a.xy/a.w)/pixel;
      vec2 normal=vec2(-delta.y,delta.x)/max(length(delta),.0001);
      across=corner.y*(stroke.x+stroke.y+stroke.z);
      gl_Position=mix(a,b,corner.x);
      gl_Position.xy+=normal*across*pixel*gl_Position.w;
      speed=startPoint.z;
      alpha=mix(startPoint.w,endPoint.w,corner.x);
    }`;
  const fragment=`#version 300 es
    precision mediump float;
    in float speed;
    in float alpha;
    in float across;
    uniform highp vec4 stroke;
    out vec4 color;
    void main(){
      vec3 rgb=speed<10.?vec3(40,62,153):
               speed<25.?vec3(0,113,113):
               speed<50.?vec3(205,88,8):vec3(170,18,75);
      float d=abs(across)-stroke.x;
      float core=1.-smoothstep(-stroke.z,stroke.z,d);
      float edge=1.-smoothstep(-stroke.z,stroke.z,d-stroke.y);
      bool mobile=stroke.w>0.;
      float exponent=mobile ? (speed<25. ? .5 : .62) : .64;
      float fade=pow(clamp(alpha,0.,1.),exponent);
      float halo=(1.-core)*edge*(mobile ? (speed<25. ? .7 : .5) : .48);
      // MapLibre blends premultiplied colors. Keep the highlight outside the core.
      color=vec4(rgb/255.*core+vec3(halo),core+halo)*fade;
    }`;
  function create(field,isPlaying,isVisible,onFailure) {
    const small=matchMedia('(pointer:coarse)').matches, max=small?500:1200;
    const target=small?30:60, particles=[],steps=6;
    const vertices=new Float32Array(max*steps*2*4),uv=[0,0],next=[0,0];
    let count=small?320:800,map,context,program,vao,buffer,matrix,copyOffset,pixel,stroke;
    let last=0,due=0,since=0,frames=0,used=0,dirty=true;
    let wake=0,previousTick=0,refreshMs=1000/60;
    function cancelWake(){
      if(wake)cancelAnimationFrame(wake);
      wake=0;
    }
    // A MapLibre repaint redraws the whole basemap. Wait for the display tick
    // immediately before the next particle update instead of redrawing duplicates.
    function schedule(){
      wake=0;
      if(!context||!isVisible()||!isPlaying())return;
      const tick=document.timeline.currentTime ?? performance.now();
      const gap=tick-previousTick;
      if(gap>0&&gap<20)refreshMs=gap;
      previousTick=tick;
      if(performance.now()+refreshMs>=due-1)map.triggerRepaint();
      else wake=requestAnimationFrame(schedule);
    }
    function reset(){last=0;due=0;dirty=true;particles.length=0;}
    function release(gl){
      gl.deleteVertexArray(vao||null);gl.deleteBuffer(buffer||null);gl.deleteProgram(program||null);
      vao=buffer=program=null;reset();
    }
    function add(m,gl){
      map=m;context=gl;
      const oldArray=gl.getParameter(gl.ARRAY_BUFFER_BINDING),oldVAO=gl.getParameter(gl.VERTEX_ARRAY_BINDING);
      const shaders=[];
      try{
        program=gl.createProgram();
        for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
          const shader=gl.createShader(type);shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
          if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error('Wind shader');
          gl.attachShader(program,shader);
        }
        gl.linkProgram(program);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('Wind program');
        buffer=gl.createBuffer();vao=gl.createVertexArray();
        if(!buffer||!vao)throw Error('Wind buffers');
        gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        // One static quad after the dynamic segment data in the same bounded VBO.
        const corners=new Int8Array([0,-1,0,1,1,-1,1,1]);
        gl.bufferData(gl.ARRAY_BUFFER,vertices.byteLength+corners.byteLength,gl.DYNAMIC_DRAW);
        gl.bufferSubData(gl.ARRAY_BUFFER,vertices.byteLength,corners);
        gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.BYTE,false,0,vertices.byteLength);
        for(let i=0;i<2;i++){
          gl.enableVertexAttribArray(i+1);
          gl.vertexAttribPointer(i+1,4,gl.FLOAT,false,32,16*i);
          gl.vertexAttribDivisor(i+1,1);
        }
        matrix=gl.getUniformLocation(program,'matrix');copyOffset=gl.getUniformLocation(program,'copyOffset');
        pixel=gl.getUniformLocation(program,'pixel');stroke=gl.getUniformLocation(program,'stroke');
      }catch(e){release(gl);queueMicrotask(onFailure);}
      finally{
        for(const shader of shaders)gl.deleteShader(shader);
        gl.bindVertexArray(oldVAO);gl.bindBuffer(gl.ARRAY_BUFFER,oldArray);
      }
      m.on('moveend',reset);m.on('resize',reset);
    }
    function seed(p,west,east,yNorth,ySouth){
      p.lon=west+Math.random()*(east-west);p.lat=latitude(yNorth+Math.random()*(ySouth-yNorth));
      p.life=2+Math.random()*6;p.age=0;
    }
    function build(dt,b){
      const west=b.getWest(),east=Math.min(west+360,b.getEast());
      const yNorth=mercY(Math.min(pole,b.getNorth())),ySouth=mercY(Math.max(-pole,b.getSouth()));
      // Keep visual trails short at street zoom without changing the advected velocity.
      const trail=Math.min(7,2**(5.6-map.getZoom()));
      used=0;
      for(let i=0;i<count;i++){
        let p=particles[i];
        if(!p){p=particles[i]={};seed(p,west,east,yNorth,ySouth);}
        if(p.age>=p.life||p.lon<west-2||p.lon>east+2||p.lat>b.getNorth()||p.lat<b.getSouth())seed(p,west,east,yNorth,ySouth);
        if(!sample(field,p.lon,p.lat,uv)||!advance(p.lon,p.lat,uv[0],uv[1],dt*multiplier,next)){
          p.life=0;continue;
        }
        p.lon=next[0];p.lat=next[1];p.age+=dt;
        const speed=Math.hypot(uv[0],uv[1])*3.6;
        let lon=p.lon,lat=p.lat,x=(lon+180)/360,y=mercY(lat);
        // Trace a small streamline backwards from the moving head. Longitudes stay continuous at ±180°.
        for(let j=0;j<steps;j++){
          if(!sample(field,lon,lat,uv)||!advance(lon,lat,uv[0],uv[1],-trail*multiplier/steps,next))break;
          vertices[used++]=x;vertices[used++]=y;vertices[used++]=speed;vertices[used++]=1-j/steps;
          lon=next[0];lat=next[1];x=(lon+180)/360;y=mercY(lat);
          vertices[used++]=x;vertices[used++]=y;vertices[used++]=speed;vertices[used++]=1-(j+1)/steps;
        }
      }
    }
    function render(gl,options){
      cancelWake();
      if(!program||!isVisible()){last=0;return;}
      const now=performance.now(),playing=isPlaying(),elapsed=last?now-last:0;
      const bounds=map.getBounds();
      if(dirty||!last||(playing&&now>=due-1)){
        const interval=1000/target;
        due=last&&now-due<interval ? due+interval : now+interval;
        build(playing?Math.min(elapsed,100)/1000:0,bounds);dirty=false;last=now;
        if(playing && elapsed>0){
          since+=elapsed;frames++;
          if(since>=1500){
            const fps=frames*1000/since;
            if(fps<target*.85)count=Math.max(100,Math.floor(count*.8));
            else if(fps>=target*.97)count=Math.min(max,count+40);
            since=frames=0;
          }
        }
        upload=true;
      }
      const oldProgram=gl.getParameter(gl.CURRENT_PROGRAM),oldVAO=gl.getParameter(gl.VERTEX_ARRAY_BINDING);
      const oldArray=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
      try{
        gl.useProgram(program);gl.bindVertexArray(vao);
        if(upload){gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices,0,used);upload=false;}
        gl.uniformMatrix4fv(matrix,false,options.defaultProjectionData.mainMatrix);
        const canvas=map.getCanvas();
        gl.uniform2f(pixel,2/canvas.clientWidth,2/canvas.clientHeight);
        // Radius and halo in CSS pixels; smooth the edges over one buffer pixel.
        const halfPixel=.5*canvas.clientWidth/gl.drawingBufferWidth;
        gl.uniform4f(stroke,small ? .825 : .65,small ? .62 : .55,halfPixel,small ? 1 : 0);
        const copies=Math.min(8,Math.max(1,Math.ceil((bounds.getEast()-bounds.getWest())/360)));
        for(let copy=-1;copy<=copies;copy++){
          gl.uniform1f(copyOffset,copy);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,used/8);
        }
      }finally{gl.bindVertexArray(oldVAO);gl.bindBuffer(gl.ARRAY_BUFFER,oldArray);gl.useProgram(oldProgram);}
      if(playing)schedule();
    }
    let upload=false;
    function dispose(){
      cancelWake();
      if(!context)return;
      map.off('moveend',reset);map.off('resize',reset);
      release(context);context=null;
    }
    return {id:'skycast-wind',type:'custom',renderingMode:'2d',onAdd:add,render,
      onRemove:dispose,dispose,
      resume(){cancelWake();last=0;},reset};
  }
  return {sample,advance,create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=SkycastWindLayer;
