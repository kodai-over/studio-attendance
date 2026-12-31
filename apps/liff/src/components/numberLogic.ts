import { NUMBER_ERROR, NUMBER_RULES, parseNumber } from '@studio-attendance/shared';

export interface PracticeNumbers {
  fee: string;
  max: string;
  min: string;
  feeOverride?: string;
}

/** 予約情報の数値の誤り。欄どうしの食い違い（最低人数が上限人数より多いなど）も見る。問題のない欄は入れない */
export function practiceNumberErrors(f: PracticeNumbers): Partial<Record<keyof PracticeNumbers, string>> {
  const fee = parseNumber(f.fee, NUMBER_RULES.fee);
  const max = parseNumber(f.max, NUMBER_RULES.people);
  const min = parseNumber(f.min, NUMBER_RULES.people);
  const per = parseNumber(f.feeOverride ?? '', NUMBER_RULES.perPerson);
  const out: Partial<Record<keyof PracticeNumbers, string>> = {};
  if (fee === undefined) out.fee = NUMBER_ERROR;
  if (max === undefined) out.max = NUMBER_ERROR;
  if (min === undefined) out.min = NUMBER_ERROR;
  else if (min != null && max != null && min > max) out.min = `${NUMBER_ERROR}（上限人数より多い）`;
  if (per === undefined) out.feeOverride = NUMBER_ERROR;
  else if (per != null && fee && per > fee) out.feeOverride = `${NUMBER_ERROR}（スタジオ代より高い）`;
  return out;
}

const LABELS: Record<keyof PracticeNumbers, string> = { fee: 'スタジオ代', max: '上限人数', min: '最低人数', feeOverride: '1人あたり' };

/** 登録・保存を止めるときに出す文。どの欄かを入れる。問題なければ null */
export function numberErrorMessage(errors: Partial<Record<keyof PracticeNumbers, string>>): string | null {
  const key = (Object.keys(LABELS) as (keyof PracticeNumbers)[]).find((k) => errors[k]);
  return key ? `${LABELS[key]}が${errors[key]}` : null;
}
