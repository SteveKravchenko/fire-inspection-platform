'use client';
import {
  AlertTriangle,
  CalendarClock,
  CircleCheck,
  CircleHelp,
  CircleX,
  Clock,
  Loader2,
  PackageX,
  Wrench,
  X,
} from 'lucide-react';
import Link from 'next/link';
import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from 'react';
import {
  DUE_STATUS_LABELS,
  UNIT_STATUS_LABELS,
  type DeficiencyStatus,
  type DueStatus,
  type QuoteStatus,
  type Severity,
  type UnitStatus,
  type VisitStatus,
} from '@fip/core';

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

const BUTTONS = {
  primary: 'bg-ink text-white hover:bg-ink-2 border-ink',
  secondary: 'bg-paper text-ink border-line-strong hover:bg-ground',
  danger: 'bg-paper text-overdue-ink border-overdue hover:bg-overdue-wash',
  quiet: 'border-transparent text-ink-2 hover:bg-ground hover:text-ink',
};
type Look = { look?: keyof typeof BUTTONS; small?: boolean };
const buttonClass = ({ look = 'secondary', small }: Look) =>
  cx(
    'inline-flex items-center justify-center gap-2 rounded-md border font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
    small ? 'min-h-8 px-2.5 text-[13px]' : 'min-h-10 px-4 text-[14px]',
    BUTTONS[look],
  );
