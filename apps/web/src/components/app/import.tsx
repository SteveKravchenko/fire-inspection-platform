'use client';
import { Upload } from 'lucide-react';
import { useState } from 'react';
import { IMPORT_FIELDS } from '@fip/core';
import { api, useSend } from '@/lib/api';
import { plural } from '@/lib/format';
import { useToast } from '../providers';
import { Button, Card, cx, LinkButton, PageHeader, Problem, Table } from '../ui';

interface Result {
  rows: number;
  customers: number;
  sites: number;
  units: number;
  errors: { row: number; column: string; message: string }[];
  imported: boolean;
}

/** Reads the first records, only to show the columns. The server reads the file itself. */
export function firstRecords(csv: string, count: number): string[][] {
  const records: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const text = csv.replace(/^\uFEFF/, '');
  for (let i = 0; i <= text.length && records.length <= count; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') cell += text[++i];
      else if (char === '"') quoted = false;
      else cell += char ?? '';
    } else if (char === '"') quoted = true;
    else if (char === ',' || char === '\n' || char === undefined) {
      records.at(-1)!.push(cell.trim());
      cell = '';
      if (char === '\n') records.push([]);
    } else if (char !== '\r') cell += char;
  }
  return records.filter((record) => record.some(Boolean)).slice(0, count);
}

const simple = (text: string) => text.toLowerCase().replaceAll(/[^a-z]/g, '');
/** Picks the column whose title is the field's name, or contains it. */
function guess(columns: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const { key, label } of IMPORT_FIELDS) {
    const free = columns.filter((column) => !Object.values(mapping).includes(column));
    const names = [simple(label), simple(key)];
    const match =
      free.find((c) => names.includes(simple(c))) ??
      free.find((c) => simple(c).length > 3 && names.some((n) => n.includes(simple(c)) || simple(c).includes(n)));
    if (match) mapping[key] = match;
  }
  return mapping;
}

export function Import() {
  const toast = useToast();
  const [file, setFile] = useState<{ name: string; csv: string; columns: string[]; sample: string[] } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<unknown>(null);
  const run = useSend(
    (dryRun: boolean) => api<Result>('/imports', { method: 'POST', body: { csv: file!.csv, mapping, dryRun } }),
    (result) => result.imported && toast(`${plural(result.units, 'extinguisher')} imported`),
  );
  async function choose(chosen: File | undefined) {
    if (!chosen) return;
    run.reset();
    setFailure(null);
    const csv = await chosen.text();
    const [columns = [], sample = []] = firstRecords(csv, 2);
    if (columns.length < 2 || csv.startsWith('PK')) {
      setFile(null);
      setFailure(new Error('This is not a CSV file. In Excel, choose File, Save as, and pick “CSV UTF-8”.'));
      return;
    }
    setFile({ name: chosen.name, csv, columns, sample });
    setMapping(guess(columns));
  }
  const result = run.data;
  const missing = IMPORT_FIELDS.filter((field) => 'required' in field && !mapping[field.key]);
  return (
    <>
      <PageHeader
        back={{ href: '/app/customers', label: 'Customers' }}
        title="Import a spreadsheet"
        sub="One row for each extinguisher, with its customer and site. Nothing is saved until the whole file is correct."
      />
      {result?.imported ? (
        <Card title="Import finished">
          <p>
            Added {plural(result.customers, 'customer')}, {plural(result.sites, 'site')} and{' '}
            {plural(result.units, 'extinguisher')}.
          </p>
          <div className="mt-4 flex gap-2">
            <LinkButton href="/app/customers" look="primary">
              Open customers
            </LinkButton>
            <LinkButton href="/app/units">Open extinguishers</LinkButton>
          </div>
        </Card>
      ) : (
        <div className="grid gap-5">
          <Card title="1. Choose the file">
            <label className="border-line-strong hover:bg-ground flex cursor-pointer flex-wrap items-center gap-4 rounded-md border border-dashed px-5 py-6">
              <Upload className="size-6" aria-hidden />
              <span>
                <b>{file ? file.name : 'Choose a CSV file'}</b>
                <span className="text-ink-2 block">
                  {file ? 'Choose another file' : 'Up to 5 MB. Excel can save as “CSV UTF-8”.'}
                </span>
              </span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(event) => {
                  void choose(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
            {failure !== null && (
              <div className="mt-4">
                <Problem error={failure} />
              </div>
            )}
          </Card>
          {file && (
            <Card title="2. Match the columns">
              <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                {IMPORT_FIELDS.map((field) => {
                  const required = 'required' in field;
                  const example = mapping[field.key] ? file.sample[file.columns.indexOf(mapping[field.key]!)] : '';
                  return (
                    <div key={field.key}>
                      <label htmlFor={`column-${field.key}`} className="mb-1 block text-[14px] font-semibold">
                        {field.label}
                        {required && <span className="text-ink-2 font-normal"> (needed)</span>}
                      </label>
                      <select
                        id={`column-${field.key}`}
                        value={mapping[field.key] ?? ''}
                        onChange={(event) => {
                          run.reset();
                          setMapping((all) => {
                            const next = { ...all };
                            if (event.target.value) next[field.key] = event.target.value;
                            else delete next[field.key];
                            return next;
                          });
                        }}
                        className={cx(
                          'bg-paper min-h-10 w-full rounded-md border px-3',
                          required && !mapping[field.key] ? 'border-overdue' : 'border-line-strong',
                        )}
                      >
                        <option value="">Not in the file</option>
                        {file.columns.filter(Boolean).map((column) => (
                          <option key={column}>{column}</option>
                        ))}
                      </select>
                      {example && (
                        <span className="text-ink-2 mt-0.5 block truncate text-[13px]">First row: {example}</span>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="mt-5">
                <Button
                  look="primary"
                  disabled={missing.length > 0}
                  busy={run.isPending}
                  onClick={() => run.mutate(true)}
                >
                  Check the file
                </Button>
                {missing.length > 0 && (
                  <p className="text-ink-2 mt-2">
                    Choose a column for: {missing.map((field) => field.label).join(', ')}
                  </p>
                )}
              </div>
              {run.error && (
                <div className="mt-4">
                  <Problem error={run.error} />
                </div>
              )}
            </Card>
          )}
          {result && (
            <Card title="3. Import" flush={result.errors.length > 0}>
              {result.errors.length > 0 ? (
                <>
                  <p className="px-5 pb-3">
                    {plural(result.errors.length, 'problem')} in {plural(result.rows, 'row')}. Correct them in your
                    spreadsheet, save it, and choose the file again. Nothing was imported.
                  </p>
                  <Table
                    caption="Problems in the file"
                    rows={result.errors.map((error, i) => ({ ...error, id: String(i) }))}
                    columns={[
                      { head: 'Row', cell: (e) => e.row },
                      { head: 'Column', cell: (e) => e.column },
                      { head: 'Problem', cell: (e) => e.message },
                    ]}
                  />
                </>
              ) : (
                <>
                  <p>
                    The file is correct. It adds {plural(result.customers, 'customer')}, {plural(result.sites, 'site')}{' '}
                    and {plural(result.units, 'extinguisher')}.
                  </p>
                  <Button look="primary" className="mt-4" busy={run.isPending} onClick={() => run.mutate(false)}>
                    Import {plural(result.rows, 'row')}
                  </Button>
                </>
              )}
            </Card>
          )}
        </div>
      )}
    </>
  );
}
