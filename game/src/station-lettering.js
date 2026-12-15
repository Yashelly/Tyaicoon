// Five-row fascia lettering, baked into the architectural mesh so a station needs no textures or font loads.
import {BufferGeometry, Float32BufferAttribute} from 'three';

const letters = {
  A: ['010','101','111','101','101'], B: ['110','101','110','101','110'],
  C: ['011','100','100','100','011'], D: ['110','101','101','101','110'],
  E: ['111','100','110','100','111'], I: ['111','010','010','010','111'],
  F: ['111','100','110','100','100'], G: ['011','100','101','101','011'],
  H: ['101','101','111','101','101'], Q: ['010','101','101','110','011'],
  W: ['10101','10101','10101','11011','10001'], X: ['101','101','010','101','101'],
  Y: ['101','101','010','010','010'],
  J: ['001','001','001','101','010'], K: ['101','101','110','101','101'],
  L: ['100','100','100','100','111'], M: ['10001','11011','10101','10101','10101'],
  N: ['1001','1101','1011','1001','1001'], O: ['010','101','101','101','010'],
  P: ['110','101','110','100','100'], R: ['110','101','110','101','101'],
  S: ['011','100','010','001','110'], T: ['111','010','010','010','010'],
  U: ['101','101','101','101','111'], V: ['101','101','101','101','010'],
  Z: ['111','001','010','100','111'], ' ': ['0','0','0','0','0'],
};

export function fasciaLetters(text, height) {
  const vertices = [];
  let cursor = 0;
  for (const char of text) {
    const glyph = letters[char.normalize('NFD')[0]] ?? letters[' '];
    if (char === 'Š') {
      vertices.push(cursor,6.1,0, cursor+1.5,5,0, cursor+3,6.1,0);
    }
    glyph.forEach((bits, row) => {
      for (const match of bits.matchAll(/1+/g)) {
        const a = cursor + match.index, b = a + match[0].length, y = 4-row;
        vertices.push(a,y,0, b,y,0, b,y+1,0, a,y,0, b,y+1,0, a,y+1,0);
      }
    });
    cursor += glyph[0].length + 1;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.translate(-(cursor-1)/2, -2.5, 0);
  geometry.scale(height/5, height/5, 1);
  return geometry;
}
