/**
 * Renders the still emblem (hero fallback) and the social preview image from the live 3D scene.
 * Run with: node scripts/render-emblem.mjs   (needs Playwright with Chromium)
 */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { build } from 'vite';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(import.meta.dirname, '..');

const result = await build({
  configFile: false,
  logLevel: 'error',
  build: { write: false, lib: { entry: path.join(root, 'src/hero/emblem.ts'), name: 'Emblem', formats: ['iife'] } },
});
const code = (Array.isArray(result) ? result[0] : result).output[0].code;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 1500 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.setContent('<style>*{margin:0}body{background:transparent}canvas{width:1400px;height:1500px}</style><canvas id=c></canvas>');
await page.addScriptTag({ content: code });
const shot = async (playing) => {
  await page.evaluate((on) => {
    const old = document.getElementById('c');
    const canvas = old.cloneNode();
    old.replaceWith(canvas);
    const e = window.Emblem.createEmblem(canvas, {
      accent: '#C8FF00', second: '#B31220', background: null, pixelRatio: 1, still: true,
      readBands: (o) => { for (let i = 0; i < o.length; i++) o[i] = on ? 0.55 * Math.exp(-i * 0.22) : 0; },
    });
    e.resize(1400, 1500);
    e.frame(0, 0.05);
  }, playing);
  return page.screenshot({ omitBackground: true });
};
const still = await shot(false);
fs.mkdirSync(path.join(root, 'public/art'), { recursive: true });
await sharp(still).webp({ quality: 84, alphaQuality: 90 }).toFile(path.join(root, 'public/art/emblem-1200.webp'));
await sharp(still).resize(760).webp({ quality: 82, alphaQuality: 88 }).toFile(path.join(root, 'public/art/emblem-600.webp'));

const live = await shot(true);
if (process.argv[2]) fs.writeFileSync(process.argv[2], await sharp(live).flatten({ background: '#080808' }).png().toBuffer());

const anton = fs.readFileSync(path.join(root, 'node_modules/@fontsource/anton/files/anton-latin-400-normal.woff2')).toString('base64');
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<style>@font-face{font-family:Anton;src:url(data:font/woff2;base64,${anton})}*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;background:#080808;color:#F2F2EF;overflow:hidden;position:relative;font-family:Anton}
img{position:absolute;right:-215px;top:-150px;height:930px}h1{position:absolute;left:64px;bottom:54px;font-size:138px;line-height:.94;font-weight:400;text-transform:uppercase}
p{position:absolute;left:66px;top:52px;font-size:34px}</style><img src="data:image/png;base64,${still.toString('base64')}"><p>prod.dil0</p><h1>Heavy beats.<br>Clear licenses.</h1>`);
await page.evaluate(() => document.fonts.ready);
await sharp(await page.screenshot()).jpeg({ quality: 86 }).toFile(path.join(root, 'public/art/og.jpg'));
await browser.close();
if (errors.length) throw new Error(errors.join('\n'));
