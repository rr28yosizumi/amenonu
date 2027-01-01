// One full-screen pass per eye. All screen-space samples stay inside that eye.
export const fragmentShader = `
uniform sampler2D imageTex,depthTex,maskTex,maskDepth,palette;
uniform vec2 clipRange,texel;
uniform float tick;
uniform bool scoped,hasBloom;
uniform int taps;
varying vec2 coord;
float distanceAt(vec2 uv){
 float d=texture2D(depthTex,uv).r;
 return clipRange.x*clipRange.y/(clipRange.y-d*(clipRange.y-clipRange.x));
}
int slot(vec2 uv){
 if(!scoped)return 0;
 float a=texture2D(maskDepth,uv).r,b=texture2D(depthTex,uv).r;
 if(a>b+.000002)return 0;
 return int(texture2D(maskTex,uv).r*255.+.5);
}
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){
 vec2 f=fract(p),i=floor(p);
 f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
vec3 glow(vec2 uv,float lod){
 vec3 v=textureLod(imageTex,uv,lod).rgb;
 return v*smoothstep(.53,.92,max(v.r,max(v.g,v.b)));
}
void main(){
 vec4 original=texture2D(imageTex,coord);
 vec3 color=original.rgb;
 float z=distanceAt(coord);
 vec2 grad=vec2(dFdx(z),dFdy(z));
 int id=slot(coord);
 vec4 gain=texelFetch(palette,ivec2(0,id),0);
 vec4 detail=texelFetch(palette,ivec2(1,id),0);
 vec4 weather=texelFetch(palette,ivec2(2,id),0);
 vec3 sun=texelFetch(palette,ivec2(3,id),0).xyz;
 bool solid=z<clipRange.y*.999;
 bool sky=weather.w>0.;
 if(!solid && detail.x+detail.y+detail.z+detail.w+weather.x+weather.y+weather.z+gain.y==0.){
   gl_FragColor=original;
   #include <colorspace_fragment>
   return;
 }
 if(solid){
  if(sky)color*=mix(vec3(.23,.32,.52),vec3(1.08,1.,.89),smoothstep(-.14,.5,sun.z));
  if(gain.x>0.||gain.w>0.||sky){
   float shadow=0.,ao=0.;
   vec2 dir=sky?sun.xy/max(length(sun.xy),.001):vec2(-.8,.6);
   for(int i=1;i<=8;i++){
    if(i>taps)break;
    float t=float(i)*8./float(taps);
    if(gain.x>0.||sky){
     float stepPx=(1.+.45*t*t)*(sky?clamp(1.-sun.z*.85,.18,1.):1.);
     vec2 off=stepPx*(dir+vec2(dir.y,-dir.x)*(.22*sin(t*4.3)));
     float delta=(z+clamp(dot(grad,off),-.004*z*stepPx,.004*z*stepPx)-distanceAt(coord+off*texel))/z;
     shadow+=smoothstep(.002,.013,delta)*(1.-smoothstep(.085,.22,delta))*(1.-t*.075);
    }
    if(gain.w>0.){
     vec2 off=vec2(cos(float(i)*2.4),sin(float(i)*2.4))*(2.+t);
     float dz=(z+clamp(dot(grad,off),-.01*z,.01*z)-distanceAt(coord+off*texel))/z;
     ao+=smoothstep(.001,.012,dz)*(1.-smoothstep(.05,.2,dz));
    }
   }
   float strength=sky?max(.55,gain.x)*smoothstep(0.,.12,sun.z):gain.x;
   color*=1.-min(.82,(strength*shadow*1.2+gain.w*ao)/float(taps));
  }
  color=mix(color,vec3(.48,.73,.92)*original.a,gain.z*(1.-exp(-.62*max(0.,z-.8))));
 }
 if(detail.x>0.||detail.y>0.){
  float border=0.;
  for(int i=0;i<4;i++){
   vec2 uv=coord+texel*2.*vec2(i==0?-1.:i==1?1.:0.,i==2?-1.:i==3?1.:0.);
   if(slot(uv)!=id||abs(distanceAt(uv)-z)>.027*z)border=1.;
  }
  color=mix(color,vec3(1.,.51,.04)*original.a,clamp(detail.y*.62+border*detail.x,0.,1.));
 }
 if(weather.z>0.){
  vec2 uv=coord;
  float wave=sin(uv.y*161.+tick*2.+sin(uv.x*35.+tick))*.006+sin(uv.x*78.+tick)*.004;
  vec3 reflected=texture2D(imageTex,vec2(uv.x+wave,clamp(1.-uv.y+wave,0.,1.))).rgb;
  color=mix(color,(vec3(.015,.18,.26)+reflected*.42+smoothstep(.006,.010,wave)*.32)*original.a,weather.z);
 }
 if(detail.z>0.){
  vec2 p=coord*5.+vec2(tick*.038,0.);
  float cloud=smoothstep(.36,.77,noise(p)*.65+noise(p*2.4)*.35);
  color=mix(color,vec3(.89,.94,1.)*original.a,cloud*detail.z*.72);
 }
 if(detail.w>0.)color=mix(color,vec3(.66,.72,.79)*original.a,detail.w*(1.-exp(-.39*z)));
 if(weather.x+weather.y>0.){
  vec2 rain=vec2(coord.x+coord.y*.17,coord.y+tick*1.25)*vec2(134.,24.);
  float streak=step(.79,hash(floor(rain)))*(1.-smoothstep(.0,.12,abs(fract(rain.x)-.5)))*fract(rain.y);
  vec2 snow=(coord+vec2(.02*sin(tick+coord.y*8.),tick*.13))*42.;
  vec2 flake=fract(snow)-vec2(.18+.64*hash(floor(snow)),.5);
  color+=original.a*(weather.x*.55*streak+weather.y*.85*(1.-smoothstep(.02,.115,length(flake))));
 }
 if(hasBloom&&gain.y>0.){
  vec3 light=(glow(coord,2.)+glow(coord,4.))*.5;
  color+=gain.y*light*max(vec3(0.),vec3(original.a)-color);
 }
 gl_FragColor=vec4(color,original.a);
 #include <colorspace_fragment>
}`;
