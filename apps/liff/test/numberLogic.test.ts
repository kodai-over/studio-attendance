import { describe, expect, it } from 'vitest';
import { NUMBER_RULES, parseNumber } from '@studio-attendance/shared';
import { numberErrorMessage, practiceNumberErrors } from '../src/components/numberLogic';

describe('数値の入力', () => {
  const fee = (t: string) => parseNumber(t, NUMBER_RULES.fee);
  it('数字・全角・区切り・単位を読み、空は null', () => {
    expect(['4400', '４４００', '4,400円', '¥4,400', '0', ' '].map(fee)).toEqual([4400, 4400, 4400, 4400, 0, null]);
    expect(parseNumber('8人', NUMBER_RULES.people)).toBe(8);
  });
  it('数字でないもの・負・小数・桁の打ちすぎは不正', () => {
    expect(['abc', '-100', '1.5', '4e3', '1000000', '円'].map(fee)).toEqual(Array(6).fill(undefined));
  });
  it('人数は1〜200。必須の欄は空も不正', () => {
    expect(['0', '1', '200', '201'].map((t) => parseNumber(t, NUMBER_RULES.people))).toEqual([undefined, 1, 200, undefined]);
    expect(parseNumber('', NUMBER_RULES.minDefault)).toBeUndefined();
    expect(parseNumber('0', NUMBER_RULES.daysBefore)).toBe(0);
  });
  it('欄どうしの食い違いを見る', () => {
    const ok = { fee: '4400', max: '8', min: '4', feeOverride: '600' };
    expect(practiceNumberErrors(ok)).toEqual({});
    expect(numberErrorMessage(practiceNumberErrors({ ...ok, min: '9' }))).toBe('最低人数が不正な値です（上限人数より多い）');
    expect(practiceNumberErrors({ ...ok, feeOverride: '5000' }).feeOverride).toBe('不正な値です（スタジオ代より高い）');
    // スタジオ代が未入力・0円なら比べない
    expect(practiceNumberErrors({ ...ok, fee: '0', feeOverride: '500' })).toEqual({});
  });
});
