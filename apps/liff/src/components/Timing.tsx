import { addDays, isValidDate, jstDateTime, labelDate, practiceCancelDeadline, splitDateTime } from '@studio-attendance/shared';
import { useApp } from '../ui';

/** 'YYYY-MM-DD HH:mm' を、日付の変わった日数だけずらす。空ならそのまま */
export function shiftDateTime(value: string, from: string, to: string): string {
  const at = splitDateTime(value);
  if (!at || !isValidDate(from) || !isValidDate(to)) return value;
  const days = Math.round((jstDateTime(to).getTime() - jstDateTime(from).getTime()) / 86_400_000);
  return `${addDays(at.date, days)} ${at.time}`;
}

const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

/** 自動か日時を指定かを選ぶ欄。value は空なら自動。日付か時刻が空の間も「日時を指定」のまま残す（保存のときに知らせる） */
function WhenField({ label, auto, initial, value, onChange, max, hourly = false, note }: {
  label: string;
  auto: string;
  initial: string;
  value: string;
  onChange: (v: string) => void;
  max: string;
  hourly?: boolean;
  note?: string;
}) {
  const [date = '', time = ''] = value.split(' ');
  return (
    <div class="field when">
      <span>{label}</span>
      <select aria-label={label} value={value ? 'custom' : 'auto'} onChange={(e) => onChange(e.currentTarget.value === 'custom' ? initial : '')}>
        <option value="auto">自動（{auto}）</option>
        <option value="custom">日時を指定</option>
      </select>
      {value && (
        <>
          <div class="grid2">
            <input type="date" aria-label={`${label}の日付`} max={max} value={date} onInput={(e) => onChange(`${e.currentTarget.value} ${time}`)} />
            {hourly ? (
              <select aria-label={`${label}の時刻`} value={time} onChange={(e) => onChange(`${date} ${e.currentTarget.value}`)}>
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            ) : (
              <input type="time" aria-label={`${label}の時刻`} value={time} onInput={(e) => onChange(`${date} ${e.currentTarget.value}`)} />
            )}
          </div>
          {note && <p class="note">{note}</p>}
        </>
      )}
    </div>
  );
}

/** キャンセル期限。自動はスタジオの決まりから計算した日時 */
export function CancelAtField({ date, studio, value, onChange }: { date: string; studio: string; value: string; onChange: (v: string) => void }) {
  const { me } = useApp();
  const auto = isValidDate(date) && studio ? practiceCancelDeadline({ date, studio }, me.settings.cancelRules) : null;
  const initial = auto ? `${auto.date} ${auto.time}` : isValidDate(date) ? `${addDays(date, -1)} 10:00` : ' 10:00';
  return <WhenField label="キャンセル期限" auto={auto?.formatted ?? 'なし'} initial={initial} value={value} onChange={onChange} max={date} />;
}

/** リマインド。自動は開始の24時間前。毎時の処理で送るので、時刻は1時間単位 */
export function RemindAtField({ date, start, value, onChange }: { date: string; start: string; value: string; onChange: (v: string) => void }) {
  const before = isValidDate(date) ? addDays(date, -1) : '';
  return (
    <WhenField
      label="リマインド"
      auto={before && start ? `${labelDate(before)} ${start}` : '開始の24時間前'}
      initial={`${before} ${start ? start.slice(0, 2) : '19'}:00`}
      value={value}
      onChange={onChange}
      max={date}
      hourly
      note="指定した時刻から1時間以内に、募集済のグループへ届きます"
    />
  );
}
