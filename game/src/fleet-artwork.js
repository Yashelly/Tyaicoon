// Original low-resolution artwork for fleet meshes; no remote assets at runtime.
import * as T from 'three';
function texture(w,h,draw){
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  draw(canvas.getContext('2d'),w,h);
  const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;return map;
}
export function sideMarkings(spec) {
  return texture(1024,180,(c,w,h)=>{
    const medical=spec.serviceKit==='medical', fire=spec.serviceKit==='pumper';
    c.fillStyle=fire?'#f4efe6':spec.paint;c.fillRect(0,0,w,h);
    c.fillStyle=spec.serviceInk;
    if(medical){
      for(let i=0;i<16;i++)c.fillRect(i*64,i%2?122:146,64,24);
      c.fillStyle=spec.serviceInk;c.font='bold 34px sans-serif';c.fillText(spec.unitLabel,145,67);
      c.font='27px sans-serif';c.fillText(spec.secondaryMark??'',145,106);
      c.save();c.translate(75,73);
      for(let i=0;i<3;i++){c.fillRect(-15,-49,30,98);c.rotate(Math.PI/3);}c.restore();
      c.fillStyle='#fff';c.fillRect(72,40,5,64);
    }else if(fire){
      c.font='bold 76px sans-serif';c.fillText(spec.unitLabel,60,90);
      c.font='48px sans-serif';c.fillText(spec.secondaryMark??'',60,151);
    }else{
      c.beginPath();c.moveTo(0,0);c.lineTo(w,32);c.lineTo(w,155);c.lineTo(0,h);c.fill();
      c.strokeStyle='#e7eee8';c.lineWidth=3;
      for(let i=-1;i<8;i++){c.beginPath();c.moveTo(i*158,0);c.lineTo(i*158+134,180);c.lineTo(i*158+225,0);c.stroke();}
      c.fillStyle=spec.serviceInk;c.fillRect(280,40,485,102);
      c.fillStyle='#fff';c.font='bold 96px sans-serif';c.fillText(spec.unitLabel,301,126);
    }
  });
}
export function cabinArtwork(){
  return texture(256,128,c=>{
    const g=c.createLinearGradient(0,0,0,128);
    g.addColorStop(0,'#ffecbb');g.addColorStop(.21,'#c7bc99');g.addColorStop(.7,'#938b76');g.addColorStop(1,'#494c50');
    c.fillStyle=g;c.fillRect(0,0,256,128);c.fillStyle='#fff9de';c.fillRect(12,9,230,4);
    c.fillStyle='#595c60';c.fillRect(8,28,239,45);
    for(const x of [17,103,188]){c.fillStyle='#465666';c.fillRect(x,83,41,38);c.fillStyle='#dab452';c.fillRect(x+48,18,3,111);}
  });
}
// All headlights use the same immutable pixels. Each vehicle still owns its
// texture handle so disposing one model cannot invalidate another.
let beam;
export function beamArtwork(){
  beam ??= texture(128,256,(c,w,h)=>{
    const pixels=c.createImageData(w,h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const t=y/h, spread=.07+.46*t, edge=Math.abs(x/w-.5)/spread;
      const i=4*(y*w+x);
      pixels.data[i]=255;pixels.data[i+1]=241;pixels.data[i+2]=199;
      pixels.data[i+3]=Math.round(155*(1-t)**1.4*Math.max(0,1-edge**2));
    }
    c.putImageData(pixels,0,0);
  });
  return beam.clone();
}
