// The screen saver's scenes (spec 162), drawn in one pass over their pictures. Ported from the approved mockup; keep the two in step.
// uR size in px, uT seconds, uH hour of the day (0-24), uW cloud cover / rain / snow / fog, or for windy scenes: sway, steady wind,
// gust at the left edge, gust at the right edge. uE home latitude and longitude, then the point under the sun. uM.y map detail level.
// uP the Prism & Ember palette, uG its moving glow (x, y, radius, strength). uD, uN, uC and uS are the scene's pictures.
export const HEAD = `uniform vec2 uR; uniform float uT, uH; uniform vec4 uW; uniform vec3 uP[6]; uniform vec4 uG;
uniform sampler2D uD, uN, uC, uS; uniform vec4 uE; uniform vec2 uM;
#define frag cogl_color_out
vec4 ssCoord;
#define PI 3.14159265
float sq(float x){return x*x;}
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*ns(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.5;}return s;}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float stars(vec2 p,float n){vec2 g=p*n,i=floor(g),f=fract(g)-.5;float h=h1(i+.5);
  vec2 o=(vec2(h1(i+7.3),h1(i+13.7))-.5)*.6;
  return step(.955,h)*smoothstep(.13,0.,length(f-o))*(.25+.75*h1(i+3.1))*(.8+.2*sin(uT*.7+h*90.));}
// hours from sunset or sunrise: below 0 the sun is up, about 1 is the blue hour, past 2 is night
float tw(){return abs(uH-12.45)-5.95;}
float day(){return smoothstep(5.4,7.6,uH)*(1.-smoothstep(17.2,19.6,uH));}
float dusk(){float w=tw();return exp(-sq(w/(w<0.?1.05:.74)));}
float nite(){return smoothstep(1.,1.95,tw());} // when the stars come out
vec3 grad(vec3 h,vec3 m,vec3 t,float y){return mix(mix(h,m,smoothstep(0.,.36,y)),t,smoothstep(.18,1.,y));}
vec3 sky(float y){ // y 0 at the horizon, 1 at the top: day, golden, afterglow, blue hour, night
  y=clamp(y,0.,1.);float w=tw();vec3 d=mix(vec3(.72,.84,.93),vec3(.22,.45,.76),pow(y,.65));
  vec3 g=grad(vec3(.99,.73,.49),vec3(.82,.69,.67),vec3(.33,.46,.69),y),a=grad(vec3(.84,.50,.43),vec3(.52,.42,.55),vec3(.16,.23,.43),y);
  vec3 b=grad(vec3(.35,.36,.50),vec3(.17,.22,.40),vec3(.06,.09,.22),y),n=mix(vec3(.078,.105,.200),vec3(.022,.034,.086),pow(y,.6));
  d=mix(d,g,smoothstep(-1.7,-.25,w));d=mix(d,a,smoothstep(-.25,.5,w));d=mix(d,b,smoothstep(.45,1.2,w));return mix(d,n,smoothstep(1.1,2.2,w));}
vec2 sunAt(){float a=(uH-6.)/12.*PI;return vec2(-cos(a)*.62,sin(a)*.40-.03);}
// up from 7:12 PM to 5:18 AM, so the sun is gone before the moon rises
vec2 moonAt(){float a=min(mod(uH-19.2,24.)/10.1,1.5)*PI;return vec2(-cos(a)*.55,sin(a)*.34-.02);}
void put(vec3 c){c+=(h1(ssCoord.xy+fract(uT)*61.)-.5)/160.;frag=vec4(clamp(c,0.,1.),1.);}
float tree(vec2 q,float h,float k){ // a pine: q from its foot, h its height
  float t=q.y/h;if(t<-.02||t>1.02)return 0.;q.x-=(sin(uT*.9+k*40.)*.012+sin(uT*.37+k*9.)*.012)*t*t*h*2.;
  float n=6.+floor(k*4.),f=fract(t*n);float w=(1.-t)*h*(.15+.05*k)*(1.16-.55*f)+.0012;
  w+=(h1(vec2(floor(q.y*340.),floor(k*99.)+step(0.,q.x)))-.5)*.05*h*(1.-t);
  w=t<.06?.012*h+.001:w;return smoothstep(1.2/uR.y,-1.2/uR.y,abs(q.x)-w);}
vec3 lum(vec3 nightC,vec3 dayC,vec3 duskC){return mix(mix(nightC,dayC,day()),duskC,dusk()*.85);}
// what lights the ground: xy where it is, z how strong. The sun fades out before the moon takes over, so nothing jumps
vec3 lamp(){if(uH>5.35&&uH<19.35)return vec3(sunAt(),smoothstep(5.35,6.4,uH)*(1.-smoothstep(18.2,19.35,uH)));
  return vec3(moonAt(),uH>12.?smoothstep(19.35,20.9,uH):1.-smoothstep(3.9,5.35,uH));}
// -1 low on the left, 0 overhead, 1 low on the right
float lean(){float x=clamp(lamp().x/.60,-1.,1.);return x*(1.5-.5*x*x);}
// --- for the photo and film scenes, in linear light ---
vec3 lin(vec3 c){return pow(max(c,0.),vec3(2.2));}
vec3 grade(vec3 c){c=mix(c,1.-exp(-(c-.6)/.4)*.4,step(.6,c));return pow(clamp(c,0.,1.),vec3(1./2.2));}
vec3 stars2(vec2 p){vec3 c=vec3(0.);for(int i=0;i<3;i++){float f=float(i),k=26.+f*30.;vec2 g=rot(.35+f)*p*k+vec2(uT*.004,0.),id=floor(g),w=fract(g)-.5;float h=h1(id+f*31.),b=h1(id+f*7.+3.);
    vec2 o=(vec2(h1(id+5.),h1(id+9.))-.5)*.7;float r=length(w-o)*uR.y/k/max(uR.y/1080.,.6),q=pow(b,14.);
    c+=mix(vec3(1.,.86,.74),vec3(.76,.86,1.),h1(id+13.))*step(.72,h)*((.035+.16*b*b+1.5*q)*exp(-r*r/(.55+1.5*q))+q*.05*exp(-r*.42))*(.84+.16*sin(uT*(1.2+2.*b)+h*40.));}return c;}
vec3 milky(vec2 p){vec2 q=rot(-.72)*(p-vec2(.16,.20));q.y+=.05*sin(q.x*2.6+.6);float b=exp(-sq(q.y/.15)),n=fbm(q*vec2(3.,5.)+3.),m=fbm(q*vec2(9.,13.)+20.);
  float k=smoothstep(.44,.66,fbm(q*vec2(3.4,8.)+11.))*exp(-sq((q.y+.012)/.055));return mix(vec3(.026,.034,.062),vec3(.070,.066,.076),exp(-sq(q.y/.06)))*b*(.12+1.5*n*n+.9*m*m)*(1.-.80*k)*.50;}
// the moon as a night photo shows it: small, almost too bright, its gray patches faint, light spilling into the haze.
// d from its center, up is its height above the horizon, k how strong (linear light)
vec3 moonOn(vec3 c,vec2 d,float up,float k){const float R=.0150;float r=length(d),px=1.3/uR.y,low=1.-smoothstep(.01,.17,up);
  float t=textureLod(uC,vec2(.5+.5*d.x/R,.5-.5*d.y/R),max(0.,log2(128./(R*uR.y)))).r;
  vec3 w=mix(vec3(1.,.965,.89),vec3(1.,.70,.40),low),f=w*mix(.70,1.30,smoothstep(.12,.72,t))*mix(1.,.72,low);float o=max(r-R,0.);
  c+=k*(w*(.34*exp(-o/.0055)+.085*exp(-o/.022))+mix(vec3(.30,.46,1.),w,.16)*(.040*exp(-o/.070)+.012*exp(-o/.24)));
  return mix(c,f*mix(.55,1.,k),smoothstep(R+px,R-px,r)*min(1.,k*12.));}
// the sun as a photo shows it: a small white core that melts into its own glare (linear light)
vec3 sunOn(vec3 c,vec2 d,float k){float U=dusk(),r=length(d),o=max(r-.013,0.);vec3 w=mix(vec3(1.,.95,.84),vec3(1.,.60,.27),U);
  c+=k*w*(1.5*exp(-o/.0085)+.42*exp(-o/.034)+.15*exp(-o/.12)+.07*exp(-o/.36));return mix(c,vec3(1.9,1.8,1.6),smoothstep(.019,.010,r)*k);}
// p on screen, hz the horizon, lp from lamp() moved to this picture, cov how much cloud
vec3 realSky(vec2 p,float hz,vec3 lp,float cov){float D=day(),U=dusk(),N=(1.-D)*(1.-U),up=max(D,U);vec2 s=lp.xy;float ds=length(p-s);vec3 c=lin(sky((p.y-hz)/.55));
  vec3 k=mix(vec3(1.,.96,.86),vec3(1.,.55,.24),U);if(uH>5.35&&uH<19.35)c=sunOn(c,p-s,lp.z);
  if(N>.01){float hi=smoothstep(0.,.18,p.y-hz);c+=(stars2(p)+milky(p))*nite()*hi*(1.-.8*exp(-ds*5.));}
  vec3 rd=normalize(vec3(p.x,max(p.y-hz,0.),1.15));vec2 q=rd.xz/(rd.y+.085)*vec2(.62,.50);q+=vec2(uT*.006,uT*.012);
  float wv=fbm(q*.7)*1.1,n=fbm(q*1.25+wv),n2=fbm((q+normalize(s-p+1e-4)*vec2(.16,-.16))*1.25+wv);
  float d=smoothstep(.50,.78,n+cov-.5)*smoothstep(0.,.06,rd.y)*.86,lit=clamp(.55+(n-n2)*4.5,0.,1.);
  vec3 hi=mix(mix(vec3(.022,.028,.060),vec3(1.),D),vec3(1.05,.47,.27),U*.9),lo=mix(mix(vec3(.006,.008,.022),vec3(.42,.50,.62),D),vec3(.25,.13,.20),U*.9);
  if(uH>19.35||uH<5.35)c=moonOn(c,p-s,p.y-hz,lp.z);
  c=mix(c,mix(lo,hi,lit)+k*(exp(-ds*6.)*.35+exp(-ds*22.)*1.3)*up*lp.z+vec3(.12,.15,.24)*exp(-ds*5.)*N*lp.z,d*mix(1.,.7,N));
  return mix(c,lin(sky(0.)),exp(-max(p.y-hz,0.)*30.)*.5);}
// blowing sand and bent grass: a steady part plus the gust passing now, from left to right
float windy(float x,float t){float n=smoothstep(.34,.74,ns(vec2(t*.16-x*.7,2.5)));return uW.y*(.38+n)+mix(uW.z,uW.w,clamp(x,0.,1.))*(.55+.8*n);}
#define P ((ssCoord.xy-.5*uR)/uR.y)
`;

