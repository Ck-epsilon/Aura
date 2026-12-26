// Build the desktop shortcut's update-available icon from the shipped icon.
// The installer icon stays untouched; only the shortcut's IconLocation can
// temporarily point at this multi-size variant while an update is waiting.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

export const BADGE_FILL = [255, 59, 48];
export const BADGE_RING = [255, 250, 240];

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function paeth(left, up, upperLeft) {
  const estimate = left + up - upperLeft;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - up);
  const c = Math.abs(estimate - upperLeft);
  return a <= b && a <= c ? left : b <= c ? up : upperLeft;
}

export function decodePng(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  let width = 0;
  let height = 0;
  const compressed = [];
  for (let offset = 8; offset < bytes.length; ) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) {
        throw new Error('only non-interlaced 8-bit RGBA PNG icons are supported');
      }
    } else if (type === 'IDAT') {
      compressed.push(data);
    }
    offset += 12 + length;
  }
  if (!width || !height) throw new Error('missing PNG header');
  const stride = width * 4;
  const filtered = inflateSync(Buffer.concat(compressed));
  const rgba = Buffer.alloc(stride * height);
  let previous = Buffer.alloc(stride);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = filtered[offset];
    offset += 1;
    const row = Buffer.from(filtered.subarray(offset, offset + stride));
    offset += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? row[x - 4] : 0;
      const up = previous[x];
      const upperLeft = x >= 4 ? previous[x - 4] : 0;
      if (filter === 1) row[x] = (row[x] + left) & 0xff;
      else if (filter === 2) row[x] = (row[x] + up) & 0xff;
      else if (filter === 3) row[x] = (row[x] + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) row[x] = (row[x] + paeth(left, up, upperLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
    }
    row.copy(rgba, y * stride);
    previous = row;
  }
  return { width, height, rgba };
}

export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) throw new Error('RGBA size does not match dimensions');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rgba.copy(scanlines, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// The Folio icon already has a red field. A white ring keeps the vivid red
// notification dot legible against it, including at the 16px list size.
export function addUpdateDot(width, height, rgba) {
  const output = Buffer.from(rgba);
  const size = Math.min(width, height);
  const centerX = width * 0.84;
  const centerY = height * 0.16;
  const outerRadius = size * 0.135;
  const ringWidth = Math.max(0.75, size * 0.027);
  const innerRadius = outerRadius - ringWidth;
  const samples = size <= 32 ? 8 : 4;
  const sampleCount = samples * samples;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = (y * width + x) * 4;
      let fill = 0;
      let ring = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const dx = x + (sx + 0.5) / samples - centerX;
          const dy = y + (sy + 0.5) / samples - centerY;
          const distance = Math.hypot(dx, dy);
          if (distance <= outerRadius) {
            if (distance <= innerRadius) fill += 1;
            else ring += 1;
          }
        }
      }
      const covered = fill + ring;
      if (!covered) continue;
      const alpha = covered / sampleCount;
      const sourceAlpha = rgba[pixel + 3] / 255;
      const outputAlpha = alpha + sourceAlpha * (1 - alpha);
      for (let channel = 0; channel < 3; channel += 1) {
        const overlay = (BADGE_FILL[channel] * fill + BADGE_RING[channel] * ring) / covered;
        // The icon is straight-alpha PNG data. Composite premultiplied values,
        // then divide by the resulting alpha so translucent source edges do
        // not turn the badge dark (in particular where the source is clear).
        output[pixel + channel] = Math.round(
          (overlay * alpha + rgba[pixel + channel] * sourceAlpha * (1 - alpha)) / outputAlpha,
        );
      }
      output[pixel + 3] = Math.round(255 * outputAlpha);
    }
  }
  return output;
}

export function readIco(bytes) {
  if (bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1) throw new Error('not an ICO');
  const count = bytes.readUInt16LE(4);
  const images = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const width = bytes[entry] || 256;
    const height = bytes[entry + 1] || 256;
    const size = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    images.push({ width, height, png: bytes.subarray(offset, offset + size) });
  }
  return images;
}

export function writeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const directory = Buffer.alloc(images.length * 16);
  let offset = header.length + directory.length;
  images.forEach(({ width, height, png }, index) => {
    const entry = index * 16;
    directory[entry] = width >= 256 ? 0 : width;
    directory[entry + 1] = height >= 256 ? 0 : height;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, directory, ...images.map(({ png }) => png)]);
}

export function badgedIcon(bytes) {
  return writeIco(
    readIco(bytes).map(({ width, height, png }) => {
      const decoded = decodePng(png);
      if (decoded.width !== width || decoded.height !== height) throw new Error('ICO/PNG size mismatch');
      return { width, height, png: encodePng(width, height, addUpdateDot(width, height, decoded.rgba)) };
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = path.join(root, 'src-tauri', 'icons', 'folio.ico');
  const target = path.join(root, 'src-tauri', 'icons', 'folio-update-badge.ico');
  writeFileSync(target, badgedIcon(readFileSync(source)));
  console.log(`wrote ${path.relative(root, target)}`);
}
