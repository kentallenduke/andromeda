// Cogl snippets for the betta picture. Each triangle has a single part number.

export const VERTEX_DECLARATIONS = `
attribute vec4 fishPosition, fishNormal, fishDetail;
varying vec3 vN, vE, vQ;
varying vec4 vC;
varying float vI;
// spine: x, z, cos, sin | tail beat, cheek fin beat, effort, sideways drag | pitch cos, sin, lean cos, sin
uniform vec4 fishSpine[21];
uniform vec4 fishMotion;
uniform vec4 fishTilt;
uniform vec4 fishFrame;
uniform vec3 fishGirth[24];
uniform float fishTime;
const float S0 = -160., DS = 30.5;
void spine(float s, out vec2 p, out vec2 d) {
    float f = clamp((s-S0)/DS, 0., 19.999), i = floor(f), t = f-i;
    vec4 a = fishSpine[int(i)], b = fishSpine[int(i)+1];
    float t2 = t*t, t3 = t2*t;
    p = (2.*t3-3.*t2+1.)*a.xy+(t3-2.*t2+t)*DS*a.zw+(3.*t2-2.*t3)*b.xy+(t3-t2)*DS*b.zw;
    d = normalize(mix(a.zw, b.zw, t));
    p += d*(s-S0-DS*(i+t));
}

// How far a fin billows sideways at (s,y): ripples to the edge, and the tips trailing behind a turn.
float cloth(vec2 q, float part) {
    float tail = smoothstep(125., 400., q.x);
    float d = smoothstep(55., 250., abs(q.y-4.));
    float a = atan(q.y-4., max(q.x-112., 1.));
    return part<1.5
        ? 15.*tail*sin(a*5.-fishTime*1.7)+7.*tail*sin(a*11.+fishTime*1.15+1.)-fishMotion.w*70.*d*tail
        : 17.*d*sin(q.x*.028-fishTime*1.5+part)+6.*d*sin(q.x*.07+fishTime*1.1)-fishMotion.w*90.*d*d;
}

// Half the body's width at (s,y); 0 outside it. Fins use it to stay clear of the body.
vec3 rib(float s) {
    float f = clamp((s+152.)/274.*23., 0., 22.999), i = floor(f);
    return mix(fishGirth[int(i)], fishGirth[int(i)+1], f-i);
}

float girth(vec2 q) {
    vec3 r = rib(q.x);
    float h = (r.y-r.x)*.5, y = (q.y-(r.x+r.y)*.5)/max(h, 1.);
    return r.z*pow(max(1.-y*y, 0.), .46)*step(-152., q.x)*step(q.x, 122.);
}

// nothing billows inside the body
float billow(vec2 q, float part) {
    if (part<1.5) return cloth(q, part);
    vec3 r = rib(q.x);
    return cloth(q, part)*smoothstep(2., 85., part<2.5?r.x-q.y:q.y-r.y);
}

// Pitch and lean about the body, then a slight look from above.
void turn(inout vec3 v, vec3 F, vec3 R) {
    float f = dot(v, F), r = dot(v, R), y = v.y;
    vec2 a = vec2(fishTilt.x*f-fishTilt.y*y, fishTilt.y*f+fishTilt.x*y);
    vec2 b = vec2(fishTilt.z*r-fishTilt.w*a.y, fishTilt.w*r+fishTilt.z*a.y);
    v = F*a.x+R*b.x+vec3(0, b.y, 0);
    v.yz = vec2(.993*v.y-.122*v.z, .122*v.y+.993*v.z);
}
`;

