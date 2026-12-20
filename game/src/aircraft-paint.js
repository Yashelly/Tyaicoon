// Two readable sides, a fin and ten paint chips in each row. Nothing is fetched at play time.
import * as T from 'three';
import {swatches} from './aircraft-geometry.js';

const trim = {wing:'#b9c3cf',trim:'#8794a2',intake:'#182336',rubber:'#182029',metal:'#889298',glass:'#183149',tip:'#ffbc43'};

function paintSide(c, a, l, nose, width, height, reverse, detail) {
  const scale = width * a.diameter/a.length;
  const rotor = a.mount==='rotor', light = a.mount==='nose';
  function polygon(fill, ...points) {
    c.fillStyle=fill;
    c.beginPath();
    for (const [x,y] of points) c.lineTo(x*width,y*height);
    c.closePath();
    c.fill();
  }
  c.save();
  c.beginPath();
  c.rect(0,0,width,height);
  c.clip();
  c.fillStyle=l.base;
  c.fillRect(0,0,width,height);
  c.fillStyle=l.belly;
  const line=l.cheatline;
  c.fillRect(0,height*(line?.y ?? .73),width,height);
  if(line) {
    c.fillStyle=line.color;
    c.fillRect(0,height*(line.y-line.width/2),width,height*line.width);
  }
  if(l.nose) polygon(l.nose.color,[0,0],[l.nose.to,0],[l.nose.to+l.nose.slant,1],[0,1]);
  if(l.aft) {
    const {from,slant,color,band=0}=l.aft;
    for(const delta of [band,0]) polygon(delta?l.accent:color,[from-delta,0],[1,0],[1,1],[from+slant-delta,1]);
  }
  if(detail) {
    const glass = trim.glass;
    if(rotor) {
      polygon(glass,[0,.64],[0,.06],[.125,.05],[.16,.65],[.07,.75]);
      polygon(glass,[.14,.085],[.245,.15],[.265,.55],[.17,.61]);
    } else if(light) {
      polygon(glass,[.145,.37],[.218,.09],[.30,.09],[.315,.46],[.18,.46]);
      polygon(glass,[.32,.1],[.435,.16],[.475,.415],[.33,.46]);
    } else {
      const sharp = a.type.startsWith('B7') || a.type==='B38M';
      // Cockpit glazing follows the rising nose profile. The centre post sits on the seam.
      const k = sharp ? .91 : 1;
      polygon(glass,[nose*.30*k,.195],[nose*.43*k,.12],[nose*.595*k,.209],[nose*.53*k,.36],[nose*.355*k,.357]);
      polygon(glass,[nose*.555*k,.36],[nose*.62*k,.217],[nose*.775*k,.251],[nose*.765*k,.366]);
      polygon(glass,[nose*.787*k,.37],[nose*.796*k,.255],[nose*.912*k,.277],[nose*.9*k,sharp?.438:.34]);
      const first = nose+.04, last = a.mount==='rear'?.70:.805;
      const windowWidth = Math.min(scale*.082,width*(last-first)/a.windows*.58);
      c.fillStyle = '#243b50';
      for(let j=0;j<a.windows;j++) {
        const u=first+(last-first)*j/Math.max(1,a.windows-1);
        c.beginPath();
        c.roundRect(width*u-windowWidth/2,.447*height,windowWidth,height*.109,windowWidth*.44);
        c.fill();
      }
      for(const u of [nose+.007,last+.023]) {
        c.strokeStyle='rgba(36,52,68,.65)';
        c.lineWidth=Math.max(.65,height*.007);
        c.beginPath();
        c.roundRect(width*u-.099*scale,height*.264,.198*scale,.52*height,.035*scale);
        c.stroke();
        c.fillStyle=glass;
        c.fillRect(width*u-.023*scale,height*.41,.046*scale,.054*height);
        c.fillRect(width*u-.04*scale,height*.565,.08*scale,.011*height);
      }
    }
    const t=l.title;
    if(t) {
      const start = Math.max(t.x,rotor?.315:light?.48:nose+.04);
      const size = Math.min(t.size,rotor?.09:light?.14:.33);
      c.translate(start*width,t.y*height);
      c.scale((reverse?-1:1)*scale/height,1);
      c.font = t.weight+' '+size*height+'px Arial, sans-serif';
      c.textBaseline='middle';
      c.textAlign=reverse?'right':'left';
      c.fillStyle=t.color;
      c.fillText(t.text,0,0,(.72-start)*width*height/scale);
    }
  }
  c.restore();
}

