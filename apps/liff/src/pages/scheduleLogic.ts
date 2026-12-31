/** 予定画面の表示に使う計算（回答の進み具合・最低人数までの残り） */
import { isActive, isRsvpTarget, type MeView, type PracticeView } from '@studio-attendance/shared';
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

/** 最低人数まであと何人か。届いている・中止・設定が未取得のときは 0（カレンダーの点と同じ基準） */
export function getMinShortage(
  v: Pick<PracticeView, 'practice' | 'goingCount'>,
  settings: { minDefault: number } | null | undefined,
): number {
  if (!settings || !isActive(v.practice)) return 0;
  return Math.max(0, (v.practice.min ?? settings.minDefault) - v.goingCount);
}
