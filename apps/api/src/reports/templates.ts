import {
  checklistLabel,
  DEFICIENCY_LABELS,
  formatMoney,
  lineTotal,
  SERVICE_LABELS,
  TYPE_LABELS,
  type DeficiencyType,
  type ExtinguisherType,
  type RecordableService,
  type Severity,
} from '@fip/core';
import { html, join, raw, type Html } from './html';

export interface Brand {
  name: string;
  address: string;
  phone: string;
  email: string;
  licenseNumbers: string;
  color: string;
  logo: string | null;
}
const style = (color: string) =>
  raw(`<style>
  body { font: 9.5pt/1.4 'Liberation Sans', Arial, sans-serif; color: #1c1f23; margin: 0 }
  header { display: flex; justify-content: space-between; gap: 24px; border-bottom: 3px solid ${/^#[0-9a-f]{6}$/i.test(color) ? color : '#9f2d20'}; padding-bottom: 10px; margin-bottom: 14px }
  header img { max-height: 54px; max-width: 200px }
  h1 { font-size: 17pt; margin: 0 0 2px } h2 { font-size: 11.5pt; margin: 18px 0 6px }
  .muted { color: #5b636d } .right { text-align: right }
  table { width: 100%; border-collapse: collapse } th { text-align: left; font-size: 8pt; color: #5b636d; border-bottom: 1px solid #9aa3ad; padding: 4px 6px }
  td { border-bottom: 1px solid #dde1e5; padding: 5px 6px; vertical-align: top } tr { break-inside: avoid }
  .facts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px 18px; margin: 0 } .facts dt { font-size: 8pt; color: #5b636d } .facts dd { margin: 0 0 6px }
  .pass { color: #17663a; font-weight: bold } .fail { color: #a3200d; font-weight: bold }
  .photo { max-width: 1.7in; max-height: 1.4in; border: 1px solid #c4cad0; margin: 4px 6px 0 0 }
  .signatures { display: flex; gap: 40px; break-inside: avoid } .signatures div { flex: 1 } .signatures img { height: 60px; display: block }
  .line { border-top: 1px solid #1c1f23; padding-top: 3px } .notice { margin-top: 18px; font-size: 8pt; color: #5b636d; break-inside: avoid }
  .total td { border: 0; font-weight: bold; font-size: 11pt }
</style>`);
const head = (brand: Brand, title: string, sub: string) =>
  html`<!doctype html><meta charset="utf-8" />${style(brand.color)}
    <header>
      <div>
        <h1>${title}</h1>
        <div class="muted">${sub}</div>
      </div>
      <div class="right">
        ${brand.logo ? html`<img src="${brand.logo}" alt="" /><br />` : ''}<b>${brand.name}</b><br />
        <span class="muted"
          >${join(
            [
              brand.address,
              [brand.phone, brand.email].filter(Boolean).join(' · '),
              brand.licenseNumbers && `License ${brand.licenseNumbers}`,
            ]
              .filter(Boolean)
              .map((t) => html`${t}`),
            '<br>',
          )}</span
        >
      </div>
    </header>`;

export interface VisitReport {
  brand: Brand;
  site: { name: string; address: string; customer: string };
  date: string;
  technician: { name: string; license: string };
  checkedIn: string | null;
  checkedOut: string | null;
  notes: string;
  inspections: {
    tag: string;
    type: ExtinguisherType;
    place: string;
    service: RecordableService;
    passed: boolean;
    failedItems: { key: string; note: string }[];
    note: string;
    time: string;
    corrected: { by: string; reason: string; original: string } | null;
  }[];
  deficiencies: {
    tag: string;
    place: string;
    type: DeficiencyType;
    severity: Severity;
    note: string;
    fixed: string | null;
    photos: (string | null)[];
  }[];
  notInspected: { tag: string; place: string; type: ExtinguisherType }[];
  signatures: { role: 'customer' | 'technician'; name: string; license: string; image: string | null; time: string }[];
}

