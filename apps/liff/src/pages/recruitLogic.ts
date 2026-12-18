import { addDays, answerLink, labelDate, type Group, type PracticeView } from '@studio-attendance/shared';

export type RecruitScope = 'mine' | 'all';
export const RECRUIT_SCOPE_KEY = 'pb:recruitScope';

export function readRecruitScope(): RecruitScope {
  try {
    const val = localStorage.getItem(RECRUIT_SCOPE_KEY);
    return val === 'all' ? 'all' : 'mine';
  } catch {
    return 'mine';
  }
}

export function saveRecruitScope(scope: RecruitScope): void {
  try {
    localStorage.setItem(RECRUIT_SCOPE_KEY, scope);
  } catch {
    /* localStorage が使えない環境でも安全 */
  }
}

/**
 * 募集画面の一覧対象を絞り込む。
 * 管理者の場合、scope ('mine' | 'all') に応じて「自分のみ」または「すべて」を返す。
 * 一般ユーザーの場合、常に編集権限のあるもの（canEdit）を返す。
 */
export function filterRecruitPractices(
  practices: PracticeView[] | null | undefined,
  isAdmin: boolean,
  userId: string,
  scope: RecruitScope,
): { mine: PracticeView[]; all: PracticeView[]; shown: PracticeView[] } {
  if (!practices) return { mine: [], all: [], shown: [] };
  const canEditList = practices.filter((v) => v.canEdit);
  const mineList = canEditList.filter((v) => v.practice.booker === userId);

  if (!isAdmin) {
    return {
      mine: mineList,
      all: canEditList,
      shown: canEditList,
    };
  }

  return {
    mine: mineList,
    all: canEditList,
    shown: scope === 'all' ? canEditList : mineList,
  };
}

/**
 * 募集済のグループへ「再募集」を送信できるか判定する。
 * - 予約情報の編集権限（canEdit: 予約者または管理者）が必要
 * - 満員の場合は送信不可（disabled）
 */
export function canRemindGroup(v: PracticeView): { canShow: boolean; canSubmit: boolean } {
  return {
    canShow: v.canEdit,
    canSubmit: v.canEdit && v.practice.status !== '満員',
  };
}

/** 一覧でまとめて「募集を送る・リンク作成」に選べるか。自分で送れる、まだ始まる前の募集中の予約情報（未募集も含む） */
export function canPickForRemind(v: PracticeView, today: string): boolean {
  const p = v.practice;
  return v.canEdit && p.status === '募集中' && p.date >= today;
}

/** 予約情報の参加キー（参加リンクの k）。参加リンクが無い（終了・中止など）ときは空 */
export function joinKeyOf(v: Pick<PracticeView, 'joinUrl'>): string {
  if (!v.joinUrl) return '';
  try {
    return new URL(v.joinUrl).searchParams.get('k') ?? '';
  } catch {
    return '';
  }
}

/** 選んだ予約情報のまとめ回答リンクと共有用文面を生成する */
export function buildSummaryAnswerShareData(
  picked: PracticeView[],
  baseUrl: string,
): { title: string; text: string; url: string } {
  const sorted = [...picked].sort((a, b) =>
    (a.practice.date + a.practice.start).localeCompare(b.practice.date + b.practice.start),
  );
  // トークで開いた人はグループに所属していないことがあるので、参加キーを付けて見られるようにする
  const url = answerLink(
    baseUrl,
    sorted.map((v) => ({ id: v.practice.id, joinKey: joinKeyOf(v) })),
    undefined,
    { withKeys: true },
  );
  const lines = sorted.map(
    (v) =>
      `・${labelDate(v.practice.date)} ${v.practice.start}–${v.practice.end} ${v.practice.studio}${v.practice.room ? ` ${v.practice.room}` : ''}`,
  );
  return {
    title: 'スタジオ練出欠管理',
    text: `以下の練習の回答をお願いします！\n${lines.join('\n')}`,
    url,
  };
}

