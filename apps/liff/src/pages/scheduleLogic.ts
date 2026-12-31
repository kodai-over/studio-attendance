/** 予定画面の表示に使う計算（回答の進み具合・利用時間・最低人数までの残り） */
import { isActive, isRsvpTarget, minutes, type MeView, type PracticeView } from '@studio-attendance/shared';
import { needsAnswer } from './answerLogic';

export interface AnswerProgress {
  /** 自分に届いている、これからの予約情報の件数 */
  total: number;
  /** そのうち「行く」「行かない」と答えた件数（未定は未回答に数える） */
  answered: number;
  /** 0〜100。1件でも残っていれば 100 にしない */
  percent: number;
}

export function getAnswerProgress(
  practices: PracticeView[] | null,
  me: Pick<MeView, 'member'>,
  today: string,
  currentTime?: string,
): AnswerProgress {
  const targets = (practices ?? []).filter((v) => isRsvpTarget(v, me.member.userId, me.member.groups, today, currentTime));
  const answered = targets.filter((v) => !needsAnswer(v)).length;
  const total = targets.length;
  const rounded = total === 0 ? 0 : Math.round((answered / total) * 100);
  return { total, answered, percent: answered < total ? Math.min(rounded, 99) : rounded };
}

/** 開始から終了までの長さ（例: 2時間、1時間30分、45分） */
export function durationLabel(start: string, end: string): string {
  const total = minutes(end) - minutes(start);
  if (!(total > 0)) return '';
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h > 0 ? `${h}時間` : ''}${m > 0 ? `${m}分` : ''}`;
}

/** 最低人数に届いていないときだけ、最低人数と残りの人数を返す（カレンダーの点と同じ基準） */
export function getMinShortage(
  v: Pick<PracticeView, 'practice' | 'goingCount'>,
  settings: { minDefault: number } | null | undefined,
): { min: number; rest: number } | null {
  if (!settings || !isActive(v.practice)) return null;
  const min = v.practice.min ?? settings.minDefault;
  const rest = min - v.goingCount;
  return rest > 0 ? { min, rest } : null;
}
