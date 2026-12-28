import path from 'path';
import sharp from 'sharp';

/**
 * Turns the studio photos in src/assets/images into the small WebP files the store shows.
 * Every picture gets a -1200 and a -600 version, which the store picks between by screen size.
 */
const IN = path.resolve('src/assets/images');
const OUT = path.resolve('public/photos');
const CONSOLE = 'studio_hero_producer_1797542037099.jpg';
const DESK = 'studio_about_session_1797542037781.jpg';
const TAPE = 'studio_vault_hardware_1797542038465.jpg';
const DRUMS = 'cover_velvet_session_1797542038297.jpg';
const RAIN = 'cover_emerald_nocturne_1797542038552.jpg';

const square = (left, top, size) => ({ left, top, width: size, height: size });
const JOBS = [
  ['console', CONSOLE],
  ['desk', DESK],
  ['tape', TAPE],
  ['drums', DRUMS],
  ['rain', RAIN],
  // Square cuts for the demo covers, so two beats never share the same picture.
  ['cover-emerald-nocturne', RAIN],
  ['cover-velvet-session', DRUMS],
  ['cover-after-hours', CONSOLE, square(560, 0, 768)],
  ['cover-midnight-session', DESK, square(270, 0, 896)],
  ['cover-rose-static', DRUMS, square(404, 0, 620)],
  ['cover-studer-reel', TAPE, square(40, 0, 896)],
];
for (const [name, file, area] of JOBS) {
  for (const width of [1200, 600]) {
    let image = sharp(path.join(IN, file));
    if (area) image = image.extract(area);
    const info = await image.resize({ width }).webp({ quality: width === 1200 ? 78 : 74, effort: 6 }).toFile(path.join(OUT, `${name}-${width}.webp`));
    console.log(`${name}-${width}`, `${info.width}x${info.height}`, `${Math.round(info.size / 1024)} kB`);
  }
}
const og = await sharp(path.join(IN, CONSOLE)).resize(1200, 630, { fit: 'cover' }).modulate({ brightness: 0.62 }).toBuffer();
const text = Buffer.from(`<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg"><rect y="616" width="1200" height="14" fill="#10B981"/><text x="70" y="500" font-family="DejaVu Sans" font-weight="bold" font-style="italic" font-size="104" fill="#F3F7F4">prod.dil0</text><text x="74" y="562" font-family="DejaVu Sans" font-size="34" fill="#A7F3D0">Beats, licensing, mixing and custom production</text></svg>`);
await sharp(og).composite([{ input: text }]).jpeg({ quality: 82 }).toFile(path.join(OUT, 'og.jpg'));