// Original visual shorthand in a unit circle. Use ordinary lettering and simple filled shapes.
function paintMark(c, mark, reverse, accent) {
  const {kind,ink,text}=mark;
  c.fillStyle=c.strokeStyle=ink;
  c.lineCap=c.lineJoin='round';
  function disk(r,filled=false) {
    c.beginPath(); c.arc(0,0,r,0,Math.PI*2);
    if(filled) c.fill();
    else { c.lineWidth=.084; c.stroke(); }
  }
  function shape(path) { c.fill(new Path2D(path)); }
  if(kind==='letters') {
    if(reverse) c.scale(-1,1);
    const single=text.length===1;
    // Specify the font in whole pixels, independent of the canvas rasterizer's subpixel minimum.
    if(single) c.transform(.91,0,reverse ? .25 : -.1,.93,0,.03);
    c.scale(.01,.01);
    c.font='italic 800 '+(single ? 236 : text.length>3 ? 87 : 113)+'px Arial, sans-serif';
    c.textAlign='center';
    c.textBaseline='middle';
    c.fillText(text,0,6,204);
  } else if(kind==='harp') {
    c.transform(.87,0,-.25,.98,-.015,.085);
    shape('M-.98 -.59 Q-.57 -1.02 -.14 -.74 Q.33 -.42 .91 -.95 L.93 -.65 Q.47 -.19 .29 .77 L-.01 .97 Q.05 .14 .48 -.42 Q.06 -.31 -.34 -.61 Q-.61 -.74 -.98 -.59');
    shape('M-.93 -.66 Q-.6 .43 .24 .83 L-.02 .99 Q-.98 .37 -.93 -.66');
    c.lineWidth=.064;
    for(let i=0;i<5;i++) {
      const x=-.66+.205*i;
      c.beginPath(); c.moveTo(x,-.64+.04*i); c.lineTo(x+.1,.13+.14*i); c.stroke();
    }
  } else if(kind==='ribbons') {
    shape('M-3 -3 L.17 -3 L-1.42 .78 L-2.37 2.8 L-3 2.8 Z M.57 -3 L1.8 -3 L-.74 2.5 L-1.8 2.5 Z');
    c.fillStyle=accent;
    shape('M-.1 -2 L1.16 -2 L-.68 1.15 L-.93 .47 Z');
  } else if(kind==='profile') {
    // An anonymous cameo. No person, portrait or photograph is reproduced.
    c.fillRect(-12,-12,24,24);
    c.fillStyle=accent;
    shape('M-3 -3 H3 V-1.38 L-3 -.58 Z');
    c.translate(0,.15);
    c.fillStyle='#415779';
    shape('M-.19 -1.03 Q.8 -1.14 .76 -.22 Q.69 .22 .43 .4 L.52 .74 Q1.01 .81 1.29 1.55 H-1.2 Q-.93 .92 -.36 .72 L-.29 .44 L-.63 .38 L-.68 .06 L-.9 -.01 L-.64 -.36 Q-.69 -.93 -.19 -1.03');
    c.fillStyle='#849ab0';
    shape('M-.64 -.35 Q-.62 -.87 -.18 -.9 L.17 -.73 L-.29 -.43 L-.34 .27 L-.58 .29 Z');
  } else if(kind==='goose') {
    disk(1,true);
    c.fillStyle=accent;
    shape('M-.9 -.05 Q-.79 -.28 -.48 -.19 Q-.15 -.16 .62 -.68 Q.25 -.21 .32 -.07 L.96 .13 Q.27 .09 -.56 .76 Q-.25 .26 -.42 .02 Q-.48 -.12 -.9 -.05');
  } else if(kind==='crane') {
    disk(.98);
    shape('M-.91 .15 L-.37 -.05 L.33 -.87 L.11 -.1 L.84 .24 L.15 .21 L.34 .66 L-.25 .13 Z');
  } else if(kind==='wing') {
    disk(.99);
    shape('M-.92 -.28 L-.47 -.28 Q-.12 .03 .14 -.06 L.85 -.46 L.61 -.01 L.91 .16 L.31 .14 L.68 .41 Q-.03 .31 -.56 -.09 Z');
  }
}

function paintFin(c, l, fin, reverse, detail) {
  c.save();
  c.beginPath(); c.rect(0,0,1,.82); c.clip();
  c.fillStyle=l.tail;
  c.fillRect(0,0,1,.82);
  c.fillStyle=l.accent;
  c.beginPath();
  if(l.tailShape==='sweep') {
    c.moveTo(0,.8); c.quadraticCurveTo(.6,.65,1,0); c.lineTo(1,.32); c.lineTo(.42,.8);
  } else if(l.tailShape==='band') {
    c.moveTo(0,.45); c.lineTo(1,.15); c.lineTo(1,.32); c.lineTo(0,.62);
  } else if(l.tailShape==='split') {
    c.moveTo(0,.8); c.lineTo(1,0); c.lineTo(1,.8);
  }
  c.fill();
  if(l.tailMark && detail) {
    c.save();
    c.translate(.03+.94*fin.centre,.01+.79*fin.v);
    // Preserve roundels in metres even on the narrow, swept 737 fin.
    c.scale(.94*fin.radius/fin.width,.79*fin.radius/fin.height);
    paintMark(c,l.tailMark,reverse,l.tailMark.kind==='goose'?l.tail:l.accent);
    c.restore();
  }
  if(detail) {
    c.strokeStyle='rgba(20,32,55,.24)';
    c.lineWidth=.006;
    c.beginPath();
    c.moveTo(.97-.94*fin.trail/fin.width-.055,0);
    c.lineTo(.97-.94*fin.root/fin.width-.145,.8);
    c.stroke();
  }
  c.restore();
}

export function paintAtlas(a, nose, schemes, lod, fin) {
  const canvas=document.createElement('canvas');
  const row=Math.min(lod==='near'?256:lod==='mid'?96:48,Math.floor(4096/schemes.length));
  canvas.width=row*6;
  canvas.height=row*schemes.length;
  const c=canvas.getContext('2d');
  for(const l of schemes) {
    for(let i=0;i<2;i++) {
      c.save();
      c.translate(0,i*row/2);
      paintSide(c,a,l,nose,4*row,row/2,Boolean(i),lod!=='far');
      c.restore();
    }
    c.save();
    c.translate(4*row,0);
    c.scale(row*2,row);
    for(let i=0;i<2;i++) {
      c.save();
      c.translate(i*.5,0);
      c.scale(.5,1);
      paintFin(c,l,fin,Boolean(i),lod!=='far');
      c.restore();
    }
    swatches.forEach((key,i)=>{
      c.fillStyle=trim[key] ?? l[key];
      c.fillRect(i/10,.82,.1,.18);
    });
    c.restore();
    c.translate(0,row);
  }
  const map=new T.CanvasTexture(canvas);
  map.flipY=false;
  map.colorSpace=T.SRGBColorSpace;
  map.generateMipmaps=false;
  map.minFilter=T.LinearFilter;
  return map;
}
