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

export function paintAtlas(a, nose, schemes, lod) {
  const canvas=document.createElement('canvas');
  const row=Math.min(lod==='near'?256:lod==='mid'?96:48,Math.floor(4096/schemes.length));
  canvas.width=row*5;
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
    c.scale(row,row);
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
