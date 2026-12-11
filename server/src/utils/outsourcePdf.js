const { PDFDocument } = require('pdf-lib');
const { StoredFile } = require('../models');

/**
 * An outsourced report - the PDF/image another lab sent back - printed as it
 * is on a letterhead: each of its pages becomes one A4 page with the
 * letterhead behind it, scaled (never stretched) to fit between the
 * letterhead's header and footer. Same letterhead rules as utils/reportPdf.js:
 * a portrait image is a whole page, a wide one is a header strip.
 */

const MM = 72 / 25.4;
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const SIDE = 12 * MM;

/** The uploaded file's kind from its first bytes - not its name or claimed type. */
function fileKind(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return 'pdf'; // %PDF
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  return null;
}

/** A file saved by utils/fileStore.js, from its /uploads/... URL. */
async function loadStoredFile(url) {
  if (!url) return null;
  const rel = decodeURIComponent(String(url).replace(/^.*\/uploads\//, '').replace(/\?.*$/, ''));
  if (!rel || rel.includes('..')) return null;
  const file = await StoredFile.findOne({ where: { path: rel } });
  return file?.data ? Buffer.from(file.data) : null;
}

/** Biggest box with the content's shape inside the area, centred across and top-aligned. */
function fit(w, h, area) {
  const scale = Math.min(area.width / w, area.height / h);
  const width = w * scale;
  const height = h * scale;
  return { x: area.x + (area.width - width) / 2, y: area.y + area.height - height, width, height };
}

/**
 * report: the uploaded file; letterhead: an image (PNG/JPG) or null for none;
 * topMm/bottomMm: blank space for a full-page letterhead (null = defaults).
 */
async function buildOutsourcePdf({ report, letterhead, topMm, bottomMm, title }) {
  const out = await PDFDocument.create();
  if (title) out.setTitle(title);

  const lhKind = fileKind(letterhead);
  const lh = lhKind === 'png' ? await out.embedPng(letterhead) : lhKind === 'jpg' ? await out.embedJpg(letterhead) : null;
  const fullPage = lh && lh.height / lh.width >= 1;
  const stripH = lh && !fullPage ? Math.min(150, (PAGE_W - 2 * SIDE) * (lh.height / lh.width)) : 0;
  const top = fullPage ? (Number(topMm) || 45) * MM : lh ? 4 * MM + stripH + 8 : 0;
  const bottom = fullPage ? (Number(bottomMm) || 25) * MM : 0;
  const area = { x: 0, y: bottom, width: PAGE_W, height: PAGE_H - top - bottom };

  const newPage = () => {
    const page = out.addPage([PAGE_W, PAGE_H]);
    if (fullPage) page.drawImage(lh, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
    else if (lh) page.drawImage(lh, { x: SIDE, y: PAGE_H - 4 * MM - stripH, width: PAGE_W - 2 * SIDE, height: stripH });
    return page;
  };

  const kind = fileKind(report);
  if (kind === 'pdf') {
    const src = await PDFDocument.load(report, { ignoreEncryption: true });
    const pages = await out.embedPages(src.getPages());
    for (const embedded of pages) newPage().drawPage(embedded, fit(embedded.width, embedded.height, area));
  } else if (kind === 'png' || kind === 'jpg') {
    const img = kind === 'png' ? await out.embedPng(report) : await out.embedJpg(report);
    newPage().drawImage(img, fit(img.width, img.height, area));
  } else {
    throw new Error('The uploaded report is not a PDF, PNG or JPG file');
  }
  return Buffer.from(await out.save());
}

module.exports = { buildOutsourcePdf, loadStoredFile, fileKind };