export function Button({
  look,
  small,
  busy,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & Look & { busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      className={cx(buttonClass({ look, small }), className)}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}
export function LinkButton({ look, small, className, ...props }: ComponentProps<typeof Link> & Look) {
  return <Link {...props} className={cx(buttonClass({ look, small }), className)} />;
}
export const TextLink = ({ className, ...props }: ComponentProps<typeof Link>) => (
  <Link
    {...props}
    className={cx('font-medium underline decoration-line-strong underline-offset-3 hover:decoration-ink', className)}
  />
);

export function Card({
  title,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={cx('bg-paper border-line min-w-0 rounded-md border', className)}>
      {title && (
        <header className={cx('flex flex-wrap items-center justify-between gap-3 px-5 pt-4', flush && 'pb-3')}>
          <h2>{title}</h2>
          {actions}
        </header>
      )}
      {flush ? children : <div className="px-5 pt-3 pb-5">{children}</div>}
    </section>
  );
}

export function PageHeader({
  title,
  sub,
  actions,
  back,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <header className="mb-6">
      {back && (
        <Link href={back.href} className="text-ink-2 mb-1 inline-block text-[13px] font-medium hover:underline">
          ← {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1>{title}</h1>
          {sub && <div className="text-ink-2 mt-1">{sub}</div>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </header>
  );
}

type Tone = 'overdue' | 'info' | 'due' | 'ok' | 'plain';
const TONES: Record<Tone, string> = {
  overdue: 'bg-overdue-wash text-overdue-ink',
  info: 'bg-info-wash text-info-ink',
  due: 'bg-due-wash text-due-ink',
  ok: 'bg-ok-wash text-ok-ink',
  plain: 'bg-ground text-ink-2',
};
type Icon = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
export function Badge({ tone, icon: Icon, children }: { tone: Tone; icon?: Icon; children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-[13px] font-semibold whitespace-nowrap',
        TONES[tone],
      )}
    >
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      {children}
    </span>
  );
}
export const DUE_LOOK: Record<DueStatus, { tone: Tone; icon: Icon; fill: string; ink: string }> = {
  overdue: { tone: 'overdue', icon: AlertTriangle, fill: 'bg-overdue', ink: 'text-overdue' },
  needs_info: { tone: 'info', icon: CircleHelp, fill: 'bg-info', ink: 'text-info' },
  due: { tone: 'due', icon: CalendarClock, fill: 'bg-due', ink: 'text-due' },
  current: { tone: 'ok', icon: CircleCheck, fill: 'bg-ok', ink: 'text-ok' },
};
/** A unit out of service has no due dates, so its own status is shown instead. */
export function UnitBadge({ status, due }: { status: UnitStatus; due: DueStatus }) {
  if (status !== 'in_service')
    return (
      <Badge tone={status === 'missing' ? 'overdue' : 'plain'} icon={status === 'missing' ? PackageX : Wrench}>
        {UNIT_STATUS_LABELS[status]}
      </Badge>
    );
  return (
    <Badge tone={DUE_LOOK[due].tone} icon={DUE_LOOK[due].icon}>
      {DUE_STATUS_LABELS[due]}
    </Badge>
  );
}
export const PassBadge = ({ passed }: { passed: boolean }) => (
  <Badge tone={passed ? 'ok' : 'overdue'} icon={passed ? CircleCheck : CircleX}>
    {passed ? 'Passed' : 'Failed'}
  </Badge>
);
const QUOTES: Record<QuoteStatus, [Tone, string, Icon?]> = {
  draft: ['plain', 'Draft'],
  sent: ['due', 'Waiting for answer', Clock],
  approved: ['ok', 'Approved', CircleCheck],
  partially_approved: ['ok', 'Partly approved', CircleCheck],
  declined: ['overdue', 'Declined', CircleX],
  expired: ['plain', 'Expired', Clock],
};
const DEFICIENCIES: Record<DeficiencyStatus, [Tone, string, Icon?]> = {
  open: ['overdue', 'Open', AlertTriangle],
  quoted: ['due', 'Quoted', Clock],
  approved: ['info', 'Approved, to do', Wrench],
  fixed: ['ok', 'Fixed', CircleCheck],
};
const VISITS: Record<VisitStatus, [Tone, string, Icon?]> = {
  scheduled: ['plain', 'Scheduled', CalendarClock],
  in_progress: ['due', 'In progress', Clock],
  submitted: ['ok', 'Submitted', CircleCheck],
  cancelled: ['plain', 'Cancelled', CircleX],
};
const SEVERITY: Record<Severity, [Tone, string]> = {
  high: ['overdue', 'High'],
  medium: ['due', 'Medium'],
  low: ['plain', 'Low'],
};
const badge = <K extends string>(looks: Record<K, [Tone, string, Icon?]>) =>
  function StatusBadge({ status }: { status: K }) {
    const [tone, label, icon] = looks[status];
    return (
      <Badge tone={tone} icon={icon}>
        {label}
      </Badge>
    );
  };
export const QuoteBadge = badge(QUOTES);
export const DeficiencyBadge = badge(DEFICIENCIES);
export const VisitBadge = badge(VISITS);
export const SeverityBadge = badge(SEVERITY);

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div
      role="alert"
      className="bg-overdue-wash text-overdue-ink border-overdue/30 flex flex-wrap items-center gap-3 rounded-md border px-4 py-3"
    >
      <AlertTriangle className="size-5 shrink-0" aria-hidden />
      <p className="flex-1">{error instanceof Error ? error.message : 'Something went wrong. Try again.'}</p>
      {retry && (
        <Button small onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}
export const Loading = ({ what = 'Loading' }: { what?: string }) => (
  <p role="status" className="text-ink-2 flex items-center gap-2 px-5 py-8">
    <Loader2 className="size-4 animate-spin" aria-hidden /> {what}…
  </p>
);
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="px-5 py-10 text-center">
    <p className="font-semibold">{title}</p>
    {children && <div className="text-ink-2 mx-auto mt-1 max-w-[52ch]">{children}</div>}
  </div>
);

interface QueryState<T> {
  data: T | undefined;
  error: Error | null;
  refetch: () => unknown;
}
/** Shows the loading and error states, so a page only describes what it looks like with data. */
export function Loaded<T>({ query, children }: { query: QueryState<T>; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <Problem error={query.error} retry={() => void query.refetch()} />;
  return <Loading />;
}

export interface Column<T> {
  head: ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'right';
  /** Left out on narrow screens. */
  wide?: boolean;
}
export function Table<T extends { id: string }>({
  rows,
  columns,
  caption,
}: {
  rows: T[];
  columns: Column<T>[];
  caption: string;
}) {
  return (
    <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full border-collapse text-[14px]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-line text-ink-2 border-y text-left text-[13px]">
            {columns.map((column, i) => (
              <th
                key={i}
                scope="col"
                className={cx(
                  'px-3 py-2 font-semibold first:pl-5 last:pr-5',
                  column.align === 'right' && 'text-right',
                  column.wide && 'max-md:hidden',
                )}
              >
                {column.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-line hover:bg-ground/60 border-b align-top last:border-0">
              {columns.map((column, i) => (
                <td
                  key={i}
                  className={cx(
                    'px-3 py-2.5 first:pl-5 last:pr-5',
                    column.align === 'right' && 'text-right',
                    column.wide && 'max-md:hidden',
                  )}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
interface PagesState<T> {
  items: T[] | undefined;
  error: Error | null;
  refetch: () => unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
}
export function PagedTable<T extends { id: string }>({
  pages,
  columns,
  caption,
  empty,
}: {
  pages: PagesState<T>;
  columns: Column<T>[];
  caption: string;
  empty: ReactNode;
}) {
  return (
    <Loaded query={{ data: pages.items, error: pages.error, refetch: pages.refetch }}>
      {(items) =>
        items.length === 0 ? (
          empty
        ) : (
          <>
            <Table rows={items} columns={columns} caption={caption} />
            {pages.hasNextPage && (
              <div className="border-line border-t p-3 text-center">
                <Button small busy={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
                  Show more
                </Button>
              </div>
            )}
          </>
        )
      }
    </Loaded>
  );
}

export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className={cx(
        'bg-paper text-ink max-h-[90dvh] w-[calc(100vw-2rem)] overflow-y-auto rounded-md p-0 shadow-xl',
        wide ? 'max-w-3xl' : 'max-w-lg',
      )}
    >
      <header className="border-line bg-paper sticky top-0 z-10 flex items-center justify-between gap-4 border-b px-5 py-3">
        <h2 id={titleId}>{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="hover:bg-ground -mr-2 rounded-md p-2">
          <X className="size-5" aria-hidden />
        </button>
      </header>
      <div className="p-5">{children}</div>
    </dialog>
  );
}

/** The parts of a whole, by state. The numbers stand next to it, so nothing depends on reading the colors. */
export function StatusBar({ counts }: { counts: Partial<Record<DueStatus, number>> }) {
  const states = (['overdue', 'needs_info', 'due', 'current'] as const).filter((state) => counts[state]);
  const total = states.reduce((sum, state) => sum + counts[state]!, 0);
  if (total === 0) return null;
  return (
    <div className="flex h-2.5 gap-0.5" aria-hidden>
      {states.map((state) => (
        <span
          key={state}
          title={`${DUE_STATUS_LABELS[state]}: ${counts[state]} of ${total}`}
          style={{ flexGrow: counts[state] }}
          className={cx('min-w-1 basis-0 first:rounded-l-sm last:rounded-r-sm', DUE_LOOK[state].fill)}
        />
      ))}
    </div>
  );
}
export function StatusCounts({ counts }: { counts: Partial<Record<DueStatus | UnitStatus, number>> }) {
  const states = (['overdue', 'needs_info', 'due', 'current'] as const).filter((state) => counts[state]);
  if (states.length === 0) return <span className="text-ink-3">No units in service</span>;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      {states.map((state) => {
        const Icon = DUE_LOOK[state].icon;
        return (
          <span key={state} className="inline-flex items-center gap-1 text-[13px] whitespace-nowrap">
            <Icon className={cx('size-3.5', DUE_LOOK[state].ink)} aria-hidden />
            <b>{counts[state]}</b> {DUE_STATUS_LABELS[state].toLowerCase()}
          </span>
        );
      })}
    </span>
  );
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-6 gap-y-3">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-ink-2 text-[13px]">{label}</dt>
          <dd className="font-medium break-words">
            {value || <span className="text-ink-3 font-normal">Not set</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Photos that have not arrived from the phone yet say so instead of leaving a gap. */
export function Photos({ urls }: { urls: (string | null)[] }) {
  if (urls.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {urls.map((url, i) =>
        url ? (
          <a key={i} href={url} target="_blank" rel="noreferrer">
            {/* Signed links that expire, so the image optimizer cannot cache them. */}
            <img src={url} alt={`Photo ${i + 1}`} className="border-line h-20 w-24 rounded-sm border object-cover" />
          </a>
        ) : (
          <span
            key={i}
            className="border-line-strong text-ink-2 grid h-20 w-24 place-items-center rounded-sm border border-dashed p-1 text-center text-[12px]"
          >
            Photo still on the phone
          </span>
        ),
      )}
    </div>
  );
}