// Cogl's offscreens are upside down compared to WebGL's canvas.
export const MAIN = 'ssCoord = vec4(gl_FragCoord.x, uR.y - gl_FragCoord.y, 0.0, 1.0); ssMain();';

export const SCENE_SHADERS = {
    prism: `
const vec3 T[7]=vec3[7](vec3(1170,150,560),vec3(110,700,500),vec3(1030,690,380),vec3(470,380,340),vec3(780,400,270),vec3(905,175,150),vec3(600,735,190));
const vec2 K[7]=vec2[7](vec2(3,13),vec2(178,9),vec2(182,4),vec2(-2,0),vec2(181,0),vec2(4,0),vec2(-3,2));
float tri(vec2 p,float r){const float k=1.7320508;p.x=abs(p.x)-r;p.y=p.y+r/k;
  if(p.x+k*p.y>0.)p=vec2(p.x-k*p.y,-k*p.x-p.y)/2.;p.x-=clamp(p.x,-2.*r,0.);return -length(p)*sign(p.y);}
float shape(vec2 q,float R){float ro=R*.15;return tri(q,R*.866-ro*1.732)-ro;}
float rad(vec2 u,vec2 c,float r){return sq(clamp(1.-length(u-c)/r,0.,1.));}
vec3 bg(vec2 u){float t=clamp(u.x/1280.*.55+(1.-u.y/800.)*.45,0.,1.);
  vec3 c=t<.5?mix(uP[0],uP[1],t*2.):mix(uP[1],uP[2],t*2.-1.);
  c=mix(c,uP[3],rad(u,uG.xy,uG.z)*uG.w);return mix(c,uP[4],rad(u,vec2(1200.-uG.x,uG.y>400.?0.:820.),740.)*.82);}
void ssMain(){vec2 p=P;vec2 u=vec2(p.x*800.+640.,400.-p.y*800.);
  float night=1.-smoothstep(5.8,6.8,uH)*(1.-smoothstep(16.8,17.8,uH));
  vec3 col=bg(u);col+=vec3(.6,.65,1.)*stars(p+uT*.0006,58.)*night*.35;
  vec2 ld=normalize(uG.xy-vec2(640,400));
  for(int i=0;i<7;i++){float f=float(i);
    vec2 c=T[i].xy+vec2(sin(uT*.17+f*1.7),cos(uT*.14+f*2.3))*(22.+f*3.);
    float a=radians(K[i].x+10.*sin(uT*.12+f*1.3)),R=T[i].z;mat2 m=rot(a);
    vec2 q=m*vec2(u.x-c.x,c.y-u.y);
    float d=shape(q,R),w=.9+K[i].y*2.2;float in_=smoothstep(w,-w,d);
    float ds=shape(q+m*vec2(-6.,14.),R);
    col*=1.-.34*smoothstep(34.,-34.,ds)*(1.-in_);
    if(in_<=0.)continue;
    vec2 e=vec2(1.5,0);vec2 g=normalize(vec2(shape(q+e.xy,R)-d,shape(q+e.yx,R)-d)+1e-5);g=g*m;g.y=-g.y;
    float face=clamp(dot(g,ld),0.,1.);
    vec3 gl=mix(col,bg(c+(u-c)*.72),.72);
    float sh=clamp(dot((u-c)/R,ld)*.55+.5,0.,1.);
    gl=mix(gl,uP[5],.03+.17*sh*sh);
    gl+=uP[5]*exp(d/(10.+R*.03))*(.05+.22*face);
    gl+=uP[5]*smoothstep(1.7+K[i].y,0.,abs(d+1.))*(.12+.75*face)*(1.-K[i].y/17.);
    col=mix(col,gl,in_);}
  put(pow(max(col,0.),vec3(.4545)));}
`,
    mountains: `
// a photo of the Bisti badlands: uD the picture, uN its maps (sky, gravel), uS the photo's own light (above .5 faces left)
void ssMain(){vec2 p=P;float as=uR.x/uR.y,vx=min(1.,as/1.6),vy=min(1.,1.6/as);vec2 u=vec2(.5+vx*p.x/as,.5-p.y*vy);
  float D=day(),U=dusk(),w=tw();vec3 lp=lamp();const float HZ=-.215;lp.y=HZ+(lp.y+.02)*(1.35+.10*smoothstep(.1,.36,lp.y));
  vec3 m=texture(uN,u).rgb,k=vec3(0.);bool ni=uH>19.35||uH<5.35;
  vec3 su=ni?vec3(.150,.205,.370):mix(vec3(1.16,1.05,.86),vec3(1.70,.80,.40),U),am=mix(vec3(.40,.47,.60),vec3(.50,.40,.50),smoothstep(-1.6,-.1,w));
  am=mix(am,vec3(.30,.255,.42),smoothstep(0.,.75,w));am=mix(am,vec3(.085,.115,.240),smoothstep(.6,1.4,w));am=mix(am,vec3(.030,.046,.105),smoothstep(1.3,2.4,w));
  if(m.r<.996){vec3 t=lin(texture(uD,u).rgb);float L=texture(uS,u).r*2.-1.,si=-lean(),aL=sqrt(L*L+.004)-.063;
    // take the photo's light off, keep cracks and painted bands, then light it again from where the sun or moon stands
    float un=m.b;vec3 al=t*exp(-L*(L<0.?.62:.95)*(1.-un))*1.55;al=mix(al,dot(al,vec3(.3,.6,.1))*vec3(1.42,.88,.62),.28*(1.-m.g));
    al=mix(al,dot(al,vec3(.3,.6,.1))*vec3(1.36,.92,.66),.85*smoothstep(.50,.85,al.b/max(al.r,.01))); // blue shade in the photo becomes plain clay
    al=mix(al,dot(al,vec3(.3,.6,.1))*vec3(1.30,.95,.70),(1.-m.g)*(.30+.45*smoothstep(0.,-.5,L)));
    float ab=exp(.12*L-.42*aL),di=exp(1.75*si*L-(1.-abs(si))*.85*aL);di=min(di,2.3-1./max(di,1.));di*=1.-.80*un; // no sun reaches under the caps
    // cloud shadows sweep over the ridge
    float cs=smoothstep(.44,.66,fbm(vec2(u.x*1.9-uT*.030,u.y*2.2+uT*.008)+4.))*D*(1.-U*.7);
    // the last light leaves the foot of the ridge first
    float hi=mix(1.,smoothstep(-.62,-.10,p.y+.10-smoothstep(-.35,.45,w)*.42),smoothstep(-.7,.1,w)*(ni?0.:1.));
    k=al*(am*ab+su*(1.+.30*max(si,0.))*lp.z*di*hi*mix(1.,.42,cs));
    k=mix(k,vec3(dot(k,vec3(.3,.5,.2)))*vec3(.62,.88,1.55),smoothstep(.5,1.9,w)*.74);}
  if(m.r>.004)k=mix(k,realSky(p,HZ-.03,lp,.60),m.r);
  put(grade(k));}
`,
    dunes: `
// a photo of the Wan Caza dunes: uD the picture, uN its maps (sky, average light, sand)
const float RI[21]=float[21](0.137,0.134,0.144,0.136,0.158,0.161,0.170,0.158,0.170,0.161,0.138,0.113,0.100,0.075,0.065,0.059,0.049,0.066,0.086,0.106,0.125);
float RIy(float x){float f=clamp(x,0.,.9999)*20.;int i=int(f);return mix(RI[i],RI[i+1],fract(f));}
const float FR[16]=float[16](0.603,0.577,0.547,0.520,0.493,0.472,0.452,0.445,0.448,0.466,0.493,0.520,0.552,0.587,0.612,0.626);
float FRy(float x){float f=clamp(x,0.,.9999)*15.;int i=int(f);return mix(FR[i],FR[i+1],fract(f));}
// how windy it is here and now
float gust(float x,float t){return windy(x,t);}
// sand torn off a crest: it leaves in bursts, trails downwind, rises and thins out
float plume(vec2 u,float up,bool far){float d=0.,j=h1(ssCoord.xy)*.8;
  for(int i=0;i<9;i++){float s=(float(i)+j)/9.;s=s*s*up;float x=u.x-s;if(x<-.12)break;float y=far?RIy(x):FRy(x),H=y+.004-s*.10-u.y;
    float e=smoothstep(.40,.78,ns(vec2(x*(far?17.:9.),uT*.45-s*(far?5.:3.4))));d+=e*exp(-abs(H)/(.005+s*(far?.13:.20)))*exp(-s/up*2.6)*(.35+s/up)*gust(x,uT);}
  return d*(far?.95:.80)*(.10+1.35*smoothstep(.30,.72,fbm(vec2(u.x*(far?15.:8.)-uT*(far?.95:1.3),u.y*(far?34.:20.)+uT*.10))));}
void ssMain(){vec2 p=P;float as=uR.x/uR.y,zo=min(1.,1.6/as);p.y=(p.y+.5)*zo-.5;p.x*=zo;
  float D=day(),U=dusk(),N=(1.-D)*(1.-U);vec3 lp=lamp();const float HZ=.115;lp.y=HZ-.03+(lp.y+.02)*(1.02+.32*smoothstep(.12,.36,lp.y)*step(5.35,uH)*step(uH,19.35));
  vec2 u=vec2(750.+p.x*937.,-177.+937.*(.5-p.y))/vec2(1500.,1000.);vec2 c=vec2(u.x,max(u.y,.002));
  vec3 m=texture(uN,c).rgb;if(u.y<.002)m.r=1.;vec3 k=vec3(0.);
  float gu=gust(c.x,uT);
  float w=tw();vec3 su=mix(vec3(.94,.86,.72),vec3(1.30,.66,.32),U),am=mix(vec3(.34,.40,.50),vec3(.40,.33,.42),smoothstep(-1.6,-.1,w));
  am=mix(am,vec3(.21,.20,.33),smoothstep(0.,.75,w));am=mix(am,vec3(.070,.098,.205),smoothstep(.6,1.4,w));am=mix(am,vec3(.026,.040,.092),smoothstep(1.3,2.4,w));if(w>0.&&(uH>19.35||uH<5.35))su=vec3(.130,.180,.330);
  if(m.r<.996){vec3 t=lin(texture(uD,c).rgb);
    // uS splits the photo's light into large shapes (L, above 0 faces its sun) and fine ripples (f). Soft light from the sky
    // always shows the shapes; the sun or moon adds light on the side it stands
    vec2 sf=texture(uS,c).rg;float L=sf.x*2.8-1.6,f=sf.y*1.2-.6,sw=smoothstep(.05,.45,m.b)*(1.-.92*smoothstep(.0,.30,textureLod(uN,c,2.6).r)),si=lean(),aL=sqrt(L*L+.004)-.063;
    vec3 al=t*exp(-sw*(L+f));float ay=dot(al,vec3(.3,.6,.1));al=mix(al,ay*vec3(1.60,.80,.42),sw*mix(.25,.50,smoothstep(.45,.60,u.y)));al*=exp(sw*f*1.05);
    float ab=exp(sw*(.22*L-.75*aL)),di=exp(sw*(1.55*si*L-(1.-abs(si))*1.15*aL));di=min(di,2.1-.9/max(di,.9));
    float cs=smoothstep(.46,.70,fbm(vec2(u.x*1.7-uT*.016,u.y*2.6+uT*.006)+9.))*D*(1.-U);
    k=al*(am*ab+su*lp.z*di*mix(1.,.66,cs));
    k=mix(k,vec3(dot(k,vec3(.3,.5,.2)))*vec3(.60,.88,1.60),smoothstep(.5,1.9,w)*.80);
    // sand running low over the ground: long snaking streams, small and slow far away, big and fast up close
    float fy=FRy(c.x),fd=c.y-fy,on=smoothstep(.0,.03,fd),z=.34/(fd+.075),X=p.x*z,V=log(fd+.075)*8.;
    if(fd<0.){z=.5/max(c.y-.36,.03);X=p.x*z*.6;V=c.y*60.;}
    float me=2.2*ns(vec2(X*1.3-uT*.55,V*.30))+.7*ns(vec2(X*3.4-uT*1.3,V*.7));
    float st=smoothstep(.36,.82,fbm(vec2(X*1.5-uT*1.5,V+me)))*smoothstep(.28,.66,fbm(vec2(X*.40-uT*.62,V*.16+3.)));
    float fi=smoothstep(.35,.85,ns(vec2(X*5.-uT*6.,V*7.+me*4.)));
    vec3 du=vec3(.94,.655,.43)*(am*1.05+su*lp.z*.78);
    k=mix(k,du,(1.-exp(-1.15*st*(.45+.95*fi)*smoothstep(.36,.43,c.y)*mix(.55,.72,on)*gu))*.74);
    // and off the crest of the front dune, over the plain behind it
    if(fd<.02)k=mix(k,du*1.05,clamp(plume(c,.34,false),0.,.85)*smoothstep(.02,-.004,fd));
    // dusty air low over the plain when a gust passes
    k=mix(k,du*.95,clamp(gu*.20*smoothstep(.16,.40,c.y)*smoothstep(.62,.42,c.y)*(.3+fbm(vec2(p.x*2.2-uT*.32,p.y*5.))),0.,.5));
    // far dunes sit in haze
    float fa=smoothstep(.44,.10,u.y);k=mix(k,lin(sky(.03)),fa*(.12+.16*U+.05*N));}
  if(m.r>.004){vec3 S=realSky(p,HZ-.02,lp,.42);
    // sand blown off the ridge
    S=mix(S,vec3(.98,.70,.48)*(am*1.05+su*lp.z*.82),clamp(plume(u,.20,true),0.,.80));k=mix(k,S,m.r);}
  put(grade(k));}
`,
    hills: `
// a photo of hills in Tuscany: uD the picture, uN its maps (sky, far land, the trees), uS the photo's own light (above .5 faces right)
void ssMain(){vec2 p=P;float as=uR.x/uR.y,vx=min(1.,as/1.6),vy=min(1.,1.6/as);vec2 u=vec2(.5+vx*p.x/as,.5-p.y*vy);
  float D=day(),U=dusk(),w=tw();vec3 lp=lamp();const float HZ=.075;bool ni=uH>19.35||uH<5.35;lp.y=HZ-.03+(lp.y+.02)*1.10;
  float g=windy(u.x,uT),br=uW.x;
  // the meadow as ground seen in perspective: waves are long and slow up close, small far away
  float d=max(u.y-.36,.012),z=.42/d,X=p.x*z,V=log(d)*5.5,nr=smoothstep(.44,.60,u.y);
  float sw=ns(vec2(X*1.0-uT*.42,V*1.3))*.6+ns(vec2(X*2.3-uT*.95+3.,V*2.6-uT*.10))*.4;
  float wa=(smoothstep(.42,.80,sw)-.30)*(br*.55+min(g,1.6)*.75);
  vec2 q=u;float bl=ns(vec2(X*26.-uT*2.6,V*30.))-.5;q.x+=bl*.0008*nr*(br*.8+min(g,1.6));q.y+=wa*.0016*nr;
  vec3 m=texture(uN,u).rgb,k=vec3(0.);
  vec3 su=ni?vec3(.120,.170,.310):mix(vec3(1.05,.97,.80),vec3(1.62,.86,.40),U),am=mix(vec3(.36,.43,.52),vec3(.46,.40,.46),smoothstep(-1.6,-.1,w));
  am=mix(am,vec3(.24,.225,.36),smoothstep(0.,.75,w));am=mix(am,vec3(.072,.098,.200),smoothstep(.6,1.4,w));am=mix(am,vec3(.028,.043,.095),smoothstep(1.3,2.4,w));
  if(m.r<.996){vec3 t=lin(texture(uD,q).rgb);float L=(texture(uS,q).r*2.4-1.2)*(1.-m.b),si=lean(),aL=sqrt(L*L+.004)-.063,gr=(1.-m.g)*(1.-m.b);
    // take the photo's light off the big shapes, even out its yellow sun and blue shade, then light the hills again
    vec3 al=t*exp(-L*mix(.80,.98,step(L,0.)));float y=dot(al,vec3(.3,.6,.1));al=mix(al,y*vec3(.86,1.22,.30),gr*(.30+.25*smoothstep(0.,-.8,L)+.45*smoothstep(.1,.8,L)*smoothstep(.15,-.6,si)));al*=mix(1.,1.75,gr);
    al*=1.+gr*wa*.75;al=mix(al,dot(al,vec3(.3,.6,.1))*vec3(1.04,1.10,.62),gr*clamp(wa,0.,1.)*.38); // bent grass shows its paler side
    float ab=exp(.16*L-.50*aL),di=exp((si<0.&&L>0.?.62:1.30)*si*L-(1.-abs(si))*.80*aL);di=min(di,2.2-.95/max(di,.95))*(1.+.25*max(-si,0.));
    float cs=smoothstep(.43,.63,fbm(vec2(X*.55-uT*.030,V*.42+uT*.006)+6.))*D*(1.-U*.75);
    float hi=mix(1.,smoothstep(-.62,-.10,p.y+.16-smoothstep(-.35,.45,w)*.45),smoothstep(-.7,.1,w)*(ni?0.:1.));
    k=al*(am*ab+su*lp.z*di*hi*mix(1.,.34,cs));
    // sun shining through the grass tips when it is low and across from you
    k+=al*vec3(1.1,1.0,.25)*gr*U*lp.z*(ni?0.:1.)*.35*smoothstep(.1,.9,L*si)*hi;
    k=mix(k,vec3(dot(k,vec3(.3,.5,.2)))*vec3(.60,.92,1.45),smoothstep(.5,1.9,w)*.72);
    float fa=smoothstep(.62,.42,u.y)*(1.-m.b);k=mix(k,lin(sky(.04)),(fa*(.10+.14*U)+m.g*(.22+.12*U))*(1.-.75*smoothstep(.9,2.,w)));k*=1.-.45*m.g*smoothstep(.9,2.,w);}
  if(m.r>.004)k=mix(k,realSky(p,HZ-.02,lp,.56),m.r);
  put(grade(k));}
`,
    forest: `
// a photo from inside a redwood forest: uD the picture, uN its maps (sky gaps, distance, leaves), uS which way each trunk's surface faces
float gapAt(vec2 v,float l){ // open sky between the leaves; above the picture the canopy goes on
  if(v.y<.0)return smoothstep(.44,.66,ns(vec2(v.x*13.,v.y*5.)))*.75;
  return textureLod(uN,clamp(v,.002,.998),l).r*step(abs(v.x-.5),.5)+.30*smoothstep(.0,.25,abs(v.x-.5)-.5);}
void ssMain(){vec2 p=P;float as=uR.x/uR.y,vx=min(1.,as/1.6),vy=min(1.,1.6/as),t=uT,w=tw();bool ni=uH>19.35||uH<5.35;
  // a slow glide: near trunks slide past the far ones
  vec2 pan=vec2(sin(t*.050),sin(t*.037+1.)*.35)*.010;float zo=1.055+.012*sin(t*.029);
  vec2 u=(vec2(.5+vx*p.x/as,.5-p.y*vy)-.5)/zo+.5,q=u;for(int i=0;i<3;i++)q=u+pan*(1.-1.35*textureLod(uN,q,4.2).g);
  vec4 m=texture(uN,q);float g=windy(u.x,t),near=1.-m.g;
  // ferns and branches stir, more in a gust
  vec2 sw=vec2(ns(vec2(q.x*9.-t*.55,q.y*7.+t*.2)),ns(vec2(q.x*8.+9.,q.y*8.-t*.5)))-.5;
  q+=sw*m.b*(.0018+.0030*uW.x+.0042*min(g,1.5))*(.35+near*1.3);m=texture(uN,q);float z=m.g;
  vec3 tx=lin(texture(uD,q).rgb);vec2 sd=texture(uS,q).rg;float nx=sd.r*2.-1.,tr=sd.g;
  vec3 lp=lamp();vec2 sun=ni?vec2(lp.x*1.05,-.02+lp.y*1.65):vec2(lp.x*1.12,-.10+lp.y*2.05);
  float D=day(),U=dusk(),dir=clamp((sun.x-p.x)*1.6,-1.,1.),st=ni?lp.z*smoothstep(-.02,.10,lp.y):lp.z;
  vec3 su=ni?vec3(.155,.215,.390):mix(vec3(1.10,1.02,.82),vec3(1.75,.88,.36),U);
  vec3 am=mix(vec3(.40,.47,.47),vec3(.50,.42,.40),smoothstep(-1.8,-.1,w));
  am=mix(am,vec3(.25,.23,.35),smoothstep(0.,.75,w));am=mix(am,vec3(.070,.098,.190),smoothstep(.6,1.4,w));am=mix(am,vec3(.026,.041,.088),smoothstep(1.3,2.4,w));
  // light: soft from above, and patches of direct light that wander as the leaves move
  float pa=smoothstep(.50,.74,fbm(vec2(q.x*5.+sun.x*2.2+t*.006,q.y*3.2-sun.y*1.5)+3.+z*4.))*(.55+.45*smoothstep(.3,.7,ns(q*vec2(34.,26.)+t*.12)));
  float side=mix(.55,smoothstep(-.25,.95,nx*dir+.10),tr),shade=mix(1.,.62+.38*smoothstep(-1.,.8,nx*dir),tr);
  vec3 al=tx*mix(1.25,.95,tr),k=al*am*shade*(.62+.55*z+.25*smoothstep(.7,.0,q.y));
  k+=al*su*st*(pa*side*1.9+tr*pow(clamp(nx*dir,0.,1.),4.)*.55);
  k+=al*vec3(.9,1.,.25)*su*st*m.b*(1.-tr)*.38*exp(-length((p-sun)*vec2(1.,.7))*1.4); // leaves glow with the light behind them
  k=mix(k,vec3(dot(k,vec3(.3,.5,.2)))*vec3(.60,.90,1.50),smoothstep(.5,1.9,w)*.72);
  // sky between the leaves
  vec3 sk=lin(sky(.30-.25*U))*mix(1.25,1.,smoothstep(0.,2.,w));if(ni||w>.8)sk+=stars2(p)*nite()*smoothstep(.34,.12,u.y)*smoothstep(.5,.9,m.r);sk+=su*st*.9*exp(-dot(p-sun,p-sun)*9.);sk=mix(sk,vec3(dot(sk,vec3(.3,.55,.15)))*vec3(1.02,.97,1.12),.62*smoothstep(-.6,.3,w)*(1.-smoothstep(1.2,2.2,w)));k=mix(k,sk,m.r);
  // sunbeams: walk toward the sun and count the open sky; trunks and leaves on the way cast the shadows
  vec2 su2=vec2((sun.x*as/as)/as/vx*1.,-sun.y/vy)+vec2(.5);vec2 st0=u,dv=(su2-u);float len=length(dv*vec2(as,1.));dv*=min(1.,.62/max(len,.001))/26.;
  float j=fract(52.9829189*fract(dot(floor(ssCoord.xy),vec2(.06711056,.00583715)))),ra=0.,wt=0.;st0+=dv*j;for(int i=0;i<26;i++){float f=1.-float(i)/32.;ra+=gapAt(st0,4.6)*f;wt+=f;st0+=dv;}ra/=wt;
  float an=atan(p.x-sun.x,sun.y-p.y+.0001);ra=(ra*1.5+.05)*mix(.85,.35+1.1*smoothstep(.30,.75,ns(vec2(an*17.,t*.05))*.65+ns(vec2(an*41.+5.,-t*.07))*.35),smoothstep(.04,.55,length(p-sun)));if(ni)ra*=.55;
  float glow=exp(-len*1.55);
  // rolling fog in five layers, far to near; whatever stands in front of a layer hides it
  float mo=smoothstep(12.5,8.,uH)*D,am2=mix(.27,.56,smoothstep(-3.2,-.3,w))+.27*mo;
  vec3 fa=mix(lin(sky(.10)),am*vec3(1.,1.06,1.02)*1.15,mix(.55,.86,smoothstep(-.4,.4,w)*(1.-smoothstep(1.,2.,w)))),fs=su*st;float gy=.66-.17*smoothstep(.30,.95,u.x);
  k=mix(k,fa*.80+fs*(ra*.55+glow*.16),(1.-exp(-sq(z)*1.25*am2))*(1.-.55*m.r));
  for(int i=4;i>=0;i--){float f=float(i),zi=.16+.16*f,sc=1.3+f*.75;vec2 c=vec2((p.x+pan.x*3.*(1.-zi))*sc-t*(.085-.010*f)+f*7.3,p.y*sc*2.1+t*.012*(1.+f*.3)+f*3.1);
    float n=fbm(c+vec2(0.,.55*ns(c*.7+t*.03)));float gl0=mix(1.02,gy,zi*1.25),h=max(gl0-u.y,0.);
    float de=smoothstep(.36,.80,n)*(exp(-h*5.2)*1.55+.16)+.05*exp(-h*3.);
    float op=(1.-exp(-de*am2*1.30))*smoothstep(zi-.05,zi+.07,z);
    k=mix(k,fa*(.78+.30*n)+fs*(ra*(.75+.5*n)+glow*.24),op*.88);}
  k+=fs*ra*(.05+.42*z)*(.55+glow)*(am2+.10); // the beams themselves
  float v=dot(p*vec2(.62,.80),p*vec2(.62,.80));k*=1.-.55*v;
  put(grade(k));}
`,
    seashore: `
// Film of Seaside Beach: limited-range BT.709 I420, or the original RGB still.
uniform int uFilm;
vec3 filmRGB(vec2 u){
  if(uFilm==0)return texture(uD,u).rgb;
  float y=(texture(uD,u).r-16./255.)*(255./219.);
  vec2 c=(vec2(texture(uN,u).r,texture(uS,u).r)-128./255.)*(255./224.);
  return clamp(y+vec3(1.5748*c.y,-.187324*c.x-.468124*c.y,1.8556*c.x),0.,1.);
}
float filmLuma(vec2 u,float lod){
  vec3 v=textureLod(uD,u,lod).rgb;
  return uFilm==0?dot(v,vec3(.3,.6,.1)):clamp((v.r-16./255.)*(255./219.),0.,1.);
}
void ssMain(){vec2 p=P;float as=uR.x/uR.y,vx=min(1.,as/1.6),vy=min(1.,1.6/as);vec2 u=vec2(.5+vx*p.x/as,.5-p.y*vy);
  float D=day(),U=dusk(),N=(1.-D)*(1.-U);vec3 lp=lamp();const float HZ=-.252;
  vec3 v=filmRGB(u);float y=uFilm==0?dot(v,vec3(.3,.6,.1)):filmLuma(u,0.),up=smoothstep(HZ-.004,HZ+.006,p.y),sk=up*smoothstep(.36,.52,y);
  float e=smoothstep(0.,1.,clamp((p.y-HZ)/.75,0.,1.));
  vec3 du=mix(vec3(1.,.72,.52),vec3(.50,.50,.66),e);du=mix(vec3(.80,.60,.55),du,smoothstep(HZ-.06,HZ+.01,p.y));
  vec3 a=lin(v),b=lin(v*du)+lin(vec3(.38,.15,.03))*exp(-length((p-vec2(-.6,HZ+.02))*vec2(1.,1.7))*2.6)*(.35+.65*y);
  // night: darker, bluer, with the bright haze by the sun taken out of the sky
  vec3 ns0=mix(vec3(.0125,.020,.050),vec3(.0022,.0036,.0135),smoothstep(0.,.8,(p.y-HZ)/.7));
  float yl=y*y;vec3 n=mix(yl*vec3(.034,.052,.110)*(.55+.6*lp.z),ns0*(.80+.35*y),sk);
  if(N>.01){vec2 mo=vec2(lp.x*.95,HZ-.02+max(lp.y+.03,0.)*1.75);float ds=length(p-mo);
    n+=(stars2(p)+milky(p))*nite()*sk*smoothstep(0.,.20,p.y-HZ)*(1.-.75*exp(-ds*5.));
    if(uH>19.35||uH<5.35)n=mix(n,moonOn(n,p-mo,mo.y-HZ,lp.z),mix(.0,1.,sk));
    float cl=smoothstep(.50,.78,fbm(vec2(p.x*1.4+uT*.010,p.y*6.+4.)))*sk;n=mix(n,vec3(.016,.022,.045)+vec3(.13,.15,.20)*exp(-ds*7.)*lp.z,cl*.42);
    // moonlight on the water: the film's own wavelets, lit in a path under the moon
    float dd=max(HZ-p.y,0.),fl=filmLuma(u,4.5),cr=smoothstep(.0,.16,y-fl+.015);
    float pa=exp(-sq((p.x-mo.x)/(.035+dd*.62)));float w=(1.-up)*lp.z*smoothstep(HZ-.02,HZ+.10,mo.y);
    n+=vec3(.62,.74,1.)*w*(pa*(cr*1.15+.045)+exp(-sq((p.x-mo.x)/.45))*cr*.09);}
  put(grade(a*D*(1.-U)+b*U+n*N));}
`,
    earth: `
vec3 ecef(vec2 a){return vec3(cos(a.x)*cos(a.y),cos(a.x)*sin(a.y),sin(a.x));}
vec2 uvOf(vec3 w){return vec2(atan(w.y,w.x)/(2.*PI)+.5,.5-asin(clamp(w.z,-1.,1.))/PI);}
float cloud(vec3 w,float l){vec2 u=uvOf(w);u.x+=uT*.00035;float c=textureLod(uC,u,l).r;return pow(smoothstep(.03,.80,c),.85)*smoothstep(.998,.985,abs(w.z));}
void ssMain(){vec2 p=P;const float R=.425;vec2 q=p/R;float r=length(q);
  // the globe sways slowly around your part of the world
  vec2 v=vec2(clamp(uE.x,-1.2,1.2),uE.y+.17*sin(uT*.06));vec3 F=ecef(v),E=vec3(-sin(v.y),cos(v.y),0.),U=cross(F,E);
  vec3 S=ecef(uE.zw);vec3 L=vec3(dot(S,E),dot(S,U),dot(S,F));
  vec3 col=vec3(.004,.004,.008)+vec3(.05,.05,.09)*pow(fbm(p*1.5+3.),3.)*.8+vec3(.90,.91,1.)*stars(p+uT*.0003,56.)*.70;
  float px=1.4/(R*uR.y);
  if(r<1.+px){vec2 qs=q*min(1.,.9995/max(r,1e-4));float z=sqrt(max(1.-dot(qs,qs),0.));vec3 w=normalize(qs.x*E+qs.y*U+z*F);vec2 uv=uvOf(w);
    float lod=max(uM.y-.3+.5*log2(1./max(z,.12)),0.),l2=max(lod-1.,0.);
    vec3 t=pow(textureLod(uD,uv,lod).rgb,vec3(2.1));float sea=smoothstep(.35,.75,textureLod(uC,uv,l2).b);
    // mountains lean the surface towards or away from the sun
    float e=1./2048.*exp2(l2),cw=max(length(w.xy),.08);vec3 te=vec3(-w.y,w.x,0.)/cw,tn=cross(w,te);
    float hx=(textureLod(uC,uv+vec2(e,0.),l2).g-textureLod(uC,uv-vec2(e,0.),l2).g)/cw,hy=textureLod(uC,uv-vec2(0.,e),l2).g-textureLod(uC,uv+vec2(0.,e),l2).g;
    vec3 nb=normalize(w-(hx*te+hy*tn)*4.5*(1.-sea));
    float d=dot(w,S),sun=smoothstep(-.09,.16,d),lt=(.10+.90*max(dot(nb,S),0.))*sun;
    vec3 sc=mix(vec3(1.,.80,.66),vec3(1.,.985,.96),smoothstep(-.02,.30,d));
    float y=dot(t,vec3(.3,.6,.1));
    // dusty browns and olives, and a dark slate sea, as in NASA's own photos of the globe
    vec3 land=(mix(vec3(y)*vec3(1.12,1.,.84),t,.50)*vec3(1.09,.96,.90)*1.45+.008)/(1.+3.6*y);
    vec3 water=vec3(.0062,.0165,.037)+vec3(dot(t,vec3(.2,.5,.3)))*vec3(.30,.62,.60);
    vec3 k=mix(land,water,sea);
    vec3 toS=S-w*d;float c=cloud(w,l2),c1=cloud(normalize(w+toS*.010),l2),c2=cloud(normalize(w+toS*.022),l2);
    k*=1.-.55*max(c1,c2*.8);
    k*=lt*sc*2.1;
    vec3 H=normalize(S+F);float nh=max(dot(w,H),0.);k+=sc*(pow(nh,380.)*.30+pow(nh,70.)*.17+pow(nh,14.)*.045)*(.75+.5*ns(uv*900.))*sea*sun*(1.-c);
    // clouds: bright towards the sun, gray on their far side
    float body=clamp(.80+(c-c2)*1.1,.35,1.25);
    k=mix(k,vec3(.97,.98,1.)*(sc*lt*2.05*body+vec3(.0012,.0016,.0035)),c*.92);
    // city lights
    float li=textureLod(uN,uv,max(lod-.4,0.)).r;li=pow(li,2.)*1.5+li*.05;float dk=smoothstep(.05,-.13,d);
    k+=vec3(1.,.76,.50)*li*dk*(1.-.80*c)*.95;k+=(t*vec3(.010,.014,.022)+vec3(.0005,.0010,.0028))*dk;
    // air: a thin haze that thickens into a blue edge
    float air=pow(1.-z,3.2),ds=smoothstep(-.20,.45,d);
    k+=vec3(.015,.024,.040)*lt;k=mix(k,mix(vec3(.42,.38,.40),vec3(.40,.60,.88),smoothstep(-.10,.20,d))*ds*.95,air*.72*ds);
    k=k*(2.51*k+.03)/(k*(2.43*k+.59)+.14);k=pow(clamp(k,0.,1.),vec3(1./2.2));
    col=mix(col,k,smoothstep(1.+px,1.-px,r));}
  float g=max(r-1.,0.),ld=dot(vec3(q/max(r,.01),0.),L);
  col+=vec3(.42,.64,.95)*(exp(-g*95.)*.60+exp(-g*22.)*.07)*smoothstep(1.-px,1.+px,r)*(.05+.95*smoothstep(-.35,.40,ld));
  put(col);}
`,
    jupiter: `
// Jupiter in ultraviolet: uD its cloud map (north pole down to 30 degrees south)
const float TB=.21; // how far the north pole leans toward us
float ring(vec2 e,float rho,float t){float w=ns(e*2.3+vec2(t*.05,4.));return .345+.050*(w-.5)+.018*(ns(e*7.+vec2(0.,t*.08))-.5);}
vec3 glow(vec3 n,float h,vec3 M,vec3 e1,vec3 e2,inout float was){float m=dot(n,M);if(m<.80||h>.34)return vec3(0.);
  float rho=acos(min(m,1.));if(rho>.50){was=-9.;return vec3(0.);}vec2 e=normalize(vec2(dot(n,e1),dot(n,e2))+1e-5);
  // softer patches inside the oval
  vec3 pa=vec3(0.);if(rho<.34&&h<.03)pa=vec3(.20,.50,1.)*smoothstep(.52,.80,fbm(e*rho*vec2(9.,15.)+vec2(uT*.03,-uT*.05)))*smoothstep(.34,.24,rho)*1.5*exp(-h/.008);
  if(rho<.20){was=-9.;return pa;}float rg=rho-ring(e,rho,uT),dr=was<-5.?0.:rg-was;was=rg;rg-=dr*.5;float wi=sqrt(sq(.015)+sq(dr*.62)),o=rg/wi;if(o<-4.||o>2.2)return pa;
  float cu=ns(e*3.1+vec2(uT*.035,-uT*.02)),st=ns(e*24.+vec2(uT*.10,uT*.06)),fi=ns(e*95.+vec2(-uT*.22,uT*.13));
  float tall=smoothstep(.46,.86,cu*.42+st*.76),H=.008+.105*tall*tall+.022*st;
  float br=(.015/wi)*(.62+2.3*smoothstep(.36,.72,cu))*(.16+1.7*st*st)*(.35+1.1*fi)*(o<0.?exp(-o*o*.30):exp(-o*o*1.2));
  float fa=exp(-h/H)*smoothstep(1.,.45,sqrt(h/.34));vec3 col=mix(vec3(.10,.10,1.),vec3(.24,.50,1.),smoothstep(.10,.80,fa));col=mix(col,vec3(.30,.13,1.),smoothstep(.50,.10,fa)*.50);
  return col*br*fa+pa;}
void ssMain(){vec2 p=P;const float R=.99;vec2 q=rot(-.10)*(p-vec2(-.05,-.865))/R;q.y*=1.03;float r=length(q);
  float tu=uT*.0045,a=(uH-12.)/12.*PI;vec3 su=normalize(vec3(sin(a),.16,cos(a)));float ca=cos(TB),sa=sin(TB);
  vec3 A=vec3(0.,ca,sa),F=vec3(0.,-sa,ca);vec3 c=vec3(0.);float px=1.5/(uR.y*R);
  vec3 lm=vec3(q/max(r,1e-3),0.);float rl=smoothstep(-.55,.75,dot(lm,su));
  if(r>1.-px)c+=stars2(p*1.05)*.8+vec3(.0006,.0009,.0035);
  if(r<1.+px){vec3 n=vec3(q,sqrt(max(1.-r*r,0.)));float la=asin(clamp(dot(n,A),-1.,1.)),lo=atan(n.x,dot(n,F))+tu;
    float co=(PI*.5-la)*1.34;vec2 uv=vec2(lo/(2.*PI)+.30,co/(PI*2./3.));vec2 gx=dFdx(q),gy=dFdy(q);
    float lod=clamp(log2(6144./(2.*PI)*length(gy)/max(n.z,.12)*.55),0.,6.);
    // the clouds drift: each band has its own wind
    float wd=sin(co*17.)*.6+sin(co*31.)*.4,f=fract(uT*.006);vec3 t0=lin(textureLod(uD,uv+vec2(wd*.006*(f-.5),0.),lod).rgb),t1=lin(textureLod(uD,uv+vec2(wd*.006*(fract(f+.5)-.5),0.),lod).rgb);
    vec3 t=mix(t1,t0,1.-abs(2.*f-1.));
    float d=dot(n,su),l=smoothstep(-.13,.95,d);l=l*1.42*(.40+.60*sqrt(n.z));
    vec3 k=t*l*mix(vec3(1.25,.80,.62),vec3(1.),smoothstep(0.,.42,d));k+=t*vec3(.006,.007,.022);
    // the air at the edge catches the sun
    float ed=pow(1.-n.z,3.5);k+=vec3(.16,.30,.95)*ed*(rl*.30+.02);k+=vec3(.55,.68,1.)*pow(1.-n.z,11.)*rl*.55;
    c=mix(c,k,smoothstep(1.+px,1.-px,r));}
  c+=vec3(.10,.17,.75)*(exp(-(r-1.)*46.)*(.02+.30*rl)+exp(-(r-1.)*11.)*(.006+.022*rl))*step(1.,r);
  // auroras: thin curtains standing on an oval around the magnetic pole, summed over height
  float ni=1.-.42*day();
  if(q.y>.60&&abs(q.x)<.66&&r<1.34){float ph=tu*1.;vec3 M=normalize(A+.10*(cos(ph)*F+sin(-ph)*vec3(1.,0.,0.)));vec3 e1=normalize(cross(M,F)),e2=cross(e1,M);
    float j=fract(52.9829189*fract(dot(floor(ssCoord.xy)+5.588238*mod(floor(uT*30.),64.),vec2(.06711056,.00583715))));vec3 g=vec3(0.);float was=-9.;
    if(r<1.)for(int i=0;i<24;i++){float x=(float(i)+j)/24.,h=x*x*.34,rr=1.+h;g+=glow(vec3(q,sqrt(rr*rr-r*r))/rr,h,M,e1,e2,was)*x*.0283;}
    // above the edge: walk along the line of sight, so the far side stays smooth
    else{float zm=min(.56,sqrt(1.7956-r*r));for(int i=0;i<36;i++){float z=zm*(1.-2.*(float(i)+j)/36.),rr=sqrt(r*r+z*z);g+=glow(vec3(q,z)/rr,rr-1.,M,e1,e2,was)*zm/18.*.42;}}
    c+=g*19.*ni;
    // the bright foot of the current that runs from Io, with its trail
    if(r<1.){vec3 n=vec3(q,sqrt(1.-r*r));float rh=acos(min(dot(n,M),1.)),an=atan(dot(n,e2),dot(n,e1)),ia=-PI*.5+.9*sin(uT*.012+.6),da=an-ia;
      c+=vec3(.35,.68,1.)*ni*(exp(-(sq((rh-.47)/.006)+sq(da/.014)))*1.6+exp(-sq((rh-.47)/.005))*step(0.,da)*exp(-da*7.)*.28);}
  }
  // its light spreads over the pole
  vec2 gl=(q-vec2(.0,.945))*vec2(1.,2.6);c+=vec3(.045,.10,.55)*exp(-dot(gl,gl)*9.)*.13*ni;
  put(grade(c));}
`,
    sky: `
float cl(vec2 q){float w=fbm(q*.9+vec2(uT*.022,1.));return fbm(q*1.5+vec2(uT*.040,0.)+w*1.05);}
void ssMain(){vec2 p=P;float D=day(),U=dusk(),N=(1.-D)*(1.-U),wet=max(uW.y,uW.z*.6);
  float clr=1.-smoothstep(.56,.80,max(max(uW.x,wet),uW.w*1.2));
  vec3 col=sky(p.y+.5);
  vec2 s=sunAt(),m=moonAt();s=vec2(s.x*.55,-.60+(s.y+.03)*2.38);m=vec2(m.x*.60,-.60+(m.y+.02)*2.70);float ds=length(p-s),dm=length(p-m);
  vec3 sc=mix(vec3(1.,.97,.90),vec3(1.,.74,.48),U);float up=max(D,U);
  col=mix(col,dot(col,vec3(.33))*vec3(.86,.93,1.03)*.88,clamp(wet+uW.w*.5+(1.-clr)*.55,0.,1.)*.8);
  if(uH>5.35&&uH<19.35)col=grade(sunOn(lin(col),p-s,up*clr));
  col+=vec3(.88,.91,1.)*stars(p+uT*.0004,58.)*nite()*clr;
  if(uH>18.||uH<6.)col=mix(col,pow(clamp(moonOn(lin(col),p-m,p.y+.52,N),0.,1.),vec3(1./2.2)),clr);
  vec2 q=vec2(p.x*1.05,p.y*1.75)*1.35+4.;float n=cl(q);
  float t=mix(.80,.20,uW.x)-.085*smoothstep(.30,.50,uW.x)*(1.-smoothstep(.60,.80,uW.x)); /* partly cloudy: about half the sky */ float d=smoothstep(t,t+mix(.46,.24,smoothstep(.24,.5,uW.x)),n);
  float full=smoothstep(.80,.94,uW.x);d=max(d,full);d*=1.-.75*exp(-sq(ds/.11))*clr*up;
  vec3 lp=lamp();lp.xy=uH>5.35&&uH<19.35?s:m;vec2 l=normalize(mix(lp.xy-p+1e-4,vec2(.3,1.),smoothstep(.80,.94,uW.x)));float n2=cl(q+l*.16);
  float lit=clamp(.62+(n-n2)*3.6*lp.z,0.,1.);
  vec3 hi=mix(mix(vec3(.24,.26,.42),vec3(1.,.995,.985),D),vec3(1.,.72,.58),U*.85);
  vec3 lo=mix(mix(vec3(.055,.06,.14),vec3(.60,.68,.79),D),vec3(.42,.28,.46),U*.85);
  hi=mix(hi,hi*vec3(.58,.62,.68),wet);lo=mix(lo,lo*vec3(.55,.58,.64),wet);
  lit=mix(lit*.62+.12,lit,clr);float gray=full*(1.-wet)*(1.-uW.w); // full cloud: thick, soft gray billows and no sky
  if(gray>0.){float big=fbm(q*.55+vec2(uT*.012,7.)),fine=fbm(q*3.1+vec2(uT*.05,2.));
    lit=mix(lit,clamp(.46+(n-.48)*1.15+(big-.47)*1.5+(fine-.47)*.35+(n-n2)*1.3,0.,1.),gray);
    hi=mix(hi,mix(vec3(dot(hi,vec3(.33))),hi,.35)*vec3(.86,.88,.90),gray);lo=mix(lo,mix(vec3(dot(lo,vec3(.33))),hi,.30)*vec3(.74,.76,.79),gray);}vec3 cc=mix(lo,hi,lit)+hi*.12*exp(-ds*5.)*up*clr;
  col=mix(col,cc,d*.96);
  if(uW.y>.01)for(int i=0;i<4;i++){float f=float(i);
    vec2 g=vec2((p.x+p.y*.13)*(26.+13.*f)+f*7.,p.y*(1.5+.4*f)+uT*(2.7-.32*f));g.y+=h1(vec2(floor(g.x),f+3.))*9.;vec2 id=floor(g),w=fract(g);
    float h=h1(id+f*17.);float x=abs(w.x-.2-.6*h1(id+5.));
    col+=vec3(.72,.80,.92)*step(.48,h)*smoothstep(.055,0.,x)*smoothstep(0.,.35,w.y)*smoothstep(.62,.36,w.y)*uW.y*(.30-.045*f);}
  if(uW.z>.01)for(int i=0;i<5;i++){float f=float(i),k=7.+f*5.;
    vec2 g=(p+vec2(sin(uT*.35+p.y*3.+f)*.025,uT*(.085-.010*f)))*k;vec2 id=floor(g),w=fract(g)-.5;
    vec2 o=(vec2(h1(id+f*9.),h1(id+f*9.+4.))-.5)*.62;
    col=mix(col,mix(vec3(.72,.77,.92),vec3(1.),up),smoothstep(.115,.03,length(w-o))*step(.60,h1(id+2.7+f))*uW.z*(.92-.12*f));}
  if(uW.w>.01){float g=fbm(vec2(p.x*1.1+uT*.02,p.y*2.6))*.55+fbm(vec2(p.x*2.-uT*.028,p.y*4.+3.))*.45;
    vec3 fc=mix(mix(vec3(.16,.18,.26),vec3(.86,.89,.92),D),vec3(.90,.70,.64),U*.8);
    col=mix(col,fc,uW.w*clamp(.36+g*1.05-p.y*.55,0.,.97));}
  put(col);}
`,
    galaxy: `
// the Andromeda galaxy from a photo: uD the galaxy without its stars, uN the stars alone, so the two can drift apart
vec2 fold(vec2 u){return 1.-abs(1.-mod(u,2.));}
vec3 field(vec2 q,float b){return lin(textureGrad(uN,fold(q),dFdx(q),dFdy(q)).rgb)*b;}
void ssMain(){vec2 p=P;float a=(uH-21.5)*PI/12.+.42,t=uT;
  // the whole sky turns once a day, as it does outside; the view glides in and out
  vec2 pan=vec2(sin(t*.021),cos(t*.017))*.030;float z=1.10+.13*sin(t*.032-1.1);
  vec2 q=rot(a)*(p-pan*.6)/z,s=rot(a)*(p-pan*1.5)/(1.02+(z-1.02)*1.45);const vec2 k=vec2(1./1.7778,-1.);
  vec2 g=q*k+.5,h=s*k+.5;
  vec2 e=smoothstep(vec2(.0),vec2(.16),min(g,1.-g));float in_=e.x*e.y;
  vec3 b=lin(texture(uD,clamp(g,.002,.998)).rgb);float y=dot(b,vec3(.3,.6,.1));
  vec3 c=mix(vec3(.0016,.0015,.0026),b,in_);
  // dust lanes and arms a little clearer, the core soft
  vec3 lo=textureLod(uD,clamp(g,.002,.998),4.5).rgb;lo=lin(lo);c+=(b-lo)*.55*in_;c=max(c,vec3(0.));
  c+=lo*vec3(.20,.17,.24)*in_+vec3(1.,.72,.46)*.05*exp(-length(q*vec2(1.,1.8))*9.)*(1.+.10*sin(t*.35));
  // stars: a slow shimmer that differs from star to star
  vec3 st=field(h,1.);float tw=.80+.42*ns(h*vec2(150.,90.)+vec2(t*.55,-t*.4));c+=st*tw*(1.1-.45*smoothstep(.10,.6,y));
  // a few nearer stars pass in front as the view glides
  vec3 nr=field((rot(a+1.9)*(p-pan*3.4)/(1.+(z-1.02)*2.6)*.62)*k+vec2(.31,.16),1.);c+=nr*smoothstep(.16,.5,dot(nr,vec3(.33)))*.8;
  c=c/(1.+.16*c);put(pow(max(c,0.),vec3(1./2.2)));}
`,
    clothesline: `
void ssMain(){vec2 p=P;float D=day(),U=dusk();
  vec3 w=mix(mix(vec3(.115,.105,.165),vec3(.885,.875,.86),D),vec3(.93,.74,.62),U*.85);
  w*=.96+.05*fbm(p*7.)+.025*ns(p*150.);
  float up=max(D,U);
  vec2 q=rot(.22)*p;float win=smoothstep(-.78,-.62,q.x+q.y*.25)*smoothstep(.80,.60,q.x+q.y*.25);
  float s=0.;
  for(int i=0;i<4;i++){float f=float(i);float a=-1.02+f*.31+.06*sin(uT*.6+f*1.4)+.025*sin(uT*1.4+f)+uW.y*(.13+.05*sin(uT*6.3+f*2.)); // uW.y: the gust
    
    vec2 b=p-vec2(-.86,.50);b=rot(a)*b/1.35;
    s=max(s,smoothstep(.016,.0,abs(b.y))*step(0.,b.x)*step(b.x,.74)*.6);
    for(int j=0;j<9;j++){float g=float(j);float x=.10+g*.076;
      for(int k=0;k<2;k++){float v=k==0?1.:-1.;
        vec2 z=b-vec2(x,0.);z=rot(-v*(.80-.03*g+.05*sin(uT*.9+g+f)+.16*uW.y*sin(uT*10.+g*1.3+f*2.)))*z;z.x-=.105-.005*g;
        s=max(s,smoothstep(1.25,.45,length(z/vec2(.112-.005*g,.021))));}}}
  vec3 lt=mix(vec3(1.),vec3(1.05,.93,.86),U);
  w*=mix(vec3(1.),mix(vec3(.80,.80,.85),lt*1.06,win),up);
  w*=1.-s*.24*up*(.45+.55*win);
  w*=1.-.22*sq(length(p)/.95);
  put(w);}
`,
};
