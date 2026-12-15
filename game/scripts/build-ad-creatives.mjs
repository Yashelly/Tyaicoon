// SPDX-License-Identifier: GPL-3.0-or-later
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {launch, parseArgs} from './lib/browser.mjs';

const options = parseArgs(process.argv.slice(2));
if (typeof options.config !== 'string' || typeof options.output !== 'string')
  throw new Error('Provide --config catalogue.json --output release/ad-creatives');
const catalog = JSON.parse(await readFile(options.config, 'utf8'));
const formats = {
  wide: [768, 384],
  portrait: [480, 720],
  banner: [800, 320],
};
const ids = new Set();

function paintFace({creative, width, height}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const [background, foreground, accent] = creative.palette;
  const portrait = height > width;
  const margin = 31;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = foreground;
  ctx.fillStyle = foreground;
  ctx.lineWidth = 2;
  ctx.strokeRect(13, 13, width - 26, height - 26);

  // The text and illustration have separate fields in each crop. Keep the primary line large enough
  // for a short glance and put the local detail below it.
  const textWidth = portrait ? width - 2 * margin : width * 0.53 - margin;
  const illustrationSize = portrait ? width - 2 * margin : height - 2 * margin;
  const illustrationX = portrait ? margin : width - margin - illustrationSize;
  const illustrationY = portrait ? height - margin - illustrationSize : margin;
  ctx.font = 'bold 16px Arial, sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(creative.eyebrow, margin, margin + 16, textWidth);
  let titleSize = portrait ? 94 : height * 0.23;
  const family = ['arch', 'market', 'river'].includes(creative.motif) ? 'Georgia, serif' : 'Arial, sans-serif';
  do {
    ctx.font = `bold ${titleSize}px ${family}`;
    if (creative.title.every(line => ctx.measureText(line).width < textWidth)) break;
    titleSize -= 1;
  } while (titleSize > 12);
  for (const [index, line] of creative.title.entries())
    ctx.fillText(line, margin - 3, margin + 31 + titleSize + index * titleSize * 0.93);
  ctx.font = 'bold 17px Arial, sans-serif';
  ctx.fillText(creative.caption, margin, portrait ? illustrationY - 12 : height - margin, textWidth);

  ctx.translate(illustrationX, illustrationY);
  ctx.scale(illustrationSize / 100, illustrationSize / 100);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 100, 100);
  ctx.beginPath();
  ctx.rect(0, 0, 100, 100);
  ctx.clip();
  ctx.fillStyle = foreground;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const lines = points => {
    ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    ctx.stroke();
  };
  const circle = (x, y, radius, fill) => {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    if (fill) ctx.fill(); else ctx.stroke();
  };
  if (creative.motif === 'bicycle') {
    ctx.strokeStyle = background;
    ctx.lineWidth = 0.6;
    for (let i = -36; i < 95; i += 9) lines([[i, 102], [i + 68, 0]]);
    ctx.strokeStyle = foreground;
    ctx.lineWidth = 2.8;
    circle(22, 65, 16);
    circle(79, 65, 16);
    lines([[22, 65], [42, 42], [67, 44], [46, 65], [22, 65]]);
    lines([[37, 34], [46, 65], [39, 73], [33, 73]]);
    lines([[79, 65], [67, 44], [64, 32], [74, 29]]);
    lines([[32, 34], [45, 34]]);
  } else if (creative.motif === 'arch') {
    for (let i = 0; i < 4; i++) {
      const x = 8 + i * 7, y = 31 + i * 4;
      ctx.fillStyle = i % 2 ? accent : foreground;
      ctx.beginPath();
      ctx.moveTo(x, 100);
      ctx.lineTo(x, y + 8);
      ctx.bezierCurveTo(x, y - 25, 100 - x, y - 25, 100 - x, y + 8);
      ctx.lineTo(100 - x, 100);
      ctx.fill();
    }
    ctx.fillStyle = background;
    ctx.fillRect(48, 69, 6, 6);
  } else if (creative.motif === 'cinema') {
    ctx.fillStyle = background;
    ctx.fillRect(7, 17, 86, 66);
    ctx.fillStyle = foreground;
    for (let i = 12; i <= 86; i += 9) {
      ctx.fillRect(i, 20, 4, 3);
      ctx.fillRect(i, 77, 4, 3);
    }
    ctx.beginPath();
    ctx.moveTo(20, 50);
    ctx.lineTo(82, 27);
    ctx.lineTo(82, 73);
    ctx.fill();
    ctx.fillStyle = accent;
    circle(20, 50, 5, true);
  } else if (creative.motif === 'market') {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, 100, 25);
    for (let i = 0; i < 100; i += 20) {
      ctx.fillStyle = foreground;
      ctx.fillRect(i, 0, 10, 25);
      ctx.fillStyle = accent;
      circle(i + 5, 23, 5, true);
    }
    ctx.fillStyle = foreground;
    ctx.beginPath();
    ctx.ellipse(50, 61, 38, 17, -0.3, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = background;
    for (let i = 29; i < 74; i += 13) lines([[i, 54], [i + 11, 64]]);
  } else if (creative.motif === 'river') {
    ctx.fillRect(0, 64, 100, 36);
    ctx.strokeStyle = foreground;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 61);
    ctx.bezierCurveTo(32, 24, 68, 24, 100, 61);
    ctx.stroke();
    ctx.fillStyle = background;
    circle(75, 23, 13, true);
    ctx.strokeStyle = background;
    for (let x = 3; x < 97; x += 16) lines([[x, 74 + (x % 3)], [x + 11, 74 + (x % 3)]]);
    for (let x = 10; x < 90; x += 18) lines([[x, 86 + (x % 4)], [x + 12, 86 + (x % 4)]]);
  } else if (creative.motif === 'stage') {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, 100, 100);
    ctx.fillStyle = foreground;
    ctx.beginPath();
    ctx.moveTo(42, 0);
    ctx.lineTo(11, 87);
    ctx.bezierCurveTo(22, 100, 79, 100, 90, 87);
    ctx.lineTo(58, 0);
    ctx.fill();
    ctx.fillStyle = accent;
    [18, 38, 58, 78].forEach((x, index) => {
      ctx.save();
      ctx.translate(x, 50 + index % 2 * 18);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-6, -6, 12, 12);
      ctx.restore();
    });
  } else if (creative.motif === 'chocolate') {
    ctx.save();
    ctx.translate(50, 50);
    ctx.rotate(-Math.PI / 7);
    ctx.fillRect(-21, -32, 42, 64);
    ctx.strokeStyle = background;
    for (let x = -17; x <= 2; x += 19)
      for (let y = -28; y <= 16; y += 15) ctx.strokeRect(x, y, 15, 11);
    ctx.restore();
    ctx.fillStyle = background;
    for (const [x, y, radius] of [[15, 22, 6], [84, 66, 6], [73, 82, 5], [86, 85, 3]])
      circle(x, y, radius, true);
  } else if (creative.motif === 'home') {
    ctx.fillStyle = foreground;
    ctx.fillRect(0, 71, 100, 4);
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect(15, 44, 49, 23, 5);
    ctx.fill();
    ctx.fillRect(19, 62, 3, 10);
    ctx.fillRect(57, 62, 3, 10);
    ctx.fillStyle = foreground;
    ctx.fillRect(19, 56, 41, 5);
    ctx.fillRect(78, 32, 3, 40);
    ctx.beginPath();
    ctx.moveTo(64, 34);
    ctx.lineTo(72, 18);
    ctx.lineTo(87, 18);
    ctx.lineTo(95, 34);
    ctx.fill();
  } else {
    throw new Error(`Unknown motif ${creative.motif}`);
  }
  return canvas.toDataURL('image/png').split(',')[1];
}

const {instance} = await launch({browser: options.browser, gpu: 'default'});
try {
  const page = await instance.newPage();
  await mkdir(options.output, {recursive: true});
  for (const creative of catalog.creatives) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(creative.id) || ids.has(creative.id))
      throw new Error(`Invalid or duplicate creative id ${creative.id}`);
    ids.add(creative.id);
    for (const [variant, [width, height]] of Object.entries(formats)) {
      const pixels = await page.evaluate(paintFace, {creative, width, height});
      await writeFile(resolve(options.output, `${creative.id}-${variant}.png`), Buffer.from(pixels, 'base64'));
    }
  }
  console.log(`Rendered ${ids.size} poster(s) in ${Object.keys(formats).length} print formats.`);
} finally {
  await instance.close();
}