export const VERTEX = `
vec3 q = fishPosition.xyz, n = fishNormal.xyz;
float part = fishPosition.w, e = fishMotion.z;
if (part>.5 && part<3.5) {
    float d = smoothstep(55., 250., abs(q.y-4.)), w = smoothstep(130., 420., q.x);
    if (part<1.5) {
        q.y = 4.+(q.y-4.)*(1.+w*(.05*sin(fishMotion.x*.5)-.10*e));
    } else {
        q.x += d*(16.*e+10.*sin(fishMotion.x*.7-abs(q.y)*.012))*(1.-.85*smoothstep(20., 200., q.x));
    }
    float h = 2., l = billow(q.xy, part);
    n = vec3(-(billow(q.xy+vec2(h, 0), part)-l)/h, -(billow(q.xy+vec2(0, h), part)-l)/h, 1.);
    q.z = l;
} else if (part>3.5 && part<4.5) {
    float u = fishDetail.z;
    q.x += u*u*(20.*e+9.*sin(fishMotion.x*.8+u*2.5));
    q.z += billow(q.xy, 3.)+sign(q.z)*u*u*4.*sin(fishTime*1.3+u*3.);
} else if (part>4.5) {
    float g = sign(q.z), a = .55+.45*sin(fishMotion.y+g*.5), h = fishDetail.w;
    a += .25*sin(fishMotion.y-1.3)*fishDetail.z;
    q.x = -74.+h*cos(a);
    q.y += 6.*fishDetail.z*sin(fishMotion.y*.5+1.);
    q.z = g*max(abs(q.z)+h*sin(a), girth(q.xy)+2.+4.*fishDetail.z);
    n = vec3(-sin(a), .0, g*cos(a));
}

vec2 p, d;
spine(q.x, p, d);
vec3 along = vec3(d.x, 0, d.y), side = vec3(-d.y, 0, d.x);
vec3 P = vec3(p.x, q.y, p.y)+side*q.z, N = along*n.x+vec3(0, n.y, 0)+side*n.z;
vec2 h = fishSpine[5].zw;
vec3 F = vec3(h.x, 0, h.y), R = vec3(-h.y, 0, h.x);
turn(P, F, R);
turn(N, F, R);
float w = 1.+P.z/1700.;
vN = N;
vE = vec3(P.xy, P.z+1700.);
vQ = fishPosition.xyz;
vC = vec4(fishNormal.w, fishDetail.xyz);
vI = part;
// Cogl's offscreens are upside down compared to WebGL's, so y isn't negated here.
cogl_position_out = vec4((P.x-20.+(20.-fishFrame.x)*w)/fishFrame.z, (P.y-20.+(20.-fishFrame.y)*w)/fishFrame.w,
    (P.z/900.)*w, w);
`;

export const FRAGMENT_DECLARATIONS = `
varying vec3 vN, vE, vQ;
varying vec4 vC;
varying float vI;
// the look's colors | fin colors | night, tint, rim, sheen
uniform vec3 fishPalette[8];
uniform vec3 fishFins[2];
uniform vec4 fishLook;
uniform float fishTime;

#define OVER(col,a) {float A=a;c=c*(1.-A)+(col)*A;T*=1.-A;}
`;

export const FRAGMENT = `
vec3 V = normalize(vE), N = normalize(vN);
bool fin = vI>.5;
if (dot(N, V)>0.) N = -N;
const vec3 L = vec3(-.50, -.72, -.48);
float d = dot(N, L), k = clamp(.5+.5*d, 0., 1.), f = 1.-abs(dot(N, V));
vec3 H = normalize(L-V);
float sp = max(dot(N, H), 0.);
vec3 rim = fishPalette[7], white = mix(vec3(1), fishPalette[6], fishLook.x);
vec3 c = vec3(0);
float T = 1.;
float px = length(fwidth(vE.xy));
if (fin) {
    vec3 tint = mix(fishFins[0], fishFins[1], min(vC.y, 1.));
    OVER(tint, fishLook.y*1.25)
    OVER(fishPalette[4]*.6, (.10+.12*fishLook.x)*(1.-k))
    OVER(white, fishLook.w*(.10+.75*k*k)+.10*pow(sp, 10.))
    float e = vC.x, w = max(1.5, px);
    float r = abs(fract(vC.z+.5)-.5)/max(fwidth(vC.z), 1e-4);
    float ray = (1.-smoothstep(.5, 1.5, r))*smoothstep(.12, .5, vC.w)*step(.5, vC.z)*(vI>3.5 && vI<4.5?0.:1.);
    c += rim*(fishLook.z*exp(-.5*e*e/(w*w))*(.30+.60*k)+.13*exp(-e/16.)*(.4+k)+ray*(.05+.10*k)+.16*pow(f, 3.)*k);
} else {
    vec3 tint = mix(mix(fishFins[0], fishPalette[6], .35), fishFins[1], .22*smoothstep(30., 120., vQ.x));
    OVER(tint, fishLook.y*1.7)
    OVER(fishPalette[4]*.6, (.16+.16*fishLook.x)*(1.-k)*(1.-k))
    OVER(white, fishLook.w*(1.1*k*k)+.35*pow(sp, 26.))
    c += rim*(fishLook.z*(.62*pow(f, 3.2)*(.35+.65*k)+.10*pow(f, 1.4)));
    // gill
    float g = abs(vQ.x+62.+17.*vQ.y*vQ.y/2700.)-.9;
    c += rim*.12*(1.-smoothstep(0., 1.6, g))*step(abs(vQ.y), 50.);
    // eyes
    vec2 o = vQ.xy-vec2(-114., -14.);
    float y = length(o)-8.;
    float a = 1.-smoothstep(-.8, .8, y);
    OVER(vec3(.004, .003, .014)*(2.-fishLook.x), .86*a)
    c += rim*.22*exp(-.5*y*y/1.4);
    c += .95*a*exp(-dot(o+vec2(2.4, 2.8), o+vec2(2.4, 2.8))/5.);
}

cogl_color_out = vec4(sqrt(clamp(c, 0., 1.)), 1.-T);
`;
