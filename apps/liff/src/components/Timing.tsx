import { useRef, useState } from 'preact/hooks';
import { addDays, isValidDate, jstDateTime, labelDate, practiceCancelDeadline, splitDateTime, toJstDate } from '@studio-attendance/shared';
import { useApp } from '../ui';
import { DateTimeSheet, PickField, SelectKey } from './Pick';
import { longDate } from './pickLogic';

/** 'YYYY-MM-DD HH:mm' を、日付の変わった日数だけずらす。空ならそのまま */
export function shiftDateTime(value: string, from: string, to: string): string {
  const at = splitDateTime(value);
  if (!at || !isValidDate(from) || !isValidDate(to)) return value;
  const days = Math.round((jstDateTime(to).getTime() - jstDateTime(from).getTime()) / 86_400_000);
  return `${addDays(at.date, days)} ${at.time}`;
}

/** 自動か日時を指定かを選ぶ欄。value は空なら自動。「日時を指定」を選ぶとシートが開き、決定して初めて指定になる */
function WhenField({ label, auto, initial, value, onChange, min, date, start, hourly = false, note }: {
  label: string;
  auto: string;
  initial: string;
  value: string;
  onChange: (v: string) => void;
  min?: string;
  /** 予約情報の日付と開始時刻。これより前の日時だけを選べる */
  date: string;
  start: string;
  hourly?: boolean;
  note?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const at = splitDateTime(value);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('button, select')?.focus({ preventScroll: true }));
  };
  const check = (v: string) => {
    if (date && start && v >= `${date} ${start}`) return '開始時刻より前にしてください';
    const picked = splitDateTime(v);
    if (min && picked && jstDateTime(picked.date, picked.time) <= new Date()) return 'これからの日時にしてください';
    return null;
  };
  return (
    <PickField
      label={label}
      below={
        at && (
          <>
            <div class="pick-line">
              <div class="pick-keys" ref={ref}>
                <button type="button" class="pick-key" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}の日時：${longDate(at.date)}${at.time}`} onClick={() => setOpen(true)}>
                  {longDate(at.date)} {at.time}
                </button>
              </div>
            </div>
            {note && <p class="note">{note}</p>}
          </>
        )
      }
    >
      <div class="pick-keys" ref={at ? undefined : ref}>
        <SelectKey
          aria-label={label}
          value={value ? 'custom' : 'auto'}
          onChange={(e) => {
            if (e.currentTarget.value === 'auto') return onChange('');
            // 決定するまでは自動のまま
            e.currentTarget.value = 'auto';
            setOpen(true);
          }}
        >
          <option value="auto">自動{auto}</option>
          <option value="custom">日時を指定</option>
        </SelectKey>
      </div>
      {open && (
        <DateTimeSheet
          title={label}
          value={value || initial}
          min={min}
          max={date || undefined}
          hourly={hourly}
          anchor={ref}
          check={check}
          onDecide={(v) => {
            onChange(v);
            close();
          }}
          onClose={close}
        />
      )}
    </PickField>
  );
}

/** キャンセル期限。自動はスタジオの決まりから計算した日時 */
export function CancelAtField({ date, start, studio, value, onChange }: { date: string; start: string; studio: string; value: string; onChange: (v: string) => void }) {
  const { me } = useApp();
  const auto = isValidDate(date) && studio ? practiceCancelDeadline({ date, studio }, me.settings.cancelRules) : null;
  const initial = auto ? `${auto.date} ${auto.time}` : isValidDate(date) ? `${addDays(date, -1)} 10:00` : ' 10:00';
  return <WhenField label="キャンセル期限" auto={auto ? ` ${auto.formatted}` : '（なし）'} initial={initial} value={value} onChange={onChange} date={date} start={start} />;
}

/** リマインド。自動は開始の24時間前。毎時の処理で送るので、時刻は1時間単位 */
export function RemindAtField({ date, start, value, onChange }: { date: string; start: string; value: string; onChange: (v: string) => void }) {
  const before = isValidDate(date) ? addDays(date, -1) : '';
  return (
    <WhenField
      label="リマインド"
      auto={before && start ? ` ${labelDate(before)} ${start}` : '（開始の24時間前）'}
      initial={`${before} ${start ? start.slice(0, 2) : '19'}:00`}
      value={value}
      onChange={onChange}
      min={toJstDate(new Date())}
      date={date}
      start={start}
      hourly
      note="指定した時刻から1時間以内に、募集済のグループへ届きます"
    />
  );
}
