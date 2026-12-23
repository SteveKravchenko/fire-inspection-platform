'use client';
import { createContext, useContext, useId, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import type { z } from 'zod';
import { ApiError } from '@/lib/api';
import { Button, cx, Problem } from './ui';

type Errors = Record<string, string>;
const ErrorsContext = createContext<Errors>({});

/** Reads the fields by name. `data-as` says what an input's text stands for. */
function readForm(form: HTMLFormElement): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const element of Array.from(form.elements)) {
    if (!(
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement
    ))
      continue;
    if (!element.name) continue;
    if (element instanceof HTMLInputElement && element.type === 'checkbox') values[element.name] = element.checked;
    else if (element instanceof HTMLInputElement && element.type === 'radio') {
      if (element.checked) values[element.name] = element.value;
    } else if (element.dataset.as === 'number')
      values[element.name] = element.value.trim() === '' ? null : Number(element.value);
    else if (element.dataset.as === 'cents')
      values[element.name] = element.value.trim() === '' ? undefined : Math.round(Number(element.value) * 100);
    else if (element.dataset.as === 'nullable') values[element.name] = element.value || null;
    else values[element.name] = element.value;
  }
  return values;
}

interface FormProps<S extends z.ZodType> {
  schema: S;
  onSubmit: (values: z.output<S>) => Promise<unknown>;
  submit: string;
  /** Values that are not inputs, such as the ID of the customer a site belongs to. */
  extra?: Record<string, unknown>;
  children: ReactNode;
  onCancel?: () => void;
  look?: 'primary' | 'danger';
  wideSubmit?: boolean;
}
/** Checks the input with the schema the server uses, and shows both sides' messages next to the fields. */
export function Form<S extends z.ZodType>({
  schema,
  onSubmit,
  submit,
  extra,
  children,
  onCancel,
  look = 'primary',
  wideSubmit,
}: FormProps<S>) {
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const names = new Set(Array.from(form.elements).map((element) => (element as HTMLInputElement).name));
    const show = (list: { field: string; message: string }[]) => {
      const next: Errors = {};
      for (const { field, message } of list) next[field] ??= message;
      setErrors(next);
      const first = list.find(({ field }) => names.has(field));
      if (first) (form.elements.namedItem(first.field) as HTMLElement | null)?.focus();
      const hidden = list.find(({ field }) => !names.has(field));
      if (hidden) setFailure(new Error(hidden.message));
    };
    setFailure(null);
    const result = schema.safeParse({ ...readForm(form), ...extra });
    if (!result.success)
      return show(result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
    setErrors({});
    setBusy(true);
    try {
      await onSubmit(result.data);
    } catch (error) {
      if (error instanceof ApiError && error.fields.length) show(error.fields);
      else setFailure(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form noValidate onSubmit={(event) => void handle(event)} className="grid gap-4 *:min-w-0">
      <ErrorsContext value={errors}>{children}</ErrorsContext>
      {failure !== null && <Problem error={failure} />}
      <div className="mt-1 flex justify-end gap-2">
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button type="submit" look={look} busy={busy} className={cx(wideSubmit && 'flex-1')}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

const boxClass =
  'bg-paper border-line-strong aria-invalid:border-overdue min-h-10 rounded-md border px-3 py-2 text-[15px]';
const inputClass = `${boxClass} w-full`;
interface FieldProps {
  label: string;
  hint?: ReactNode;
  as?: 'number' | 'cents' | 'nullable';
}
function useField(name: string, hint?: ReactNode) {
  const id = useId();
  const error = useContext(ErrorsContext)[name];
  return {
    id,
    error,
    aria: {
      id,
      name,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error || hint ? `${id}-note` : undefined,
    },
  };
}
function Frame({
  id,
  label,
  hint,
  error,
  children,
  className,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-[14px] font-semibold">
        {label}
      </label>
      {children}
      {(error || hint) && (
        <p id={`${id}-note`} className={cx('mt-1 text-[13px]', error ? 'text-overdue-ink font-medium' : 'text-ink-2')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}
export function Field({
  label,
  hint,
  as,
  name,
  className,
  ...props
}: ComponentProps<'input'> & FieldProps & { name: string }) {
  const { id, error, aria } = useField(name, hint);
  return (
    <Frame {...{ id, label, hint, error, className }}>
      <input
        {...props}
        {...aria}
        data-as={as}
        inputMode={as === 'number' || as === 'cents' ? 'decimal' : props.inputMode}
        className={props.type === 'color' ? 'border-line-strong bg-paper h-10 w-20 rounded-md border p-1' : inputClass}
      />
    </Frame>
  );
}
export function Area({
  label,
  hint,
  name,
  className,
  ...props
}: ComponentProps<'textarea'> & FieldProps & { name: string }) {
  const { id, error, aria } = useField(name, hint);
  return (
    <Frame {...{ id, label, hint, error, className }}>
      <textarea rows={3} {...props} {...aria} className={inputClass} />
    </Frame>
  );
}
export type Choice = readonly [value: string, label: string];
export function Choose({
  label,
  hint,
  as,
  name,
  options,
  empty,
  className,
  ...props
}: ComponentProps<'select'> & FieldProps & { name: string; options: readonly Choice[]; empty?: string }) {
  const { id, error, aria } = useField(name, hint);
  return (
    <Frame {...{ id, label, hint, error, className }}>
      <select
        {...props}
        {...aria}
        data-as={as ?? (empty !== undefined ? 'nullable' : undefined)}
        className={inputClass}
      >
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </Frame>
  );
}
export function Check({
  label,
  hint,
  name,
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { label: ReactNode; hint?: string; name: string }) {
  const { id, error, aria } = useField(name, hint);
  return (
    <div>
      <label htmlFor={id} className="flex items-start gap-2.5">
        <input type="checkbox" {...props} {...aria} className="accent-ink mt-0.5 size-5 shrink-0" />
        <span>{label}</span>
      </label>
      {(error || hint) && (
        <p
          id={`${id}-note`}
          className={cx('mt-1 ml-7.5 text-[13px]', error ? 'text-overdue-ink font-medium' : 'text-ink-2')}
        >
          {error ?? hint}
        </p>
      )}
    </div>
  );
}
/** Filters above a list. They change the list at once and need no button. */
export function Filter({
  label,
  value,
  onChange,
  options,
  empty,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly Choice[];
  empty?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className={cx(boxClass, 'max-w-full')}
    >
      {empty !== undefined && <option value="">{empty}</option>}
      {options.map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </select>
  );
}
export function Search({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className={cx(boxClass, 'w-64 max-w-full')}
    />
  );
}
export const Row = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-4 sm:grid-cols-2">{children}</div>
);
