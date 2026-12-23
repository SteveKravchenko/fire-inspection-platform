import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { html, join, raw, type Html } from '../reports/html';

export const LABEL_FORMATS = ['avery5160', 'avery5163'] as const;
type Format = (typeof LABEL_FORMATS)[number];

/** Sizes in inches on US Letter. 5160: 30 labels of 2.625 × 1. 5163: 10 labels of 4 × 2. */
const SHEETS: Record<
  Format,
  { columns: number; rows: number; width: number; height: number; top: number; left: number; gap: number; qr: number }
> = {
  avery5160: { columns: 3, rows: 10, width: 2.625, height: 1, top: 0.5, left: 0.1875, gap: 0.125, qr: 0.82 },
  avery5163: { columns: 2, rows: 5, width: 4, height: 2, top: 0.5, left: 0.15625, gap: 0.1875, qr: 1.6 },
};

/** Letters and digits that cannot be mistaken for each other on a dirty tag. 32^8 codes. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const newTagCode = () => `T-${[...randomBytes(8)].map((byte) => ALPHABET[byte % 32]).join('')}`;

export async function labelSheet(
  labels: { code: string; title: string; detail: string }[],
  format: Format,
): Promise<Html> {
  const s = SHEETS[format];
  const perPage = s.columns * s.rows;
  const cells = await Promise.all(
    labels.map(async (label, i) => {
      const slot = i % perPage;
      const x = s.left + (slot % s.columns) * (s.width + s.gap);
      const y = s.top + Math.floor(slot / s.columns) * s.height;
      const svg = await QRCode.toString(label.code, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
      return html`<div class="label" style="left:${x}in;top:${y}in">
        <div class="qr">${raw(svg)}</div>
        <div class="text"><b>${label.code}</b><span>${label.title}</span><span>${label.detail}</span></div>
      </div>`;
    }),
  );
  const pages: Html[] = [];
  for (let i = 0; i < cells.length; i += perPage)
    pages.push(html`<section>${join(cells.slice(i, i + perPage))}</section>`);
  return html`<!doctype html><meta charset="utf-8" />
    <style>
      @page {
        size: Letter;
        margin: 0;
      }
      body {
        margin: 0;
        font:
          ${format === 'avery5160' ? 7 : 11}pt/1.25 'Liberation Sans',
          Arial,
          sans-serif;
      }
      section {
        position: relative;
        width: 8.5in;
        height: 11in;
        page-break-after: always;
        overflow: hidden;
      }
      section:last-child {
        page-break-after: auto;
      }
      .label {
        position: absolute;
        width: ${s.width}in;
        height: ${s.height}in;
        display: flex;
        align-items: center;
        gap: 0.08in;
        padding: 0 0.08in;
        box-sizing: border-box;
        overflow: hidden;
      }
      .qr {
        width: ${s.qr}in;
        height: ${s.qr}in;
        flex: none;
      }
      .qr svg {
        display: block;
        width: 100%;
        height: 100%;
      }
      .text {
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .text b {
        font-size: 1.2em;
        white-space: nowrap;
      }
      .text span {
        overflow: hidden;
        max-height: 2.5em;
      }
    </style>
    ${join(pages)}`;
}