/** 個別予約詳細画面で「募集を送る」を押せるか。送れる人（予約者・管理者）で、満員でなく、グループを1つ以上選んでいる */
export function canSendRecruit(v: PracticeView, chosenCount: number): boolean {
  return v.canEdit && v.practice.status !== '満員' && chosenCount > 0;
}

/** 選んだグループのうち、送れなかったグループの名前（送れたグループ名の一覧と見比べる。同じ名前は1つずつ消す） */
export function unsentGroupNames(chosen: Group[], sentNames: string[]): string[] {
  const left = [...sentNames];
  const failed: string[] = [];
  for (const g of chosen) {
    const i = left.indexOf(g.name);
    if (i >= 0) left.splice(i, 1);
    else failed.push(g.name);
  }
  return failed;
}

/** 募集を送ったあとに知らせる文。一部のグループに送れなかったときは、そのグループ名を伝える */
export function sendResultToast(failedNames: string[]): { msg: string; error: boolean } {
  return failedNames.length === 0
    ? { msg: '募集を送りました', error: false }
    : { msg: `${failedNames.join('・')}には送れませんでした`, error: true };
}

/** 一覧でまとめて募集を送る送り先の初期値。選んだ予約情報の募集済のグループのうち、本人が選べるものすべて */
export function defaultRemindTargets(picked: PracticeView[], available: Group[]): string[] {
  const sent = new Set(picked.flatMap((v) => v.practice.groups));
  return available.filter((g) => sent.has(g.id)).map((g) => g.id);
}

/**
 * 個別予約詳細画面の「募集を送る」の確認文。
 * 確認用アカウント（actAs === 'test'）の場合は、その旨を明記する。
 */
export function sendConfirmMessage(group: { name: string }, isTestUser = false): string {
  return isTestUser
    ? `確認用アカウント「admin」として、${group.name} に募集カードを送りますか？`
    : `${group.name} に募集カードを送りますか？`;
}

/**
 * 操作者が募集を送信可能なグループ（本人が所属しているグループ）を絞り込む。
 * allGroups: システム内のグループ一覧（me.groups）
 * myGroupIds: 操作者の所属グループID配列（me.member.groups）
 */
export function filterAvailableGroups(
  allGroups: Group[] | undefined | null,
  myGroupIds: string[] | undefined | null,
): Group[] {
  if (!allGroups || allGroups.length === 0) return [];
  if (!myGroupIds || myGroupIds.length === 0) return [];
  const set = new Set(myGroupIds);
  return allGroups.filter((g) => set.has(g.id));
}

/**
 * 操作者が募集を送れるグループを分類する。
 * - unrecruited: 未募集のグループ（本人が所属しており、まだこの予約情報が送られていない）
 * - sent: 募集済のグループ（本人が所属しており、すでにこの予約情報が送られている）
 */
export function resolveRecruitGroups(
  allGroups: Group[] | undefined | null,
  myGroupIds: string[] | undefined | null,
  practiceGroupIds: string[] | undefined | null,
): { unrecruited: Group[]; sent: Group[] } {
  const available = filterAvailableGroups(allGroups, myGroupIds);
  const sentSet = new Set(practiceGroupIds ?? []);
  return {
    unrecruited: available.filter((g) => !sentSet.has(g.id)),
    sent: available.filter((g) => sentSet.has(g.id)),
  };
}

/** 実在する YYYY-MM-DD か */
function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 「予約を登録」の行き先。カレンダーで今日以降の日付を選んでいれば、その日付を渡す */
export function registerPath(selectedDate: string | null, today: string): string {
  return selectedDate && isValidIsoDate(selectedDate) && selectedDate >= today
    ? `/register?date=${selectedDate}`
    : '/register';
}

/** 予約登録画面の最初の日付。渡された日付が今日以降ならそれ、なければ今日の7日後 */
export function initialRegisterDate(requested: string | null, today: string): string {
  return requested && isValidIsoDate(requested) && requested >= today ? requested : addDays(today, 7);
}
