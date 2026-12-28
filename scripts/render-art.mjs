/**
 * Renders the original cover artwork: six chrome sculptures, raymarched in a WebGL shader.
 * No stock photos, no third-party models. Run with: node scripts/render-art.mjs
 * Needs Playwright with Chromium. The results are committed in public/art.
 */
import { createRequire } from 'module';
import path from 'path';
import sharp from 'sharp';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const OUT = path.resolve(import.meta.dirname, '../public/art');
const SCENES = [
  // slug, shape, accent light and backdrop (linear rgb), camera, surface roughness
  { slug: 'emerald-nocturne', shape: 0, accent: [0.55, 1.0, 0.0], bg: [0.012, 0.012, 0.012], yaw: 0.55, pitch: 0.62, dist: 4.1, rough: 0.05 },
  { slug: 'velvet-session-99', shape: 1, accent: [0.9, 0.9, 0.9], bg: [0.19, 0.004, 0.008], yaw: -0.5, pitch: 0.3, dist: 4.3, rough: 0.06 },
  { slug: 'after-hours-fader', shape: 2, accent: [1.0, 0.95, 0.85], bg: [0.3, 0.3, 0.29], yaw: 0.72, pitch: 0.5, dist: 5.0, rough: 0.22 },
  { slug: 'midnight-session', shape: 3, accent: [0.55, 0.7, 0.9], bg: [0.02, 0.022, 0.025], yaw: 0.25, pitch: 0.62, dist: 4.2, rough: 0.02 },
  { slug: 'rose-static', shape: 4, accent: [0.8, 0.02, 0.03], bg: [0.62, 0.62, 0.6], yaw: 0.35, pitch: 0.2, dist: 5.4, rough: 0.08 },
  { slug: 'studer-reel-01', shape: 5, accent: [0.55, 1.0, 0.0], bg: [0.055, 0.055, 0.055], yaw: -0.5, pitch: 0.12, dist: 4.3, rough: 0.3 },
  { slug: 'default', shape: 6, accent: [1.0, 1.0, 1.0], bg: [0.015, 0.015, 0.015], yaw: 0.45, pitch: 0.1, dist: 4.1, rough: 0.15 },
];

