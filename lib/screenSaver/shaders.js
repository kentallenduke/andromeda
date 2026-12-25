// The screen saver's scenes (spec 162). Prism & Ember draws the betta picture first.
// uR size in px, uT seconds, uH hour of the day (0-24), uW cloud cover / rain / snow / fog, or for windy scenes: sway, steady wind,
// gust at the left edge, gust at the right edge. uE home latitude and longitude, then the point under the sun. uM.y map detail level.
// uP the Prism & Ember palette, uG its tint, sheen, middle and glow strength.
// For Prism & Ember, uW is ember share, corner light, shadow strength and star strength.
// uD, uN, uC and uS are the scene's pictures.
export const HEAD = `uniform vec2 uR; uniform float uT, uH; uniform vec4 uW; uniform vec3 uP[8]; uniform vec4 uG;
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
// Fish position, size and depth, its picture bounds, bubbles and glass coverage.
uniform vec4 uF;
uniform vec4 uZ;
uniform vec4 uB[5];
uniform float uL[5];
uniform float uY[5];
float tankZoom() {
    return max(1., 1.6 * uR.y / uR.x);
}
float pixelHeight() {
    return uR.y / tankZoom();
}
const vec3 T[7] = vec3[7](vec3(1170, 150, 560), vec3(110, 700, 500), vec3(1030, 690, 380), vec3(470, 380, 340),
    vec3(780, 400, 270), vec3(905, 175, 150), vec3(600, 735, 190));
const vec2 K[7] = vec2[7](vec2(3, 13), vec2(178, 9), vec2(182, 4), vec2(-2, 0),
    vec2(181, 0), vec2(4, 0), vec2(-3, 2));
const vec2 ld = vec2(-.552, -.834);
vec2 C[7];
mat2 M[7];
float tri(vec2 p, float r) {
    const float k = 1.7320508;
    p.x = abs(p.x)-r;
    p.y = p.y+r/k;
    if (p.x+k*p.y>0.) p = vec2(p.x-k*p.y, -k*p.x-p.y)/2.;
    p.x -= clamp(p.x, -2.*r, 0.);
    return -length(p)*sign(p.y);
}

float at(int i, vec2 u) {
    float R = T[i].z, ro = R*.255;
    return tri(M[i]*vec2(u.x-C[i].x, C[i].y-u.y), R*.866-ro*1.732)-ro;
}

float soft(float d, float s) {
    return 1./(1.+exp(clamp(1.7*d/s, -30., 30.)));
}

float rad(vec2 u, vec2 c, float r) {
    return sq(clamp(1.-length(u-c)/r, 0., 1.));
}

vec3 bg(vec2 u) {
    float t = clamp(u.x/1280.*.55+(1.-u.y/800.)*.45, 0., 1.);
    vec3 c = t<.5?mix(uP[0], uP[1], t*2.):mix(uP[1], uP[2], t*2.-1.);
    c = mix(c, uP[4], mix(rad(u, vec2(120, 820), 740.), rad(u, vec2(80, 0), 740.), uW.x)*.85);
    c = mix(c, uP[5], rad(u, vec2(660, 400), 540.)*uG.z);
    c = mix(c, uP[3], mix(rad(u, vec2(1080, 60), 760.), rad(u, vec2(1200, 820), 700.), uW.x)*uG.w);
    return 1.-(1.-c)*(1.-uW.x*uW.y*vec3(1., .62, .26)*pow(clamp(1.-length(u-vec2(1300, 830))/480., 0., 1.), 2.4));
}

vec3 glass(int i, vec2 u, vec3 c) {
    float k = clamp(dot(u-C[i], ld)/T[i].z*.6+.4, 0., 1.);
    return mix(mix(c, uP[6], uG.x), uP[6], uG.y*k*k);
}

// ---- the betta: a 3D model drawn to its own picture first (light in rgb, how much it covers in alpha)
vec2 onFish(vec2 u) {
    vec2 p = ((u-uF.xy)/uF.z-uZ.xy)/uZ.zw;
    return vec2(.5+.5*p.x, .5-.5*p.y);
}

bool near(vec2 u) {
    vec2 v = abs(onFish(u)-.5);
    return max(v.x, v.y)<.499;
}

float line(int i, vec2 u, float w, out float f) {
    float d = at(i, u);
    f = 0.;
    if (abs(d)>w*4.+22.) return 0.;
    vec2 e = vec2(1.5, 0), g = normalize(vec2(at(i, u+e.xy)-d, at(i, u+e.yx)-d)+1e-5);
    float y = K[i].y, s = length(vec2(max(w, 420./pixelHeight()), y*.7));
    float b = (.35+.65*pow(max(dot(g, ld), 0.), 1.2))*(y>0.?.55*(1.+.06*y):1.);
    f = b*exp(-.5*sq(d/length(vec2(6., s))))*.13;
    return b*exp(-.5*sq(d/s))*min(1., 1.1/s);
}

vec3 lines(vec2 u, vec3 c, float w) {
    for (int i = 0;i<7;i++) {
        float f, l = line(i, u, w, f);
        c = 1.-(1.-c)*(1.-uP[7]*(l+f)*.85);
    }
    return c;
}

vec3 field(vec2 u) {
    vec3 c = bg(u);
    for (int j = 0;j<5;j++) {
        float k = soft(at(j, u), 62.);
        c *= 1.-uW.z*.45*soft(at(j, u-vec2(6., 14.)), 80.)*(1.-k);
        c = mix(c, glass(j, u, c), k);
    }
    return c;
}

// Liquid glass: the sharp triangles from nearest to farthest, (uY: 1 when the fish is behind that one).
const int GO[5] = int[5](4, 5, 3, 6, 2);
// The lens tapers to nothing at the edge, squeezes the picture there and stretches it just inside.
// It ends before the inner corners, where the nearest edge changes: a bend there would show a part twice.
vec2 bend(int i, vec2 u, out float shine) {
    float d = at(i, u), band = T[i].z*.34;
    shine = 0.;
    if (d>0.) return vec2(0);
    float t = min(-d/band, 1.), s = 1.-t, x = t/.15;
    vec2 o = (C[i]-u)*.07*t*t*(3.-2.*t);
    if (s>0.) {
        vec2 e = vec2(1.5, 0), g = normalize(vec2(at(i, u+e.xy)-d, at(i, u+e.yx)-d)+1e-5);
        o -= g*band*.32*x*exp(1.-x)*min(1., max(.75-t, 0.)/.15);
        float r = max(1.+d/(T[i].z*.2), 0.);
        shine = r*r*r*(.25+.75*sq(dot(g, ld)));
    }
    return o;
}

vec3 betta(vec2 u, vec2 off, vec3 c, vec3 back) {
    float far = clamp((uF.w-150.)/750., 0., 1.);
    float l = max(0., log2(720000./(uZ.z*uF.z*pixelHeight())))+far*1.3, h = 0.;
    vec2 v = u+off;
    for (int i = 0;i<4;i++) {
        float a = float(i)*1.571+.6;
        h += .25*textureLod(uD, onFish(v-vec2(6., 14.)+13.*vec2(cos(a), sin(a))), 5.).a;
    }
    c *= 1.-uW.z*.85*min(1., h*2.4);
    // the glass splits colors a little
    vec4 r = textureLod(uD, onFish(u+off*.955), l);
    vec4 g = textureLod(uD, onFish(v), l);
    vec4 b = textureLod(uD, onFish(u+off*1.045), l);
    vec3 a = vec3(r.a, g.a, b.a), f = vec3(r.r, g.g, b.b);
    // far away, it fades into the water
    return mix(c, mix(c, back, min(vec3(1), a*4.))*(1.-a)+f*f, 1.-.30*far);
}

vec3 bubbles(vec2 u, vec3 c, float front) {
    for (int i = 0;i<5;i++) {
        vec4 b = uB[i];
        b.w *= mix(uL[i], 1.-uL[i], front);
        vec2 r = u-b.xy;
        float d = length(r), px = 800./pixelHeight();
        if (d>b.z+3. || b.w <= 0.) continue;
        float w = max(.5, px*.6), n = dot(r/max(d, .01), ld);
        float ring = exp(-.5*sq((d-b.z)/w)), cr = exp(-.5*sq((d-b.z*.7)/(w*1.1)))*smoothstep(.75, .95, n);
        c = 1.-(1.-c)*(1.-uP[7]*b.w*min(1., .06*step(d, b.z)+ring*(.45+.5*max(n, 0.))+cr*.5));
        c += b.w*.8*exp(-dot(r+b.z*vec2(.38, .42), r+b.z*vec2(.38, .42))/(.06*b.z*b.z+px*px*.3));
    }
    return c;
}

void ssMain() {
    vec2 p = P;
    float zoom = tankZoom();
    vec2 u = vec2(p.x * 800. * zoom + 640., 400. - p.y * 800. * zoom);
    for (int i = 0;i<7;i++) {
        float g = float(i);
        C[i] = T[i].xy+vec2(sin(uT*.17+g*1.7), cos(uT*.14+g*2.3))*(22.+g*3.);
        M[i] = rot(radians(K[i].x+10.*sin(uT*.12+g*1.3)));
    }
    vec3 st = vec3(.62, .58, 1.)*stars(p+uT*.0006, 58.)*uW.w*.45, col;
    vec2 v = u, off = vec2(0);
    float w[5], shine[5];
    vec2 V[5];
    // the scene's own lines bend only a little, the fish fully
    for (int k = 0;k<5;k++) {
        V[k] = v;
        vec2 o = bend(GO[k], v, shine[k]);
        w[k] = uY[k];
        v += o*.22;
    }
    // The fish is seen through one triangle after another, so no part of it shows twice where they overlap.
    vec2 seen = u;
    for (int k = 0;k<5;k++) {
        float unused;
        if (w[k]>0.) seen += bend(GO[k], seen, unused)*w[k];
    }
    off = seen-u;
    col = field(v)+st;
    float q, L;
    for (int i = 0;i<2;i++) {
        L = line(i, v, .75, q);
        col = 1.-(1.-col)*(1.-uP[7]*(L+q)*.85);
    }
    // lines behind the fish, then lines in front of it
    vec3 over = vec3(1);
    for (int k = 0;k<5;k++) {
        L = line(GO[k], V[k], .75, q);
        vec3 g = uP[7]*(L+q)*.85+uP[7]*shine[k]*.10;
        col = 1.-(1.-col)*(1.-g*(1.-w[k]));
        over *= 1.-g*w[k];
    }
    vec2 x = u+off;
    col = bubbles(x, col, 0.);
    if (near(x) || near(u+off*.9) || near(u+off*1.1)) {
        vec2 y = uF.xy+(x-uF.xy)*.9;
        col = betta(u, off, col, lines(y, field(y), 11.));
    }
    col = bubbles(x, col, 1.);
    col = 1.-(1.-col)*over;
    col *= 1.-.18*sq(min(length((u-640.*vec2(1, .625))/vec2(900, 640)), 1.));
    put(pow(max(col, 0.), vec3(.4545)));
}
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
    tea: `
