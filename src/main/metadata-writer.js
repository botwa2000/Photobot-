'use strict';
// Builds the EXIF and XMP blocks written into compressed JPEGs, so a compressed copy
// keeps its date, camera, GPS location, tags and people. Values come from BoniGallery's
// own index (already validated), never copied byte-for-byte from the original file.

const ASCII = 2;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const BYTE = 1;

/** Writes one TIFF IFD (little endian). entries: [{tag, type, values}] */
function ifd(entries, offset, nextIfd = 0) {
  entries = [...entries].sort((a, b) => a.tag - b.tag);
  const size = { [BYTE]: 1, [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8 };
  const head = 2 + entries.length * 12 + 4;
  const table = Buffer.alloc(head);
  const extra = [];
  let dataOff = offset + head;
  table.writeUInt16LE(entries.length, 0);
  entries.forEach((e, i) => {
    const p = 2 + i * 12;
    const bytes = encode(e);
    const count = e.type === ASCII ? bytes.length : e.type === RATIONAL ? e.values.length : e.values.length;
    table.writeUInt16LE(e.tag, p);
    table.writeUInt16LE(e.type, p + 2);
    table.writeUInt32LE(count, p + 4);
    if (bytes.length <= 4) bytes.copy(table, p + 8);
    else {
      table.writeUInt32LE(dataOff, p + 8);
      extra.push(bytes);
      dataOff += bytes.length + (bytes.length & 1);
      if (bytes.length & 1) extra.push(Buffer.alloc(1));
    }
    void size;
  });
  table.writeUInt32LE(nextIfd, head - 4);
  return Buffer.concat([table, ...extra]);
}

function encode(e) {
  switch (e.type) {
    case ASCII: return Buffer.from(`${e.values}\0`, 'latin1');
    case BYTE: return Buffer.from(e.values);
    case SHORT: {
      const b = Buffer.alloc(2 * e.values.length);
      e.values.forEach((v, i) => b.writeUInt16LE(v, i * 2));
      return b;
    }
    case LONG: {
      const b = Buffer.alloc(4 * e.values.length);
      e.values.forEach((v, i) => b.writeUInt32LE(v, i * 4));
      return b;
    }
    case RATIONAL: {
      const b = Buffer.alloc(8 * e.values.length);
      e.values.forEach(([n, d], i) => {
        b.writeUInt32LE(n, i * 8);
        b.writeUInt32LE(d, i * 8 + 4);
      });
      return b;
    }
    default: throw new Error('bad type');
  }
}

const clean = (s, max) => String(s || '').replace(/[^\x20-\x7e]/g, '').slice(0, max);

function dms(v) {
  const a = Math.abs(v);
  const d = Math.floor(a);
  const m = Math.floor((a - d) * 60);
  const s = Math.round(((a - d) * 60 - m) * 60 * 10000);
  return [[d, 1], [m, 1], [s, 10000]];
}

/**
 * EXIF APP1 segment. meta: { taken: 'YYYY-MM-DDTHH:MM:SS', camera, lat, lon }
 * Orientation is always 1: the compressed pixels are already the right way up.
 */
function buildExif(meta) {
  // Layout: TIFF header (8) | IFD0 | Exif IFD | GPS IFD — offsets computed in two passes.
  const ifd0 = [
    { tag: 0x0112, type: SHORT, values: [1] },
    { tag: 0x0131, type: ASCII, values: 'BoniGallery' },
  ];
  if (meta.camera) ifd0.push({ tag: 0x0110, type: ASCII, values: clean(meta.camera, 100) });
  const exif = [];
  if (meta.taken && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(meta.taken)) {
    const t = meta.taken.replace(/-/g, ':').replace('T', ' ');
    exif.push({ tag: 0x9003, type: ASCII, values: t }, { tag: 0x9004, type: ASCII, values: t });
  }
  const gps = [];
  if (Number.isFinite(meta.lat) && Number.isFinite(meta.lon) && Math.abs(meta.lat) <= 90 && Math.abs(meta.lon) <= 180) {
    gps.push(
      { tag: 0x0000, type: BYTE, values: [2, 3, 0, 0] },
      { tag: 0x0001, type: ASCII, values: meta.lat >= 0 ? 'N' : 'S' },
      { tag: 0x0002, type: RATIONAL, values: dms(meta.lat) },
      { tag: 0x0003, type: ASCII, values: meta.lon >= 0 ? 'E' : 'W' },
      { tag: 0x0004, type: RATIONAL, values: dms(meta.lon) },
    );
  }
  const withPtrs = (exifOff, gpsOff) => [
    ...ifd0,
    ...(exif.length ? [{ tag: 0x8769, type: LONG, values: [exifOff] }] : []),
    ...(gps.length ? [{ tag: 0x8825, type: LONG, values: [gpsOff] }] : []),
  ];
  const ifd0Len = ifd(withPtrs(0, 0), 8).length;
  const exifOff = 8 + ifd0Len;
  const exifBuf = exif.length ? ifd(exif, exifOff) : Buffer.alloc(0);
  const gpsOff = exifOff + exifBuf.length;
  const gpsBuf = gps.length ? ifd(gps, gpsOff) : Buffer.alloc(0);
  const tiff = Buffer.concat([Buffer.from('II*\0\x08\0\0\0', 'latin1'), ifd(withPtrs(exifOff, gpsOff), 8), exifBuf, gpsBuf]);
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
}

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/** XMP APP1 segment with tags (dc:subject) and people (Iptc4xmpExt:PersonInImage). */
function buildXmp({ tags = [], people = [] }) {
  if (!tags.length && !people.length) return null;
  const bag = (list) => `<rdf:Bag>${list.slice(0, 200).map((t) => `<rdf:li>${xmlEsc(t)}</rdf:li>`).join('')}</rdf:Bag>`;
  const xml = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">
${tags.length ? `<dc:subject>${bag(tags)}</dc:subject>` : ''}
${people.length ? `<Iptc4xmpExt:PersonInImage>${bag(people)}</Iptc4xmpExt:PersonInImage>` : ''}
</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
  const body = Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'), Buffer.from(xml, 'utf8')]);
  return body.length + 2 <= 0xffff ? segment(0xe1, body) : null;
}

function segment(marker, body) {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/**
 * Returns a JPEG with only our EXIF/XMP (any APP1 the encoder wrote is dropped).
 */
function withMetadata(jpeg, meta) {
  if (!jpeg || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  // Keep everything except existing APP1 segments.
  const parts = [];
  let p = 2;
  while (p + 4 <= jpeg.length && jpeg[p] === 0xff) {
    const marker = jpeg[p + 1];
    if (marker === 0xda || marker === 0xd9) break; // start of scan: the rest is image data
    const len = jpeg.readUInt16BE(p + 2);
    if (marker !== 0xe1) parts.push(jpeg.subarray(p, p + 2 + len));
    p += 2 + len;
  }
  const xmp = buildXmp(meta);
  return Buffer.concat([jpeg.subarray(0, 2), buildExif(meta), ...(xmp ? [xmp] : []), ...parts, jpeg.subarray(p)]);
}

module.exports = { buildExif, buildXmp, withMetadata };