const FRAG = `#version 300 es
precision highp float;
uniform vec2 res; uniform int shape; uniform vec3 accent,bg; uniform float yaw, pitch, dist, rough, seed;
uniform vec2 jitter;
out vec4 o;
#define PI 3.14159265
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float noise(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
 return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float smax(float a,float b,float k){return -smin(-a,-b,k);}
float box(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}
float cyl(vec3 p,float h,float r,float e){vec2 d=abs(vec2(length(p.xz),p.y))-vec2(r,h)+e;return min(max(d.x,d.y),0.)+length(max(d,0.))-e;}
float torus(vec3 p,vec2 t){return length(vec2(length(p.xz)-t.x,p.y))-t.y;}

float map(vec3 p){
  if(shape==0){ // twisted ribbon torus
    float a=atan(p.z,p.x); vec2 q=vec2(length(p.xz)-1.05,p.y); q=rot(a*1.5+.6)*q;
    vec2 d=abs(q)-vec2(.44,.05); float r=length(max(d,0.))+min(max(d.x,d.y),0.)-.045;
    return r*.6;
  }
  if(shape==1){ // gimbal of blade rings around a solid core
    float d=length(p)-.42; vec3 q=p;
    for(int i=0;i<5;i++){ float fi=float(i); q.xy*=rot(.62);q.yz*=rot(.5+.12*fi); float R=.66+.19*fi;
      vec2 c=vec2(length(q.xz)-R,q.y); vec2 w=abs(c)-vec2(.022,.15-.012*fi); d=min(d,length(max(w,0.))+min(max(w.x,w.y),0.)-.012); }
    return d*.9;
  }
  if(shape==2){ // bank of machined faders
    float d=1e9; vec3 q=p; 
    for(int i=-3;i<=3;i++){ float fi=float(i); float h=.38+.42*sin(fi*1.7+.6);
      d=min(d,box(q-vec3(fi*.36,-.62+h*.5,0),vec3(.13,h*.5+.36,.62),.025));
      d=min(d,box(q-vec3(fi*.36,-.62+h+.38,.0),vec3(.155,.05,.68),.02)); }
    d=min(d,box(p-vec3(0,-1.02,0),vec3(1.42,.09,.86),.03));
    return d;
  }
  if(shape==3){ // still liquid struck by a drop
    float r=length(p.xz); float e=exp(-r*.75);
    float h=.20*cos(r*9.5)*e*smoothstep(0.,.25,r)-.22*exp(-r*r*9.);
    float d=max(abs(p.y+.35-h)-.05,r-1.72); d=smax(p.y+.35-h,r-1.72,.1); d=max(d,-(p.y+.62));
    d=min(d,length((p-vec3(0,.72,0))*vec3(1.,.9,1.))-.27);
    d=min(d,length(p-vec3(.02,.24,0))-.085);
    return d*.5;
  }
  if(shape==4){ // bundle of thorned rods
    float d=1e9; 
    for(int i=0;i<7;i++){ float fi=float(i); vec3 q=p; q.xz*=rot(fi*.8976); q.xy*=rot(.52); q.yz*=rot(.35*sin(fi*2.));
      float taper=.085*(1.-.62*abs(q.y)/1.9); d=min(d,max(length(q.xz)-taper,abs(q.y)-1.85)); }
    d=smin(d,length(p)-.4,.16);
    return d*.8;
  }
  if(shape==5){ // tape reel
    vec3 q=p; q.yz*=rot(1.18); float r=length(q.xz),a=atan(q.z,q.x);
    float plate=cyl(q-vec3(0,.3,0),.035,1.3,.02); float plate2=cyl(q+vec3(0,.3,0),.035,1.3,.02);
    float s=PI*2./3.; float aa=mod(a+s*.5,s)-s*.5; vec2 w=vec2(cos(aa),sin(aa))*r;
    float cut=length((w-vec2(.82,0))*vec2(1.,.74))-.3; plate=smax(plate,-cut,.03); plate2=smax(plate2,-cut,.03);
    float hub=cyl(q,.42,.27,.03); hub=max(hub,-cyl(q,.6,.1,.01));
    float tape=cyl(q,.235,.98+.006*sin(r*220.),.01); tape=max(tape,-cyl(q,.4,.36,.0));
    return min(min(plate,plate2),min(hub,tape))*.85;
  }
  vec3 q=p; q.yz*=rot(1.25); // default: single grooved disc
  float r=length(q.xz); return min(cyl(q,.07-.008*sin(r*70.)*smoothstep(.4,.5,r),1.3,.02),cyl(q,.17,.3,.03))*.7;
}
vec3 nrm(vec3 p){vec2 e=vec2(.0008,0);return normalize(vec3(map(p+e.xyy)-map(p-e.xyy),map(p+e.yxy)-map(p-e.yxy),map(p+e.yyx)-map(p-e.yyx)));}
float strip(vec3 d,vec3 c,vec3 u,vec2 s,float soft){ c=normalize(c); vec3 r=normalize(cross(c,u)); vec3 up=cross(r,c); float z=dot(d,c); if(z<=0.)return 0.;
  vec2 q=abs(vec2(dot(d,r),dot(d,up))/z)-s; return smoothstep(soft,0.,max(q.x,q.y)); }
// The studio: a few soft boxes in a black room. All reflections come from here.
vec3 env(vec3 d,float r){
  float s=.05+r*1.6; vec3 c=vec3(.008);
  c+=vec3(1.)*2.4*strip(d,vec3(-.9,1.1,.5),vec3(0,1,0),vec2(.62,.24),s);
  c+=vec3(.93,.96,1.)*1.5*strip(d,vec3(1.,.35,-.7),vec3(0,1,0),vec2(.07,1.3),s);
  c+=vec3(1.)*1.1*strip(d,vec3(.55,.35,1.),vec3(0,1,0),vec2(.09,1.1),s*1.5);
  c+=vec3(.9)*.55*strip(d,vec3(-1.,-.25,-.35),vec3(0,1,0),vec2(.9,.05),s);
  c+=accent*2.6*strip(d,vec3(1.05,-.35,.55),vec3(0,1,0),vec2(.05,.75),s*.8);
  c+=vec3(.05)*smoothstep(-.1,1.,d.y);
  c+=bg*(.55+.45*d.y)+vec3(.03)*smoothstep(.2,-.9,d.z);
  return c;
}
float ao(vec3 p,vec3 n){float s=0.,w=1.;for(int i=1;i<6;i++){float h=.07*float(i);s+=w*(h-map(p+n*h));w*=.72;}return clamp(1.-1.5*s,0.,1.);}
vec3 shade(vec3 ro,vec3 rd,out bool hit,out vec3 pos,out vec3 n){
  float t=0.;hit=false; for(int i=0;i<260;i++){pos=ro+rd*t;float d=map(pos);if(d<.0006){hit=true;break;}t+=d;if(t>14.)break;}
  if(!hit)return vec3(0); n=nrm(pos);
  float br=noise(pos*vec3(3.,90.,3.))*.5+noise(pos*60.)*.5; vec3 nn=normalize(n+(br-.5)*rough*.16);
  vec3 r=reflect(rd,nn); float f=pow(1.-max(dot(-rd,n),0.),5.); vec3 base=mix(vec3(.60,.61,.62),vec3(1.),f);
  return env(r,rough)*base*ao(pos,n);
}
void main(){
  vec2 uv=((gl_FragCoord.xy+jitter)*2.-res)/res.y; uv/=1.12;
  vec3 ro=vec3(0,0,dist); mat2 P=rot(-pitch),Y=rot(yaw); vec3 rd=normalize(vec3(uv,-2.35));
  ro.yz*=P;rd.yz*=P;ro.xz*=Y;rd.xz*=Y;
  bool h;vec3 p,n;vec3 c=shade(ro,rd,h,p,n);
  if(h){ vec3 r=reflect(rd,n);bool h2;vec3 p2,n2;vec3 c2=shade(p+n*.01,r,h2,p2,n2); if(h2){float f=pow(1.-max(dot(-rd,n),0.),5.);c=c2*mix(vec3(.60,.61,.62),vec3(1.),f)*mix(.85,1.,ao(p,n));} }
  else { float g=length(uv-vec2(-.15,.25)); c=bg*(.42+.75*exp(-g*g*.8)); }
  o=vec4(c,1.);
}`;

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 1200 } });
await page.setContent('<canvas id=c width=1200 height=1200></canvas>');
const only = process.argv[2];
for (const s of SCENES.filter((x) => !only || x.slug === only)) {
  const data = await page.evaluate(
    ({ frag, s }) => {
      const gl = document.getElementById('c').getContext('webgl2', { preserveDrawingBuffer: true });
      const sh = (t, src) => {
        const x = gl.createShader(t);
        gl.shaderSource(x, src);
        gl.compileShader(x);
        if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x));
        return x;
      };
      const pr = gl.createProgram();
      gl.attachShader(pr, sh(gl.VERTEX_SHADER, `#version 300 es\nin vec2 p;void main(){gl_Position=vec4(p,0,1);}`));
      gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, frag));
      gl.linkProgram(pr);
      gl.useProgram(pr);
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const l = gl.getAttribLocation(pr, 'p');
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
      const u = (n) => gl.getUniformLocation(pr, n);
      gl.uniform2f(u('res'), 1200, 1200);
      gl.uniform1i(u('shape'), s.shape);
      gl.uniform3f(u('accent'), ...s.accent);
      gl.uniform3f(u('bg'), ...s.bg);
      for (const k of ['yaw', 'pitch', 'dist', 'rough']) gl.uniform1f(u(k), s[k]);
      gl.enable(gl.SCISSOR_TEST);
      const N = 1200 * 1200 * 4;
      const acc = new Float32Array(N);
      const px = new Uint8Array(N);
      // Four jittered passes, averaged. The shader returns linear light divided by 4 for headroom.
      const passes = [[-0.25, -0.12], [0.12, -0.25], [0.25, 0.12], [-0.12, 0.25]];
      for (const [jx, jy] of passes) {
        gl.uniform2f(u('jitter'), jx, jy);
        for (let y = 0; y < 1200; y += 60) {
          gl.scissor(0, y, 1200, 60);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.finish();
        }
        gl.readPixels(0, 0, 1200, 1200, gl.RGBA, gl.UNSIGNED_BYTE, px);
        for (let i = 0; i < N; i++) acc[i] += px[i] / passes.length;
      }
      const out = document.createElement('canvas');
      out.width = out.height = 1200;
      const ctx = out.getContext('2d');
      const img = ctx.createImageData(1200, 1200);
      let seed = s.shape * 7919 + 1;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let y = 0; y < 1200; y++)
        for (let x = 0; x < 1200; x++) {
          const a = ((1199 - y) * 1200 + x) * 4;
          const d = (y * 1200 + x) * 4;
          const g = (rnd() + rnd() - 1) * 7;
          for (let k = 0; k < 3; k++) img.data[d + k] = acc[a + k] + g;
          img.data[d + 3] = 255;
        }
      ctx.putImageData(img, 0, 0);
      return out.toDataURL('image/png').split(',')[1];
    },
    { frag: FRAG.replace('o=vec4(c,1.);', 'c=c*1.05; c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14); o=vec4(pow(clamp(c,0.,1.),vec3(1./2.2)),1.);'), s },
  );
  const png = Buffer.from(data, 'base64');
  await sharp(png).webp({ quality: 82 }).toFile(path.join(OUT, `${s.slug}-1200.webp`));
  await sharp(png).resize(600).webp({ quality: 80 }).toFile(path.join(OUT, `${s.slug}-600.webp`));
  console.log(s.slug);
}
await browser.close();
