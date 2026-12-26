/**
 * A day, picked the same way everywhere.
 *
 * `<input type="date">` is the browser's own: its order of day and month, its
 * glyph, its popup in its colours, and in an empty one the words "mm/dd/yyyy"
 * where every other field says nothing. Thirty-two of them stood in this app,
 * and the due date of a task was one. The value is a button that reads like the
 * rest of the app writes dates, and what it opens is a month.
 *
 * The browser's field is still in there, at the top of the popover, without its
 * popup. Typing a date into it is quicker than twelve presses on an arrow, it
 * knows the order the reader's own language writes one in, and it is what
 * makes a date a year away reachable at all without a mouse.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { monthOf } from '@kolibri/shared';
import { cn } from '../cn';
import { dayLabel, longDate, mondayOf, monthName, opensOn, shortDate, shiftDay, today, weeksOf } from '../format';
import { currentLocale, useT, type TranslationKey } from '../../i18n/i18n';
import { Button } from './button';
import { control, Input } from './field';
import { Icon } from './icon';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

/** Monday first, in this app and not by locale: a cycle is a working week. */
const WEEKDAYS: TranslationKey[] = [
  'view.weekdayMon', 'view.weekdayTue', 'view.weekdayWed', 'view.weekdayThu',
  'view.weekdayFri', 'view.weekdaySat', 'view.weekdaySun',
];

function shiftMonth(day: string, by: number): string {
  const at = new Date(`${monthOf(day)}-01T00:00:00Z`);
  at.setUTCMonth(at.getUTCMonth() + by);
  const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate();
  return `${at.toISOString().slice(0, 7)}-${String(Math.min(Number(day.slice(8)), last)).padStart(2, '0')}`;
}

const STEPS: Record<string, (day: string) => string> = {
  ArrowLeft: (day) => shiftDay(day, -1),
  ArrowRight: (day) => shiftDay(day, 1),
  ArrowUp: (day) => shiftDay(day, -7),
  ArrowDown: (day) => shiftDay(day, 7),
  Home: mondayOf,
  End: (day) => shiftDay(mondayOf(day), 6),
  PageUp: (day) => shiftMonth(day, -1),
  PageDown: (day) => shiftMonth(day, 1),
};

