import { describe, expect, it } from 'vitest';
import { addMonths, longDate, monthDays, monthDiff } from '../src/components/pickLogic';

describe('選ぶ欄のカレンダー', () => {
  it('月を動かす。ない日は月末にする', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15');
    expect(monthDiff('2026-12-31', '2027-02-01')).toBe(2);
  });
  it('月曜始まりの42マスに並べる', () => {
    const days = monthDays('2027-01-22'); // 2027-01-01 は金曜
    expect(days).toHaveLength(42);
    expect(days.indexOf('2027-01-01')).toBe(4);
    expect(days.filter(Boolean)).toHaveLength(31);
  });
  it('曜日付きで出す', () => expect(longDate('2027-01-22')).toBe('2027年1月22日（金）'));
});
