import { addDays, weekday } from '@studio-attendance/shared';

const WEEK = ['月', '火', '水', '木', '金', '土', '日'];
const pad = (n: number) => String(n).padStart(2, '0');
export const monthOf = (date: string) => date.slice(0, 7);
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** 月を動かす。動かした先の月にない日は、月末にする */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay(year, month)))}`;
}

/** from の月から to の月までの月数（to が前なら負） */
export function monthDiff(from: string, to: string): number {
  const [a, b] = [from, to].map((s) => s.split('-').map(Number));
  return (b[0] - a[0]) * 12 + b[1] - a[1];
}

/** 月の日を、月曜始まりの6週間（42マス）に並べる。いつも6週間にして、月を送っても高さが変わらないようにする */
export function monthDays(date: string): (string | null)[] {
  const first = `${monthOf(date)}-01`;
  const offset = WEEK.indexOf(weekday(first));
  return Array.from({ length: 42 }, (_, i) => {
    const day = addDays(first, i - offset);
    return monthOf(day) === monthOf(first) ? day : null;
  });
}

/** 選んだ日の表記（例：2027年1月22日（金）） */
export function longDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${y}年${m}月${d}日（${weekday(date)}）`;
}

export const FEE_ERROR = 'スタジオ代は7桁までの数字で入力してください';

/** スタジオ代の入力を読む。空は null、0以上の整数として読めなければ undefined。全角の数字・「,」・「¥」・「円」は許す */
export function parseFee(text: string): number | null | undefined {
  const s = text.normalize('NFKC').replace(/[,\s]/g, '').replace(/^[¥\\]/, '').replace(/円$/, '');
  if (s === '') return text.trim() === '' ? null : undefined;
  return /^\d{1,7}$/.test(s) ? Number(s) : undefined;
}
