/**
 * 選ぶ欄の部品（docs/design.md「選ぶ欄」）。名前を左、値のキーを右に置く。
 * 日付はカレンダー（スマホは下からのシートに1ヶ月、広い画面はキーの下の吹き出しに2ヶ月）、時刻は行のすぐ下に開くホイール、
 * 選択肢は中身の幅のプルダウン。操作は HCJ Battle Suite の入力欄にそろえている。
 */
import type { ComponentChildren, JSX, RefObject } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { addDays, isHoliday, isValidDate, toJstDate, weekday } from '@studio-attendance/shared';
import { Icon } from '../ui';
import { addMonths, longDate, monthDays, monthDiff, monthOf } from './pickLogic';
import { Wheel, Wheels, smooth } from './Wheel';

/** 名前を左、キーを右に置く1行。below は行の下に幅いっぱいで出す */
export function PickField({ label, children, below }: { label: string; children: ComponentChildren; below?: ComponentChildren }) {
  return (
    <div class="pick-field" role="group" aria-label={label}>
      <div class="pick-line">
        <span class="pick-label">{label}</span>
        <div class="pick-keys">{children}</div>
      </div>
      {below}
    </div>
  );
}

/** プルダウン。中身の幅のキーに収め、キーの中だけを押せるようにする */
export const SelectKey = (props: JSX.IntrinsicElements['select']) => <select {...props} class="pick-key select-key" />;

