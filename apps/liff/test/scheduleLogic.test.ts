import type { Practice, PracticeView } from '@studio-attendance/shared';
import { describe, expect, it } from 'vitest';
import { durationLabel, getAnswerProgress, getMinShortage } from '../src/pages/scheduleLogic';

const me = { member: { userId: 'U1', name: 'A', role: '一般', groups: ['G1'], defaultGroups: [] } } as unknown as Parameters<typeof getAnswerProgress>[1];
const view = (over: Partial<PracticeView> = {}, p: Partial<Practice> = {}) =>
  ({
    practice: { id: 'p', date: '2026-07-10', start: '19:00', end: '21:00', status: '募集中', groups: ['G1'], booker: 'U9', min: null, ...p },
    goingCount: 0,
    myAnswer: null,
    ...over,
  }) as unknown as PracticeView;

describe('予定画面の計算', () => {
  it('回答の進み具合は「行く」「行かない」だけを回答済に数え、未定・中止・終わったものを除く', () => {
    const list = [
      view({ myAnswer: '行く' }),
      view({ myAnswer: '行かない' }),
      view({ myAnswer: '保留' }),
      view(),
      view({ myAnswer: '行く' }, { status: '中止' }),
      view({ myAnswer: '行く' }, { date: '2026-07-01' }),
    ];
    expect(getAnswerProgress(list, me, '2026-07-05', '12:00')).toEqual({ total: 4, answered: 2, percent: 50 });
    expect(getAnswerProgress(null, me, '2026-07-05')).toEqual({ total: 0, answered: 0, percent: 0 });
  });

  it('1件でも残っていれば 100% にしない', () => {
    const list = [...Array.from({ length: 299 }, () => view({ myAnswer: '行く' })), view()];
    expect(getAnswerProgress(list, me, '2026-07-05').percent).toBe(99);
    expect(getAnswerProgress(list.slice(0, 299), me, '2026-07-05').percent).toBe(100);
  });

  it('利用時間を時間と分で書く', () => {
    expect(durationLabel('19:00', '21:00')).toBe('2時間');
    expect(durationLabel('19:00', '20:30')).toBe('1時間30分');
    expect(durationLabel('19:00', '19:45')).toBe('45分');
    expect(durationLabel('21:00', '19:00')).toBe('');
  });

  it('最低人数に届いていないときだけ残りを返す', () => {
    const s = { minDefault: 3 };
    expect(getMinShortage(view({ goingCount: 1 }), s)).toEqual({ min: 3, rest: 2 });
    expect(getMinShortage(view({ goingCount: 2 }, { min: 5 }), s)).toEqual({ min: 5, rest: 3 });
    expect(getMinShortage(view({ goingCount: 3 }), s)).toBeNull();
    expect(getMinShortage(view({}, { status: '中止' }), s)).toBeNull();
    expect(getMinShortage(view(), null)).toBeNull();
  });
});