// a photo of tea hills under low cloud, as it was taken: uD the picture, uN the hills by distance (r: 0 the front slope, .5 the tea hill,
// 1 beyond it; b: beyond the forest hills) and the photo's own cloud (g). Only the fog moves: slow banks that roll over themselves
float fb6(vec2 p){float a=.5,s=0.;for(int i=0;i<6;i++){s+=a*ns(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.53;}return s*.95;}
// billows carried around slow whirls. Two copies take turns, so the whirls never wind up into threads
float roll(vec2 q,vec2 v,float f){return mix(fb6(q-v*(f-.5)),fb6(q-v*(fract(f+.5)-.5)+vec2(3.7,1.9)),abs(2.*f-1.));}
// one bank: x how thick, y how its billows catch the light from above
vec2 bank(vec2 p,float sc,float sp,float t,float o){vec2 q=vec2(p.x*sc+t*sp,p.y*sc*1.7)+o,a=q*.9+vec2(t*sp*.35,-t*.006);const float e=.12;
  float c=ns(a),cx=ns(a+vec2(e,0.)),cy=ns(a+vec2(0.,e));vec2 v=vec2(cy-c,c-cx)/e*1.15+vec2(-.16,.05);float f=fract(t*.030+o*.37);
  float n=roll(q,v,f);return vec2(n,clamp(n-roll(q+vec2(-.04,.13),v,f),-.11,.16));}
void ssMain(){vec2 p=P;float as=uR.x/uR.y,vx=min(1.,as/1.6),vy=min(1.,1.6/as),t=uT*.7,w=tw();bool ni=uH>19.35||uH<5.35;
  vec2 u=vec2(.5+vx*p.x/as,.5-p.y*vy);vec3 m=texture(uN,u).rgb,k=lin(texture(uD,u).rgb),lp=lamp();lp.y=.12+(lp.y+.02)*.85;
  float D=day(),U=dusk(),mo=smoothstep(12.,7.5,uH)*D,a=m.g;vec3 F=lin(vec3(.755,.700,.708));
  float r1=smoothstep(.5,1.,m.r),r0=min(m.b,r1); // beyond the tea hill, beyond the forest hills
  if(m.r>.01){ // nothing drifts over the front slope
  // the photo's cloud churns, and its lower edge hangs down over the far hills
  vec2 b;float d;if(u.y<.60){b=bank(p,1.7,.010,t,4.);k*=1.+m.g*(b.y*.70+(b.x-.5)*.20)*smoothstep(-.02,.34,u.y);
  d=mix(r0,r1,.45)*smoothstep(.10,-.10,u.y-.325-(b.x-.5)*.45)*1.3;k=mix(k,F*(.90+.9*b.y+.25*(b.x-.5)),1.-exp(-d));a=max(a,1.-exp(-d));}
  // banks in the valleys, the far one first: each lies behind the next ridge, and a thin part spills over it
  for(int i=0;i<2;i++){float f=float(i),y0=mix(.415,.500,f),al=mix(r0+.22*(r1-r0),r1+.20*smoothstep(.1,.5,m.r)*(1.-r1),f);
    float cov=ns(vec2(p.x*1.3+t*mix(.011,.015,f)+f*5.,t*.010+f*9.)),h=(u.y-y0-(cov-.5)*.05)/mix(.085,.095,f);
    if(al<.004||h*h>5.*(.52+(cov-.5)*.60+.06*mo))continue; // no fog can be here
    b=bank(p+vec2(0.,.3*f),mix(3.1,2.3,f),mix(.020,.024,f),t,11.+f*17.);
    d=al*smoothstep(0.,.27+.12*max(h,0.),b.x-.455+(cov-.5)*.60+.06*mo-.20*h*h)*1.35;
    k=mix(k,F*(.88+1.05*b.y+.20*(b.x-.5)),1.-exp(-d));a=max(a,1.-exp(-d));}}
  // the hour's light: midday is the photo itself
  vec3 l=mix(vec3(1.),vec3(1.30,1.00,.74),smoothstep(-2.2,-.2,w));l=mix(l,vec3(.50,.42,.56),smoothstep(-.05,.75,w));
  l=mix(l,vec3(.135,.170,.310),smoothstep(.6,1.4,w));l=mix(l,vec3(.058,.090,.170)*(.75+.35*lp.z),smoothstep(1.3,2.4,w));
  k=mix(k,vec3(dot(k,vec3(.3,.5,.2)))*vec3(.86,1.,1.12),smoothstep(.5,1.9,w)*.72)*l*(1.+.9*(1.-a)*smoothstep(.3,1.6,w));
  // the sun or moon behind the cloud
  float g=exp(-length((p-lp.xy)*vec2(.9,1.1))*2.6)*lp.z;
  k+=(ni?vec3(.050,.078,.150):mix(vec3(.10,.095,.085),vec3(.52,.25,.10),U))*g*a;k*=1.+vec3(.55,.36,.05)*U*g*(1.-a)*(ni?0.:1.);put(grade(k));}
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
vec3 rain(vec3 col,vec2 p,float R){float z=clamp((R-.3)/.7,0.,1.),h=clamp(R-1.,0.,1.);
  // heavy: gray sheets drift across and the bottom goes to spray
  if(h>0.){float s=fbm(vec2((p.x+p.y*.24)*2.6-uT*.16,p.y*.55+uT*.10));
    vec3 veil=mix(vec3(.10,.12,.17),vec3(.56,.61,.66),day());veil=mix(veil,vec3(.34,.30,.36),dusk()*.6);
    col=mix(col,veil,h*(.50*smoothstep(.36,.66,s)+.42*smoothstep(-.02,-.52,p.y)));}
  // drizzle: a fine, bright haze that lifts from the ground
  if(z<1.){vec3 mist=mix(vec3(.13,.15,.21),vec3(.80,.83,.86),day());mist=mix(mist,vec3(.62,.50,.52),dusk()*.6);
    col=mix(col,mist,(1.-z)*(.10+.34*smoothstep(.35,-.55,p.y)));}
  for(int i=0;i<4;i++){float f=float(i);
    vec2 k=vec2(26.+13.*f,1.5+.4*f);float v=2.7-.32*f;
    k=mix(k*vec2(1.75,5.2),k,z);v=mix(v*1.75,v,z);k*=mix(vec2(1.),vec2(1.06,.92),h);v*=mix(1.,1.38,h);
    vec2 g=vec2((p.x+p.y*mix(mix(.05,.13,z),.21,h))*k.x+f*7.,p.y*k.y+uT*v);
    if(z<1.)g.x+=sin(uT*.6+f*2.+p.y*3.)*.35*(1.-z);
    g.y+=h1(vec2(floor(g.x),f+3.))*9.;vec2 id=floor(g),w=fract(g);
    float n=h1(id+f*17.);float x=abs(w.x-.2-.6*h1(id+5.));
    float a=mix(mix(.17,.30,z),.40,h)-.045*f*mix(.6,1.,z);
    col+=vec3(.72,.80,.92)*step(mix(mix(.60,.48,z),.20,h),n)*smoothstep(mix(mix(.10,.055,z),.075,h),0.,x)*smoothstep(0.,.35,w.y)*smoothstep(.62,.36,w.y)*a;}
  return col;}

float cl(vec2 q){float w=fbm(q*.9+vec2(uT*.022,1.));return fbm(q*1.5+vec2(uT*.040,0.)+w*1.05);}
void ssMain(){vec2 p=P;float D=day(),U=dusk(),N=(1.-D)*(1.-U),wet=min(1.,max(uW.y>.01?.72+.28*uW.y:0.,uW.z*.6)),storm=clamp(uW.y-1.,0.,1.);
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
  lit=mix(lit*.62+.12,lit,clr);hi*=1.-.30*storm;lo*=1.-.42*storm;if(uW.y>.01)lit=mix(lit,lit*.35+.5,clamp(1.-uW.y,0.,1.)*.7);float gray=full*(1.-wet)*(1.-uW.w); // full cloud: thick, soft gray billows and no sky
  if(gray>0.){float big=fbm(q*.55+vec2(uT*.012,7.)),fine=fbm(q*3.1+vec2(uT*.05,2.));
    lit=mix(lit,clamp(.46+(n-.48)*1.15+(big-.47)*1.5+(fine-.47)*.35+(n-n2)*1.3,0.,1.),gray);
    hi=mix(hi,mix(vec3(dot(hi,vec3(.33))),hi,.35)*vec3(.86,.88,.90),gray);lo=mix(lo,mix(vec3(dot(lo,vec3(.33))),hi,.30)*vec3(.74,.76,.79),gray);}vec3 cc=mix(lo,hi,lit)+hi*.12*exp(-ds*5.)*up*clr;
  col=mix(col,cc,d*.96);
  if(uW.y>.01)col=rain(col,p,uW.y);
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