const WIDE = '(min-width: 1024px) and (min-height: 500px)';
function useWide(): boolean {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const q = matchMedia(WIDE);
    const on = () => setWide(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return wide;
}

/** 日付のキー。押すとカレンダーが開き、日を押すと決まって閉じる */
export function DateKey({ label, value, onChange, min, max }: { label: string; value: string; onChange: (v: string) => void; min?: string; max?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
  };
  const has = isValidDate(value);
  return (
    <>
      <button type="button" ref={ref} class={`pick-key${has ? '' : ' is-empty'}`} aria-label={`${label}：${has ? longDate(value) : '未入力'}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        {has ? longDate(value) : '未入力'}
      </button>
      {open && (
        <CalendarSheet title={label} anchor={ref} onClose={close}>
          <PickCalendar
            value={value}
            min={min}
            max={max}
            onPick={(d) => {
              onChange(d);
              close();
            }}
          />
        </CalendarSheet>
      )}
    </>
  );
}

/** 吹き出しを anchor の下に置く。下に収まらなければ上、どちらも無理なら画面の中に収める */
function placeBelow(dialog: HTMLElement, anchor: HTMLElement) {
  const gap = 8;
  const edge = 16;
  const a = anchor.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = dialog;
  const below = a.bottom + gap;
  const above = a.top - gap - h;
  const top = below + h <= innerHeight - edge ? below : above >= edge ? above : Math.max(edge, innerHeight - edge - h);
  const left = Math.min(Math.max(edge, a.right - w), Math.max(edge, document.documentElement.clientWidth - edge - w));
  Object.assign(dialog.style, { margin: '0', right: 'auto', bottom: 'auto', top: `${top}px`, left: `${left}px` });
}

function CalendarSheet({ title, narrow, anchor, onClose, children }: { title: string; narrow?: boolean; anchor: RefObject<HTMLElement | null>; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  const wide = useWide();
  // 中身は開いてから描く（閉じている間は、ホイールを今の値の行に合わせられないため）
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    setShown(true);
    return () => dialog?.close();
  }, []);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !wide || !shown) return;
    const place = () => anchor.current && placeBelow(dialog, anchor.current);
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      dialog.removeAttribute('style');
    };
  }, [wide, shown]);
  return (
    <dialog
      ref={ref}
      class={`pick-sheet${narrow ? ' is-narrow' : ''}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div class="pick-sheet-in">
        <div class="sheet-head">
          <h3>{title}</h3>
          <button type="button" class="icon-btn" aria-label="閉じる" onClick={onClose}>
            <Icon name="x" size={20} />
          </button>
        </div>
        {shown && children}
      </div>
    </dialog>
  );
}

const SWIPE = 40;
const WEEK = ['月', '火', '水', '木', '金', '土', '日'];
const monthTitle = (date: string) => `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月`;

function PickCalendar({ value, min, max, single, onPick }: { value: string; min?: string; max?: string; /** 広い画面でも1ヶ月だけにする */ single?: boolean; onPick: (date: string) => void }) {
  const today = toJstDate(new Date());
  const clamp = (d: string) => (min && d < min ? min : max && d > max ? max : d);
  const wide = useWide();
  const count = wide && !single ? 2 : 1;
  /** キーボードで動く先の日 */
  const [cursor, setCursor] = useState(() => clamp(isValidDate(value) ? value : today));
  /** 左（1ヶ月のときは唯一）の月。どの日でもよい */
  const [view, setView] = useState(cursor);
  const [direction, setDirection] = useState<'next' | 'prev' | null>(null);
  const [picking, setPicking] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(true);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);

  const inView = (d: string) => {
    const diff = monthDiff(view, d);
    return diff >= 0 && diff < count;
  };
  const focusDay = inView(cursor) ? cursor : clamp(`${monthOf(view)}-01`);
  useEffect(() => {
    if (!moveFocus.current) return;
    const frame = requestAnimationFrame(() => {
      moveFocus.current = false;
      gridRef.current?.querySelector<HTMLElement>(`[data-date="${focusDay}"]`)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusDay]);

  const shift = (months: 1 | -1) => {
    const next = clamp(addMonths(view, months));
    if (monthOf(next) === monthOf(view)) return;
    setDirection(months > 0 ? 'next' : 'prev');
    setView(next);
    setCursor(clamp(addMonths(cursor, months)));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDays(focusDay, -1),
      ArrowRight: () => addDays(focusDay, 1),
      ArrowUp: () => addDays(focusDay, -7),
      ArrowDown: () => addDays(focusDay, 7),
      PageUp: () => addMonths(focusDay, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focusDay, e.shiftKey ? 12 : 1),
    };
    if (!moves[e.key]) return;
    e.preventDefault();
    const next = clamp(moves[e.key]());
    if (next === focusDay) return;
    moveFocus.current = true;
    setCursor(next);
    if (inView(next)) return;
    const forward = next > view;
    setDirection(forward ? 'next' : 'prev');
    setView(forward ? addMonths(next, 1 - count) : next);
  };

  const arrows = (
    <div class="pick-arrows">
      <button type="button" class="icon-btn" aria-label="前月" disabled={!!min && monthOf(view) <= monthOf(min)} onClick={() => shift(-1)}>
        <Icon name="back" size={20} />
      </button>
      <button type="button" class="icon-btn" aria-label="翌月" disabled={!!max && monthOf(view) >= monthOf(max)} onClick={() => shift(1)}>
        <Icon name="chevron" size={20} />
      </button>
    </div>
  );
  const first = `${monthOf(view)}-01`;
  const months = Array.from({ length: count }, (_, i) => addMonths(first, i));

  return (
    <div class={`pick-cal${count === 2 ? ' is-wide' : ''}`}>
      <div class="pick-cal-head">
        {/* 年月を押すと、年と月のホイールに変わる（遠い月へ一度に動ける） */}
        <button type="button" class="btn plain small pick-month" aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <span aria-live="polite">{monthTitle(view)}</span>
          <Icon name="chevron" size={16} />
        </button>
        {!picking && count === 2 && <span class="pick-month-2">{monthTitle(months[1])}</span>}
        {!picking && arrows}
      </div>
      {picking ? (
        <MonthWheels
          date={view}
          thisYear={Number(today.slice(0, 4))}
          onChange={(d) => {
            const next = clamp(d);
            setView(next);
            setCursor(clamp(addMonths(cursor, monthDiff(cursor, next))));
          }}
        />
      ) : (
        // 指で左右に払うと月を送る。縦に払ったときは画面を送る
        <div
          ref={gridRef}
          key={monthOf(view)}
          class={`pick-months${direction ? ` from-${direction}` : ''}`}
          onKeyDown={onKeyDown}
          onPointerDown={(e) => {
            swiped.current = false;
            swipe.current = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null;
          }}
          onPointerUp={(e) => {
            const from = swipe.current;
            swipe.current = null;
            if (!from) return;
            const dx = e.clientX - from.x;
            if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(e.clientY - from.y)) return;
            swiped.current = true;
            shift(dx < 0 ? 1 : -1);
          }}
          onPointerCancel={() => {
            swipe.current = null;
          }}
          onClickCapture={(e) => {
            if (!swiped.current) return;
            swiped.current = false;
            e.stopPropagation();
          }}
        >
          {months.map((m) => (
            <div key={m} role="group" aria-label={monthTitle(m)} class="pick-grid">
              {WEEK.map((w) => (
                <span key={w} aria-hidden="true" class={`pick-week${w === '土' ? ' sat' : w === '日' ? ' sun' : ''}`}>
                  {w}
                </span>
              ))}
              {monthDays(m).map((d, i) => {
                if (!d) return <span key={i} />;
                const w = weekday(d);
                const off = (!!min && d < min) || (!!max && d > max);
                return (
                  // disabled にすると、その上から払い始めたときに月を送れないので、aria-disabled にする
                  <button
                    type="button"
                    key={d}
                    data-date={d}
                    tabIndex={d === focusDay ? 0 : -1}
                    aria-label={longDate(d)}
                    aria-pressed={d === value}
                    aria-disabled={off || undefined}
                    aria-current={d === today ? 'date' : undefined}
                    class={`pick-day${w === '日' || isHoliday(d) ? ' sun' : w === '土' ? ' sat' : ''}`}
                    onClick={() => {
                      if (off) return;
                      setCursor(d);
                      onPick(d);
                    }}
                  >
                    {Number(d.slice(8))}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `${i + 1}月` }));

function MonthWheels({ date, thisYear, onChange }: { date: string; thisYear: number; onChange: (date: string) => void }) {
  const [year, month] = date.split('-').map(Number);
  // 開いている間は、年の並びを変えない（回している途中で行がずれないように）
  const [years] = useState(() => {
    const first = Math.min(thisYear - 1, year);
    const last = Math.max(thisYear + 3, year);
    return Array.from({ length: last - first + 1 }, (_, i) => ({ value: first + i, label: `${first + i}年` }));
  });
  const move = (y: number, m: number) => onChange(addMonths(`${monthOf(date)}-01`, (y - year) * 12 + m - month));
  return (
    <Wheels>
      <Wheel label="年" items={years} value={year} onChange={(y) => move(y, month)} />
      <Wheel label="月" items={MONTHS} value={month} loop onChange={(m) => move(year, m)} />
    </Wheels>
  );
}

// ---------------------------------------------------------------- 時刻

/** 開いているホイールは、画面の中で1つだけにする */
let shutOpen: (() => void) | null = null;

/** 時刻のホイールの開け閉め。key は行の右に、panel は行のすぐ下に置く */
function useTimeKey({ label, value, onChange, fallback }: { label: string; value: string; onChange: (v: string) => void; fallback: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const keyRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const shut = useRef(() => setOpen(false)).current;

  useEffect(() => {
    if (!open) return;
    if (shutOpen !== shut) shutOpen?.();
    shutOpen = shut;
    // 開いたら、下に隠れている分を見せる（開く動きが終わってから）
    const show = setTimeout(() => panelRef.current?.scrollIntoView({ block: 'nearest', behavior: smooth() }), 220);
    const outside = (e: Event) => e.target instanceof Node && !keyRef.current?.contains(e.target) && !panelRef.current?.contains(e.target);
    let pressed = false;
    let pressedAt = -Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onDown = (e: PointerEvent) => {
      pressed = outside(e);
      pressedAt = e.timeStamp;
    };
    // 押した瞬間に閉じると、下にあるボタンがずれて押し損なう。押し終わって、そのボタンに届いてから閉じる。
    // 指で画面を送ったときは pointerup が来ないので、閉じない
    const onUp = (e: PointerEvent) => {
      if (pressed && outside(e)) timer = setTimeout(shut, 100);
    };
    const onFocus = (e: FocusEvent) => {
      if (outside(e) && e.timeStamp - pressedAt > 500) shut();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      clearTimeout(show);
      clearTimeout(timer);
      if (shutOpen === shut) shutOpen = null;
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    setOpen(false);
    keyRef.current?.focus({ preventScroll: true });
  };

  return {
    key: (
      <button
        type="button"
        ref={keyRef}
        class={`pick-key${value ? '' : ' is-empty'}`}
        aria-label={`${label}：${value || '未入力'}`}
        aria-expanded={open}
        aria-controls={id}
        onKeyDown={onKeyDown}
        onClick={() => {
          // ホイールはいつも何かを指すので、開いた時点の値を入れる
          if (!open && !value) onChange(fallback);
          setOpen(!open);
        }}
      >
        {value || '未入力'}
      </button>
    ),
    panel: open && (
      <div id={id} ref={panelRef} class="time-panel" onKeyDown={onKeyDown}>
        <div>
          <TimeWheels label={label} value={value || fallback} onChange={onChange} />
        </div>
      </div>
    ),
  };
}

const numbers = (count: number) => Array.from({ length: count }, (_, value) => ({ value, label: String(value).padStart(2, '0') }));
const HOURS = numbers(24);
const MINUTES = numbers(60);

function TimeWheels({ label, value, onChange, hourly }: { label: string; value: string; onChange: (v: string) => void; hourly?: boolean }) {
  const [hour, minute] = value.split(':').map(Number);
  // 2つのホイールが同時に回っていても、もう片方の新しい値を消さない
  const latest = useRef({ hour, minute });
  latest.current = { hour, minute };
  const set = (patch: Partial<{ hour: number; minute: number }>) => {
    latest.current = { ...latest.current, ...patch };
    onChange(`${HOURS[latest.current.hour % 24].label}:${MINUTES[latest.current.minute].label}`);
  };
  return (
    <div role="group" aria-label={label}>
      <Wheels>
        <Wheel label="時" items={HOURS} value={hour} loop onChange={(h) => set({ hour: h })} />
        <span aria-hidden="true" class="wheel-colon">
          :
        </span>
        {hourly ? <span class="wheel-fixed">00</span> : <Wheel label="分" items={MINUTES} value={minute} loop onChange={(m) => set({ minute: m })} />}
      </Wheels>
    </div>
  );
}

/** 時刻だけの1行 */
export function TimeField({ label, value, onChange, fallback }: { label: string; value: string; onChange: (v: string) => void; fallback: string }) {
  const { key, panel } = useTimeKey({ label, value, onChange, fallback });
  return (
    <PickField label={label} below={panel}>
      {key}
    </PickField>
  );
}

/**
 * 日付と時刻を一度に選ぶシート。カレンダーの下（広い画面では右）にホイールを並べ、「決定」で両方を決める。閉じただけなら変えない。
 * check は選んでいる日時の誤り（問題なければ null）
 */
export function DateTimeSheet({ title, value, min, max, hourly, anchor, check, onDecide, onClose }: {
  title: string;
  /** 'YYYY-MM-DD HH:mm' */
  value: string;
  min?: string;
  max?: string;
  hourly?: boolean;
  anchor: RefObject<HTMLElement | null>;
  check: (value: string) => string | null;
  onDecide: (value: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => {
    const [date = '', time = ''] = value.split(' ');
    return { date, time };
  });
  const text = `${draft.date} ${draft.time}`;
  const wrong = draft.date ? check(text) : null;
  return (
    <CalendarSheet title={title} narrow anchor={anchor} onClose={onClose}>
      <div class="pick-both">
        <PickCalendar single value={draft.date} min={min} max={max} onPick={(date) => setDraft((d) => ({ ...d, date }))} />
        <TimeWheels label={`${title}の時刻`} value={draft.time} hourly={hourly} onChange={(time) => setDraft((d) => ({ ...d, time }))} />
      </div>
      <div class="pick-foot">
        <p class={`pick-now${wrong ? ' is-wrong' : ''}`} role="status">
          {wrong ?? (draft.date ? `${longDate(draft.date)}${draft.time}` : '日付を選んでください')}
        </p>
        <button type="button" class="btn primary block" disabled={!draft.date || !!wrong} onClick={() => onDecide(text)}>
          決定
        </button>
      </div>
    </CalendarSheet>
  );
}
