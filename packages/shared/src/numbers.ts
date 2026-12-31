/** 数値の入力欄の決まり。範囲は、打ち間違い（桁の打ちすぎなど）に気づける広さにしている */
export interface NumberRule {
  min: number;
  max: number;
  /** 空にできない */
  required?: boolean;
}

export const NUMBER_RULES = {
  /** スタジオ代。無料の場所もあるので 0 を許す */
  fee: { min: 0, max: 999_999 },
  /** 上限人数・最低人数。0人は意味がないので、決めないときは空にする */
  people: { min: 1, max: 200 },
  /** 1人あたり。自動にするときは空にする */
  perPerson: { min: 1, max: 999_999 },
  /** 料金表の30分あたり */
  unitFee: { min: 0, max: 99_999, required: true },
  /** キャンセル期限が何日前か。0 は当日 */
  daysBefore: { min: 0, max: 60, required: true },
  minDefault: { min: 1, max: 200, required: true },
  roundUnit: { min: 1, max: 10_000, required: true },
} satisfies Record<string, NumberRule>;

export const NUMBER_ERROR = '不正な値です';

/**
 * 入力を読む。空は null（必須なら undefined）、整数でない・範囲の外は undefined（不正な値）。
 * 全角の数字、「4,400円」「¥4,400」「8人」のような書き方は許す
 */
export function parseNumber(text: string, rule: NumberRule): number | null | undefined {
  if (text.trim() === '') return rule.required ? undefined : null;
  const s = text.normalize('NFKC').replace(/[,\s]/g, '').replace(/^[¥\\]/, '').replace(/[円人]$/, '');
  if (!/^\d{1,9}$/.test(s)) return undefined;
  const n = Number(s);
  return n >= rule.min && n <= rule.max ? n : undefined;
}