export function visitReport(r: VisitReport): Html {
  const failed = r.inspections.filter((i) => !i.passed).length;
  const corrected = r.inspections.filter((i) => i.corrected).length;
  return html`${head(r.brand, 'Fire extinguisher inspection report', `${r.site.name} · ${r.date}`)}
    <dl class="facts">
      <div>
        <dt>Customer</dt>
        <dd>${r.site.customer}</dd>
      </div>
      <div>
        <dt>Site</dt>
        <dd>${r.site.name}<br />${r.site.address}</dd>
      </div>
      <div>
        <dt>Technician</dt>
        <dd>${r.technician.name}${r.technician.license && html`<br />License ${r.technician.license}`}</dd>
      </div>
      <div>
        <dt>On site</dt>
        <dd>${r.checkedIn ?? 'Not recorded'}${r.checkedOut && html` to ${r.checkedOut}`}</dd>
      </div>
      <div>
        <dt>Services recorded</dt>
        <dd>${r.inspections.length}</dd>
      </div>
      <div>
        <dt>Failed</dt>
        <dd>${failed}</dd>
      </div>
      <div>
        <dt>Deficiencies</dt>
        <dd>${r.deficiencies.length}</dd>
      </div>
      <div>
        <dt>Not inspected</dt>
        <dd>${r.notInspected.length}</dd>
      </div>
    </dl>
    ${corrected > 0 && html`<p><b>This report includes ${corrected} correction(s).</b> The original records are kept and are marked below.</p>`}
    <h2>Services</h2>
    <table>
      <tr>
        <th>Tag</th>
        <th>Extinguisher</th>
        <th>Location</th>
        <th>Service</th>
        <th>Result</th>
        <th>Time</th>
      </tr>
      ${join(
        r.inspections.map(
          (i) =>
            html`<tr>
              <td>${i.tag}</td>
              <td>${TYPE_LABELS[i.type]}</td>
              <td>${i.place}</td>
              <td>${SERVICE_LABELS[i.service]}</td>
              <td>
                <span class="${i.passed ? 'pass' : 'fail'}">${i.passed ? '✓ Passed' : '✕ Failed'}</span>
                ${join(i.failedItems.map((f) => html`<br />${checklistLabel(i.service, f.key)}: not met${f.note && `. ${f.note}`}`))}
                ${i.note && html`<br />${i.note}`}
                ${i.corrected && html`<br /><i>Corrected by ${i.corrected.by}: ${i.corrected.reason}. Originally ${i.corrected.original}.</i>`}
              </td>
              <td>${i.time}</td>
            </tr>`,
        ),
      )}
    </table>
    ${r.inspections.length === 0 && html`<p>No services were recorded.</p>`}
    ${
      r.deficiencies.length > 0 &&
      html`<h2>Deficiencies</h2>
        <table>
          <tr>
            <th>Tag</th>
            <th>Location</th>
            <th>Problem</th>
            <th>Severity</th>
            <th>Status</th>
          </tr>
          ${join(
            r.deficiencies.map(
              (d) =>
                html`<tr>
                  <td>${d.tag}</td>
                  <td>${d.place}</td>
                  <td>
                    <b>${DEFICIENCY_LABELS[d.type]}</b>${d.note && html`<br />${d.note}`}<br />
                    ${join(d.photos.map((p) => (p ? html`<img class="photo" src="${p}" alt="" />` : html`<i>Photo pending</i> `)))}
                  </td>
                  <td>${d.severity}</td>
                  <td>${d.fixed ? `Fixed: ${d.fixed}` : 'Open'}</td>
                </tr>`,
            ),
          )}
        </table>`
    }
    ${
      r.notInspected.length > 0 &&
      html`<h2>In service but not inspected on this visit</h2>
        <table>
          <tr>
            <th>Tag</th>
            <th>Extinguisher</th>
            <th>Location</th>
          </tr>
          ${join(
            r.notInspected.map(
              (u) =>
                html`<tr>
                  <td>${u.tag}</td>
                  <td>${TYPE_LABELS[u.type]}</td>
                  <td>${u.place}</td>
                </tr>`,
            ),
          )}
        </table>`
    }
    ${
      r.notes &&
      html`<h2>Notes</h2>
        <p>${r.notes}</p>`
    }
    <h2>Signatures</h2>
    <div class="signatures">
      ${join(
        (['technician', 'customer'] as const).map((role) => {
          const s = r.signatures.find((x) => x.role === role);
          return html`<div>
            ${s?.image ? html`<img src="${s.image}" alt="" />` : html`<p class="muted">${s ? 'Signature pending' : 'Not signed'}</p>`}
            <div class="line">
              ${s ? html`${s.name}, ${s.time}${s.license && html`<br />License ${s.license}`}` : ''}<br /><span
                class="muted"
                >${role === 'technician' ? 'Technician' : 'Customer'}</span
              >
            </div>
          </div>`;
        }),
      )}
    </div>
    <p class="notice">
      This report records the work done on the date shown. It does not certify compliance with any code. The building
      owner and the service company remain responsible for the requirements of the authority having jurisdiction.
    </p>`;
}

export interface QuoteDocument {
  brand: Brand;
  number: number;
  date: string;
  expiresOn: string;
  site: { name: string; address: string; customer: string };
  currency: string;
  note: string;
  lines: { description: string; problem: string; quantity: number; unitPriceCents: number; photos: string[] }[];
}
export function quoteDocument(q: QuoteDocument): Html {
  const total = q.lines.reduce((sum, line) => sum + lineTotal(line), 0);
  return html`${head(q.brand, `Quote ${q.number}`, `${q.date} · valid until ${q.expiresOn}`)}
    <dl class="facts">
      <div>
        <dt>Customer</dt>
        <dd>${q.site.customer}</dd>
      </div>
      <div>
        <dt>Site</dt>
        <dd>${q.site.name}<br />${q.site.address}</dd>
      </div>
    </dl>
    <table>
      <tr>
        <th>Work</th>
        <th class="right">Quantity</th>
        <th class="right">Price</th>
        <th class="right">Amount</th>
      </tr>
      ${join(
        q.lines.map(
          (l) =>
            html`<tr>
              <td>
                <b>${l.description}</b
                >${l.problem && html`<br /><span class="muted">${l.problem}</span>`}<br />${join(l.photos.map((p) => html`<img class="photo" src="${p}" alt="" />`))}
              </td>
              <td class="right">${l.quantity}</td>
              <td class="right">${formatMoney(l.unitPriceCents, q.currency)}</td>
              <td class="right">${formatMoney(lineTotal(l), q.currency)}</td>
            </tr>`,
        ),
      )}
      <tr class="total">
        <td colspan="3" class="right">Total</td>
        <td class="right">${formatMoney(total, q.currency)}</td>
      </tr>
    </table>
    ${q.note && html`<p>${q.note}</p>`}`;
}