/** The month itself. One day is in the tab order; the arrows walk the rest. */
function Month({ value, onPick }: { value: string | null; onPick: (day: string) => void }) {
  const t = useT();
  const now = today();
  const [at, setAt] = useState(() => opensOn(value));
  const grid = useRef<HTMLTableElement>(null);
  const walking = useRef(false);
  useEffect(() => { if (value) setAt(value); }, [value]);
  useEffect(() => {
    if (!walking.current) return;
    walking.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${at}"]`)?.focus();
  }, [at]);

  const onKeyDown = (event: KeyboardEvent) => {
    const rtl = document.documentElement.dir === 'rtl';
    const key = rtl && event.key === 'ArrowLeft' ? 'ArrowRight' : rtl && event.key === 'ArrowRight' ? 'ArrowLeft' : event.key;
    const step = STEPS[key];
    if (!step) return;
    event.preventDefault();
    walking.current = true;
    setAt(step(at));
  };

  return (
    <div>
      <div className="mb-1 flex items-center">
        <strong className="flex-1 ps-2 text-body" aria-live="polite">{monthName(monthOf(at))}</strong>
        <Button variant="ghost" size="iconSm" title={t('date.previousMonth')} onClick={() => setAt(shiftMonth(at, -1))}>
          <Icon name="chevronLeft" size={16} />
        </Button>
        <Button variant="ghost" size="iconSm" title={t('date.nextMonth')} onClick={() => setAt(shiftMonth(at, 1))}>
          <Icon name="chevronRight" size={16} />
        </Button>
      </div>
      <table ref={grid} role="grid" className="month" aria-label={monthName(monthOf(at))} onKeyDown={onKeyDown}>
        <thead>
          <tr>{WEEKDAYS.map((key) => <th key={key} scope="col">{t(key)}</th>)}</tr>
        </thead>
        <tbody>
          {weeksOf(at).map((week) => (
            <tr key={week[0]}>
              {week.map((day) => (
                <td key={day} role="gridcell" aria-selected={day === value}>
                  <button
                    type="button" data-day={day} tabIndex={day === at ? 0 : -1}
                    className={cn(monthOf(day) !== monthOf(at) && 'outside', day === now && 'now')}
                    aria-label={longDate(new Date(`${day}T00:00:00`).getTime())} aria-current={day === now ? 'date' : undefined}
                    onClick={() => onPick(day)}
                  >
                    {Number(day.slice(8))}
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface DateFieldProps {
  value?: string | null;
  onChange: (value: string | null) => void;
  /** The field's name, where no `<label htmlFor>` gives it one. */
  label?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  small?: boolean;
  /** Drawn as the value alone, for a row that already looks like a property. */
  quiet?: boolean;
  /**
   * Offers the days a piece of work is given most: today, tomorrow, next week.
   * Not for the start of a contract, where all three are noise.
   */
  soon?: boolean;
}

export function DateField({ value, onChange, label, id, disabled, className, small, quiet, soon }: DateFieldProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const now = today();
  const pick = (next: string | null) => { onChange(next); setOpen(false); };
  const quick: [TranslationKey, string][] = soon || quiet
    ? [['due.today', now], ['due.tomorrow', shiftDay(now, 1)], ['date.nextWeek', shiftDay(mondayOf(now), 7)]]
    : [['due.today', now]];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button" id={id} disabled={disabled} aria-label={label} role="combobox" aria-haspopup="dialog"
          className={cn(
            control({ inputSize: small ? 'sm' : 'default', quiet }),
            // A button shows a date, nobody types into it: the 16px a phone
            // needs in a text field is only a second size here.
            'date-field flex cursor-pointer items-center gap-2 whitespace-nowrap text-start text-body',
            className,
          )}
        >
          <Icon name="calendar" size={14} className="flex-none text-muted" />
          <span className={cn('truncate', !quiet && 'flex-1', !value && 'text-muted')}>
            {value ? (quiet ? dayLabel(value) : shortDate(value)) : t('date.none')}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start" className="w-[272px] p-2.5" aria-label={label ?? t('date.pick')}
        // With a keyboard the typed field is where to start. Under a finger it
        // would bring a keyboard up over the month.
        onOpenAutoFocus={(event) => {
          if (!window.matchMedia('(pointer: coarse)').matches) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <div className="mb-2 flex items-center gap-1.5">
          <Input
            type="date" inputSize="sm" className="date-typed flex-1" aria-label={t('date.type')} value={value ?? ''}
            onChange={(event) => {
              // Every keystroke of a year is a date of its own to the browser:
              // 2, 20, 202. Only a year somebody could mean is one here.
              const next = event.target.value;
              if (next && Number(next.slice(0, 4)) >= 1900) onChange(next);
            }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); setOpen(false); } }}
          />
          {value && (
            <Button variant="ghost" size="sm" onClick={() => pick(null)}>{t('date.clear')}</Button>
          )}
        </div>
        <div className="mb-2 flex gap-1.5">
          {quick.map(([key, day]) => (
            <Button key={key} size="sm" className="flex-1 px-1" aria-pressed={day === value} onClick={() => pick(day)}>{t(key)}</Button>
          ))}
        </div>
        <Month value={value ?? null} onPick={pick} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * A day and a time of it, `2026-12-22T14:30` in the reader's own zone — what
 * `datetime-local` holds, so it stands where one stood.
 *
 * Two fields rather than one: the day is picked off a month, and a time is
 * typed. A calendar with two scrolling columns of numbers beside it is the
 * browser's answer to doing both at once.
 */
export function DateTimeField({ value, onChange, label, disabled, small }: {
  value: string; onChange: (value: string) => void; label?: string; disabled?: boolean; small?: boolean;
}) {
  const t = useT();
  const [day, time] = value ? value.split('T') : ['', ''];
  return (
    <span className="flex gap-1.5">
      <DateField
        value={day} label={label} disabled={disabled} small={small} className="min-w-32 flex-1"
        // Nine rather than midnight: somebody who picked a day has not said
        // "at the very start of it", and a meeting at 00:00 reads as the day
        // before.
        onChange={(next) => onChange(next ? `${next}T${time || '09:00'}` : '')}
      />
      <Input
        type="time" className="date-typed w-24 flex-none" inputSize={small ? 'sm' : 'default'} disabled={disabled}
        aria-label={t('date.time')} value={time}
        onChange={(event) => { if (event.target.value) onChange(`${day || today()}T${event.target.value}`); }}
      />
    </span>
  );
}

const MONTH_STEPS: Record<string, number> = {
  ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12,
};

/**
 * A month, `2026-12` — what `<input type="month">` holds.
 *
 * That one was two different things: a popup in Chromium, and in Firefox and
 * Safari a bare text box that takes `2026-12` and says nothing about it. Never
 * empty: the one screen that asks shows a month, and there is always one.
 */
export function MonthField({ value, onChange, label, className }: {
  value: string; onChange: (value: string) => void; label?: string; className?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(value);
  const grid = useRef<HTMLTableElement>(null);
  const walking = useRef(false);
  const now = monthOf(today());
  const step = (by: number) => monthOf(shiftMonth(`${at}-01`, by));
  const pick = (month: string) => { onChange(month); setOpen(false); };
  useEffect(() => { if (open) setAt(value); }, [open, value]);
  useEffect(() => {
    if (!walking.current) return;
    walking.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-month="${at}"]`)?.focus();
  }, [at]);

  const year = at.slice(0, 4);
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
  const short = new Intl.DateTimeFormat(currentLocale(), { month: 'short' });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button" aria-label={label} role="combobox" aria-haspopup="dialog"
          className={cn(control(), 'date-field flex cursor-pointer items-center gap-2 whitespace-nowrap text-start text-body', className)}
        >
          <Icon name="calendar" size={14} className="flex-none text-muted" />
          <span className="flex-1 truncate">{monthName(value)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start" className="w-[240px] p-2.5" aria-label={label ?? t('date.pickMonth')}
        // On the month that is chosen, so the arrows start from it.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
        }}
      >
        <div className="mb-1 flex items-center">
          <strong className="flex-1 ps-2 text-body tabular-nums" aria-live="polite">{year}</strong>
          <Button variant="ghost" size="iconSm" title={t('date.previousYear')} onClick={() => setAt(step(-12))}>
            <Icon name="chevronLeft" size={16} />
          </Button>
          <Button variant="ghost" size="iconSm" title={t('date.nextYear')} onClick={() => setAt(step(12))}>
            <Icon name="chevronRight" size={16} />
          </Button>
        </div>
        <table
          ref={grid} role="grid" className="month months" aria-label={year}
          onKeyDown={(event) => {
            const rtl = document.documentElement.dir === 'rtl';
            const by = MONTH_STEPS[event.key];
            if (!by) return;
            event.preventDefault();
            walking.current = true;
            setAt(step(rtl && Math.abs(by) === 1 ? -by : by));
          }}
        >
          <tbody>
            {[0, 3, 6, 9].map((from) => (
              <tr key={from}>
                {months.slice(from, from + 3).map((month) => (
                  <td key={month} role="gridcell" aria-selected={month === value}>
                    <button
                      type="button" data-month={month} tabIndex={month === at ? 0 : -1}
                      className={cn(month === now && 'now')} aria-label={monthName(month)}
                      aria-current={month === now ? 'date' : undefined}
                      onClick={() => pick(month)}
                    >
                      {short.format(new Date(`${month}-01T00:00:00`))}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {value !== now && <Button size="sm" block className="mt-2" onClick={() => pick(now)}>{t('date.thisMonth')}</Button>}
      </PopoverContent>
    </Popover>
  );
}
