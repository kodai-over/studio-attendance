import {
  FEEDBACK_STATUSES,
  canDeleteFeedback,
  canEditPractice,
  canNotifyPracticeCancellation,
  canRegister,
  canRemoveAttendance,
  canSeePractice,
  deriveIcsKey,
  googleCalendarUrl,
  isActive,
  isAdmin,
  isAnswer,
  maskJoinGuestId,
  minutes,
  normalizeTime,
  perPersonFee,
  practiceNumberError,
  practiceRemindAt,
  practiceWarningAt,
  REMIND_PAST,
  safeEqual,
  sortPractices,
  timingError,
  toJstDate,
  toJstTime,
  appLink,
  ACT_AS,
  MAX_SCREENSHOTS,
  TEST_MEMBER_ID,
  type ActAs,
  type ApiAction,
  type ApiActions,
  type Attendance,
  type AttendeeView,
  type Feedback,
  type FeedbackView,
  type Member,
  type Practice,
  type PracticeView,
  type Role,
  type Settings,
  type StudioDef,
} from '@studio-attendance/shared';
import { UserError, type Ctx, type RawReservation } from './ports';
import { buildDraft, canRemindTo, classifyFor, createPractices, ensureMember, inGroupKey, loadDraft, noteGroupMember, readReservations, recordAnswer, refreshStatus, remindRecruitMany, removeDraft, sendPracticeCancellation, sendRecruit, syncMemberGroupsFromLine, visiblePractices, withDefaultFee } from './practices';

/** 誰として操作しているか（管理者の見え方の切り替え） */
interface Acting {
  actAs: ActAs;
  /** 本人（切り替える前）が管理者 */
  canSwitch: boolean;
  /** 切り替える前の本人のID */
  realUserId: string;
}

type Handler<A extends ApiAction> = (ctx: Ctx, me: Member, params: ApiActions[A]['params'], acting?: Acting) => ApiActions[A]['result'];

/** LINE内アプリからの呼び出し。userId はIDトークンの検証で得たもの */
export function handleApi(ctx: Ctx, auth: { userId: string; name?: string; actAs?: unknown }, action: string, params: unknown): unknown {
  const handler = Object.prototype.hasOwnProperty.call(handlers, action)
    ? (handlers as Record<string, Handler<ApiAction>>)[action]
    : undefined;
  if (typeof handler !== 'function') throw new UserError(`不明な操作です: ${action}`);
  // 登録済みならロックを取らない（起動を速くするため）。未登録のときだけロックして登録する
  const real = ctx.store.getMember(auth.userId) ?? ensureMember(ctx, auth.userId, { name: auth.name });
  const { me, acting } = actingAs(ctx, real, auth.actAs);
  return handler(ctx, me, (params ?? {}) as never, acting);
}

/**
 * 管理者だけが切り替えられる。一般メンバーとしては権限を一般にし、確認用アカウントでは「admin」として操作する。
 * 管理者でない人が送ってきた切り替えは無視する
 */
function actingAs(ctx: Ctx, real: Member, requested: unknown): { me: Member; acting: Acting } {
  const canSwitch = isAdmin(real);
  const actAs: ActAs = canSwitch && ACT_AS.includes(requested as ActAs) ? (requested as ActAs) : 'self';
  const acting = { actAs, canSwitch, realUserId: real.userId };
  if (actAs === 'member') return { me: { ...real, role: '一般' }, acting };
  if (actAs === 'test') {
    const test =
      ctx.store.getMember(TEST_MEMBER_ID) ??
      ctx.withLock(() => {
        // 予約者として登録・募集を試すためのアカウント。管理操作はできない
        const m: Member = { userId: TEST_MEMBER_ID, name: 'admin（確認用）', role: '予約者', defaultGroups: [], groups: [] };
        if (!ctx.store.getMember(TEST_MEMBER_ID)) ctx.store.saveMember(m);
        return ctx.store.getMember(TEST_MEMBER_ID) ?? m;
      });
    // 管理画面で権限を変えられていても、確認用アカウントとしては予約者で操作する
    return { me: { ...test, role: '予約者' }, acting };
  }
  return { me: real, acting };
}

// ---------------------------------------------------------------- 表示用データ

/** 一覧を作るとき、練習ごとに全員・全出欠をなめ直さないよう、同じ配列から作った索引を使い回す */
const memberIndex = new WeakMap<Member[], Map<string, Member>>();
const attendanceIndex = new WeakMap<Attendance[], Map<string, Attendance[]>>();

function membersById(members: Member[]): Map<string, Member> {
  let m = memberIndex.get(members);
  if (!m) memberIndex.set(members, (m = new Map(members.map((x) => [x.userId, x]))));
  return m;
}

function attendanceOf(att: Attendance[], practiceId: string): Attendance[] {
  let m = attendanceIndex.get(att);
  if (!m) {
    m = new Map();
    for (const a of att) {
      const list = m.get(a.practiceId);
      if (list) list.push(a);
      else m.set(a.practiceId, [a]);
    }
    attendanceIndex.set(att, m);
  }
  return m.get(practiceId) ?? [];
}

export function practiceView(ctx: Ctx, p: Practice, me: Member | null, att?: Attendance[], members?: Member[], settings?: Settings): PracticeView {
  att ??= ctx.store.attendance(p.id);
  members ??= ctx.store.members();
  settings ??= ctx.store.settings();
  const byId = membersById(members);
  const mine = attendanceOf(att, p.id);
  const toView = (a: Attendance): AttendeeView => {
    const canRemove = canRemoveAttendance(me, p, a);
    return {
      // 参加リンクゲストの内部ID（guest:<uuid>）は更新キーを兼ねるため、削除権限のない閲覧者にはマスクして返す
      participant: a.via === '参加リンク' && !canRemove ? maskJoinGuestId(p.id, a.participant) : a.participant,
      name: a.kind === 'メンバー' ? (byId.get(a.participant)?.name ?? a.name) : a.name,
      kind: a.kind,
      via: a.via,
      answer: a.answer,
      addedByName: a.kind === 'ゲスト' && a.addedBy ? (byId.get(a.addedBy)?.name ?? null) : null,
      canRemove,
      updatedAt: a.updatedAt,
    };
  };
  const going = mine.filter((a) => a.answer === '行く').map(toView);
  const maybe = mine.filter((a) => a.answer === '保留').map(toView);
  const notGoing = mine.filter((a) => a.answer === '行かない').map(toView);
  const canEdit = canEditPractice(me, p);
  const { joinKey, ...rest } = p;
  const detailUrl = appLink(ctx.config.appUrl, { p: p.id });
  return {
    practice: rest,
    bookerName: byId.get(p.booker)?.name ?? '（不明）',
    groupNames: p.groups.map((g) => settings!.groups.find((x) => x.id === g)?.name ?? '（退出したグループ）'),
    going,
    maybe,
    notGoing,
    goingCount: going.length,
    perPerson: perPersonFee(p.fee, going.length, settings.roundUnit, p.feeOverride),
    myAnswer: me ? (mine.find((a) => a.participant === me.userId)?.answer ?? null) : null,
    involved: me ? involved(mine, p, me) : false,
    canEdit,
    joinUrl: me && isActive(p) ? appLink(ctx.config.joinPageUrl, { p: p.id, k: joinKey }) : null,
    icsUrl: appLink(ctx.config.gasUrl, { action: 'ics', id: p.id, k: joinKey ? deriveIcsKey(p.id, joinKey) : '' }),
    googleCalendarUrl: googleCalendarUrl(p, detailUrl),
  };
}

/** 要望の一覧。新しい順。名前は今の表示名で出す。要望は送るだけで、一覧を見られるのは管理者だけ */
function feedbackList(ctx: Ctx, me: Member): FeedbackView[] {
  if (!isAdmin(me)) return [];
  const byId = new Map(ctx.store.members().map((m) => [m.userId, m]));
  return ctx.store
    .feedback()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((f: Feedback) => ({
      id: f.id,
      name: byId.get(f.userId)?.name ?? f.name,
      text: f.text,
      status: f.status,
      reply: f.reply,
      createdAt: f.createdAt,
      mine: f.userId === me.userId,
      canDelete: canDeleteFeedback(me, f),
    }));
}

const memberNameOf = (ctx: Ctx, userId: string) => ctx.store.getMember(userId)?.name ?? '（不明）';

function getPracticeOrThrow(ctx: Ctx, id: string): Practice {
  const p = ctx.store.getPractice(id);
  if (!p) throw new UserError('予約情報が見つかりません');
  return p;
}

/** 出欠に関わっている（本人が答えた・ゲストを足した）か */
const involved = (att: Attendance[], p: Practice, me: Member) =>
  attendanceOf(att, p.id).some((a) => a.participant === me.userId || a.addedBy === me.userId);

const visibleTo = (ctx: Ctx, me: Member, p: Practice, att?: Attendance[]) =>
  canSeePractice(me, p, involved(att ?? ctx.store.attendance(p.id), p, me) || linkAccess(ctx, me.userId).has(p.id));

// ---------------------------------------------------------------- トークを選んで共有したカードから開いた人

/** 参加キーで見られるようにしておく時間（開いてから回答するまで。回答すれば出欠に関わるので、そのあとも見える） */
const LINK_ACCESS_TTL = 6 * 60 * 60;
/** 1回に受け付ける参加キーの数と、覚えておく予約情報の数 */
const MAX_LINK_ACCESS = 20;
const linkAccessKey = (userId: string) => `linkaccess:${userId}`;
/** 1回の問い合わせの中で何度も読まないよう覚えておく */
const linkAccessMemo = new WeakMap<Ctx, Map<string, Set<string>>>();

/** 参加キーで見られるようにした予約情報のID */
function linkAccess(ctx: Ctx, userId: string): Set<string> {
  let byUser = linkAccessMemo.get(ctx);
  if (!byUser) linkAccessMemo.set(ctx, (byUser = new Map()));
  let ids = byUser.get(userId);
  if (!ids) {
    ids = new Set<string>();
    try {
      const saved = JSON.parse(ctx.kv.get(linkAccessKey(userId)) ?? '[]');
      if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') ids.add(id);
    } catch {
      /* 壊れていたら無いものとして扱う */
    }
    byUser.set(userId, ids);
  }
  return ids;
}

/**
 * トークを選んで共有したカードのリンクに付いた参加キーを確かめ、合う予約情報をしばらく見られるようにする。
 * 参加キーは参加リンクと同じもので、持っている人は今でも参加リンクから回答できるため、見せる範囲は広がらない
 */
function grantLinkAccess(ctx: Ctx, userId: string, keys: unknown): void {
  if (!Array.isArray(keys)) return;
  const wanted = keys.filter((k): k is string => typeof k === 'string' && k.length > 0).slice(0, MAX_LINK_ACCESS);
  if (wanted.length === 0) return;
  const matched = ctx.store
    .practices()
    .filter((p) => isActive(p) && p.joinKey && wanted.some((k) => safeEqual(k, p.joinKey)))
    .map((p) => p.id);
  if (matched.length === 0) return;
  const ids = linkAccess(ctx, userId);
  const next = [...new Set([...matched, ...[...ids].filter((id) => !matched.includes(id))])].slice(0, MAX_LINK_ACCESS);
  ids.clear();
  for (const id of next) ids.add(id);
  ctx.kv.put(linkAccessKey(userId), JSON.stringify(next), LINK_ACCESS_TTL);
}

/** 見えない練習は、無いものとして扱う */
function getVisibleOrThrow(ctx: Ctx, me: Member, id: string): Practice {
  const p = getPracticeOrThrow(ctx, id);
  if (!visibleTo(ctx, me, p)) throw new UserError('予約情報が見つかりません');
  return p;
}

function view(ctx: Ctx, id: string, me: Member): PracticeView {
  return practiceView(ctx, getVisibleOrThrow(ctx, me, id), me);
}

const requireAdmin = (me: Member) => {
  if (!isAdmin(me)) throw new UserError('管理者だけが操作できます');
};

const requireEditable = (me: Member, p: Practice) => {
  if (!canEditPractice(me, p)) throw new UserError('この予約情報の予約者か管理者だけが操作できます');
};

const cleanName = (s: unknown, max = 30) => {
  const name = typeof s === 'string' ? s.trim().slice(0, max) : '';
  if (!name) throw new UserError('名前を入力してください');
  return name;
};

/** アプリに渡す設定。グループの合言葉は渡さない。非管理者には本人が所属する（またはふだんの送り先の）グループだけを返す */
const publicSettings = (s: Settings, me?: Member): Settings => {
  const visible =
    !me || isAdmin(me) || me.userId === TEST_MEMBER_ID
      ? s.groups
      : s.groups.filter((g) => me.groups.includes(g.id) || me.defaultGroups.includes(g.id));
  return { ...s, groups: visible.map(({ id, name }) => ({ id, name })) };
};

const buildMe = (ctx: Ctx, me: Member, acting: Acting) => {
  const pub = publicSettings(ctx.store.settings(), me);
  return { member: me, groups: pub.groups, settings: pub, actAs: acting.actAs, canSwitch: acting.canSwitch };
};

// ---------------------------------------------------------------- 各操作

const handlers: { [A in ApiAction]: Handler<A> } = {
  me(ctx, me, _params, acting = { actAs: 'self', canSwitch: isAdmin(me), realUserId: me.userId }) {
    if (acting.actAs === 'self') me = syncMemberGroupsFromLine(ctx, me);
    return buildMe(ctx, me, acting);
  },

  home(ctx, me, params, acting = { actAs: 'self', canSwitch: isAdmin(me), realUserId: me.userId }) {
    // 起動時の問い合わせを1回で済ませるため、グループのカードから開いたときの記録もここでする
    if (params?.group && params.key) {
      // 覚えられなくても一覧は返す（大勢が同時に開いてロックを待ちきれなかったときなど）
      try {
        handlers.openedFromGroup(ctx, me, { group: params.group, key: params.key }, acting);
      } catch (e) {
        ctx.log('openedFromGroup failed', e);
      }
      // 覚えた所属で見える練習を返す（本人として見ているときだけ。確認用アカウントの所属は変わらない）
      const saved = ctx.store.getMember(me.userId);
      if (saved && me.userId === (acting?.realUserId ?? me.userId)) me = { ...me, groups: saved.groups };
    }
    if (acting.actAs === 'self') me = syncMemberGroupsFromLine(ctx, me);
    // トークを選んで共有したカードから開いたときは、リンクの参加キーで見られるようにしてから一覧を返す
    if (params?.access) grantLinkAccess(ctx, me.userId, params.access);
    return { me: buildMe(ctx, me, acting), practices: handlers.listPractices(ctx, me, {}, acting) };
  },

  listPractices(ctx, me) {
    const today = toJstDate(ctx.now());
    const att = ctx.store.attendance();
    const members = ctx.store.members();
    const settings = ctx.store.settings();
    return sortPractices(ctx.store.practices().filter((p) => p.date >= today && p.status !== '終了' && visibleTo(ctx, me, p, att))).map((p) =>
      practiceView(ctx, p, me, att, members, settings),
    );
  },

  getPractice(ctx, me, { id }) {
    return view(ctx, id, me);
  },

  openedFromGroup(ctx, me, { group, key }, acting) {
    const g = ctx.store.settings().groups.find((x) => x.id === group);
    // グループの合言葉はそのグループに送ったカードにしか出ないので、合っていればそのグループのカードから開いたとみなす
    // 切り替えていても、カードを開いたのは本人なので本人の所属として覚える
    if (!g?.key || typeof key !== 'string' || !safeEqual(key, g.key)) return null;
    const realUserId = acting?.realUserId ?? me.userId;
    if (ctx.store.getMember(realUserId)?.groups.includes(g.id)) return null;
    // グループ（C で始まる）は LINE API で現在も実在籍していることを確かめてから登録する（脱退後の過去URL悪用を防止）
    if (g.id.startsWith('C')) {
      try {
        if (!ctx.line.groupMemberProfile(g.id, realUserId)) return null;
      } catch (e) {
        ctx.log('groupMemberProfile verify failed', g.id, realUserId, e);
        return null;
      }
    }
    noteGroupMember(ctx, g.id, realUserId);
    return null;
  },

  rsvp(ctx, me, { id, answer }) {
    if (!isAnswer(answer)) throw new UserError('回答が不正です');
    getVisibleOrThrow(ctx, me, id);
    const res = recordAnswer(ctx, id, { participant: me.userId, name: me.name, kind: 'メンバー', via: 'アプリ', addedBy: me.userId }, answer);
    if (!res.ok) throw new UserError(res.reason);
    return view(ctx, id, me);
  },

  addGuest(ctx, me, { id, name }) {
    getVisibleOrThrow(ctx, me, id);
    const guestCount = ctx.store.attendance(id).filter((a) => a.kind === 'ゲスト').length;
    if (guestCount >= 30) throw new UserError('ゲストの登録上限に達しました');
    const res = recordAnswer(
      ctx,
      id,
      { participant: `guest:${ctx.uuid()}`, name: cleanName(name), kind: 'ゲスト', via: 'アプリ', addedBy: me.userId },
      '行く',
    );
    if (!res.ok) throw new UserError(res.reason);
    return view(ctx, id, me);
  },

  removeAttendance(ctx, me, { id, participant }) {
    ctx.withLock(() => {
      const p = getVisibleOrThrow(ctx, me, id);
      const a = ctx.store.attendance(id).find((x) => x.participant === participant);
      if (!a) return;
      if (!canRemoveAttendance(me, p, a)) throw new UserError('この回答は削除できません');
      ctx.store.deleteAttendance(id, participant);
      refreshStatus(ctx, p);
    });
    // 自分の出欠を消して見えなくなっても、いま開いている画面には結果を返す
    return practiceView(ctx, getPracticeOrThrow(ctx, id), me);
  },

  appendMemo(ctx, me, { id, text }) {
    const t = typeof text === 'string' ? text.trim().slice(0, 300) : '';
    if (!t) throw new UserError('メモを入力してください');
    ctx.withLock(() => {
      const p = getVisibleOrThrow(ctx, me, id);
      requireEditable(me, p);
      const nextMemo = [p.memo, `${t}（${me.name}）`].filter(Boolean).join('\n');
      if (nextMemo.length > 1000) throw new UserError('メモは1000文字までです');
      ctx.store.savePractice({ ...p, memo: nextMemo });
    });
    return view(ctx, id, me);
  },

  parseReservations(ctx, me, { images, text }) {
    if (!canRegister(me)) throw new UserError('グループに所属すると予約情報を登録できます');
    const imgs = Array.isArray(images) ? images : [];
    const t = typeof text === 'string' ? text.trim().slice(0, 5000) : '';
    if (imgs.length === 0 && !t) throw new UserError('スクショを選ぶか、予約内容の文章を貼り付けてください');
    if (imgs.length > MAX_SCREENSHOTS) throw new UserError(`スクショは${MAX_SCREENSHOTS}枚までにしてください`);
    let raws: RawReservation[];
    try {
      raws = readReservations(ctx, { images: imgs, text: t || undefined }, me.userId);
    } catch (e) {
      if (e instanceof UserError) throw e;
      ctx.log('read error', e);
      throw new UserError('予約内容を読み取れませんでした。時間をおいてもう一度お試しいただくか、手で入力してください。');
    }
    const d = buildDraft(ctx, me, raws);
    return { items: d.items, incomplete: d.incomplete, pastCount: d.pastCount, duplicateCount: d.duplicateCount ?? 0 };
  },

  getDraft(ctx, me, { id }) {
    const d = loadDraft(ctx, id);
    if (!d || d.booker !== me.userId) return null;
    // 確認カードを出してから状態が変わっているかもしれないので分類し直す（他グループの予約は混ぜない）
    // まとめる前の予約から分類し直し、アプリで分け直せるよう parts を残す
    const settings = ctx.store.settings();
    const visible = visiblePractices(ctx, me);
    return { ...d, items: classifyFor(visible, me, d.items.flatMap((i) => i.parts ?? [i.reservation])).map((i) => withDefaultFee(settings, i)) };
  },

  classify(ctx, me, { reservations }) {
    if (!canRegister(me)) throw new UserError('グループに所属すると予約情報を登録できます');
    const list = reservations ?? [];
    if (list.length > 30) throw new UserError('一度に登録できる予約情報は30件までです');
    return classifyFor(visiblePractices(ctx, me), me, list);
  },

  createPractices(ctx, me, { items, groups, draftId }) {
    const result = createPractices(ctx, me, items ?? [], groups ?? []);
    if (draftId) removeDraft(ctx, draftId);
    return { ...result, practices: handlers.listPractices(ctx, me, {}) };
  },

  updatePractice(ctx, me, { id, patch }) {
    ctx.withLock(() => {
      const p = getPracticeOrThrow(ctx, id);
      requireEditable(me, p);
      const next: Practice = { ...p };
      if (patch.start !== undefined) next.start = normalizeTime(patch.start) ?? fail('開始時刻が不正です');
      if (patch.end !== undefined) next.end = normalizeTime(patch.end) ?? fail('終了時刻が不正です');
      if (minutes(next.end) <= minutes(next.start)) fail('終了時刻は開始時刻より後にしてください');
      if (patch.room !== undefined) next.room = String(patch.room).trim().slice(0, 50);
      if (patch.fee !== undefined) next.fee = nonNegative(patch.fee) ?? fail('スタジオ代が不正です');
      if (patch.max !== undefined) next.max = positiveOrNull(patch.max);
      if (patch.min !== undefined) next.min = positiveOrNull(patch.min);
      if (patch.feeOverride !== undefined) next.feeOverride = positiveOrNull(patch.feeOverride);
      // 決まりができる前の値やシートで直した値が範囲の外でも、触っていなければ、ほかの項目の編集は止めない
      const changed = (...keys: (keyof Practice)[]) => keys.some((k) => (next[k] ?? null) !== (p[k] ?? null));
      const badNumber = changed('fee', 'max', 'min', 'feeOverride') ? practiceNumberError(next) : null;
      if (badNumber) fail(badNumber);
      if (patch.memo !== undefined) next.memo = String(patch.memo).slice(0, 1000);
      if (patch.cancelAt !== undefined) next.cancelAt = patch.cancelAt || null;
      if (patch.remindAt !== undefined) next.remindAt = patch.remindAt || null;
      const wrong = changed('start', 'cancelAt', 'remindAt') ? timingError(next) : null;
      if (wrong) fail(wrong);
      const now = ctx.now();
      if (changed('remindAt')) {
        const at = practiceRemindAt(next);
        if (next.remindAt && at <= now) fail(REMIND_PAST);
        // 送ったあとでこれからの日時に変えたら、もう一度送る
        if (at > now) next.reminded = false;
      }
      if (changed('cancelAt')) {
        const at = practiceWarningAt(next, ctx.store.settings().cancelRules);
        if (at && at > now) next.warned = false;
      }
      ctx.store.savePractice(next);
      refreshStatus(ctx, next);
    });
    return view(ctx, id, me);
  },

  /** 予約情報を削除する。notifyGroups が true のときは募集済グループに削除の連絡を送る */
  deletePractice(ctx, me, { id, notifyGroups }) {
    let practiceToDelete: Practice | null = null;
    let bookerName = '';
    ctx.withLock(() => {
      const p = getPracticeOrThrow(ctx, id);
      requireEditable(me, p);
      practiceToDelete = p;
      bookerName = memberNameOf(ctx, p.booker);
      ctx.store.deletePractice(id);
    });
    // 削除が成功したあと、ロックの外でグループへ知らせる（通信待ちでロックを長引かせない）
    // 終了した予約情報（当日の終了時間帯を含む）や中止の予約情報は連絡しない
    if (notifyGroups && practiceToDelete != null) {
      const p = practiceToDelete as Practice;
      if (canNotifyPracticeCancellation(p, toJstDate(ctx.now()), toJstTime(ctx.now())) && p.groups.length > 0) {
        sendPracticeCancellation(ctx, p, p.groups, bookerName);
      }
    }
    return handlers.listPractices(ctx, me, {});
  },

  recruitPractice(ctx, me, { id, groups }) {
    const p = getPracticeOrThrow(ctx, id);
    requireEditable(me, p);
    if (!isActive(p)) throw new UserError('募集中の予約情報だけ募集を送れます');
    if (p.date < toJstDate(ctx.now())) throw new UserError('終了した予約情報には募集を送れません');
    const known = new Set(ctx.store.settings().groups.map((g) => g.id));
    // 同じグループに二重に流さない
    const targets = [...new Set(groups ?? [])].filter((g) => known.has(g) && !p.groups.includes(g));
    if (targets.length === 0) throw new UserError('募集を送るグループを選んでください');
    if (targets.some((g) => !canRemindTo(ctx, me, p, g))) throw new UserError('所属しているグループにだけ送れます');
    const sent = sendRecruit(ctx, [p], targets, memberNameOf(ctx, p.booker));
    if (sent.length === 0) throw new UserError('募集を送れませんでした。時間をおいてもう一度お試しください');
    ctx.withLock(() => {
      const cur = getPracticeOrThrow(ctx, id);
      ctx.store.savePractice({ ...cur, groups: [...new Set([...cur.groups, ...sent])] });
    });
    return view(ctx, id, me);
  },

  remindPractice(ctx, me, { id, groups }) {
    // デプロイ前に開いた古い画面は、groups ではなく group を送ってくる
    if (!Array.isArray(groups)) throw new UserError('アプリを開き直してください。');
    remindRecruitMany(ctx, me.userId, [id], groups);
    return view(ctx, id, me);
  },

  remindPractices(ctx, me, { ids, groups }) {
    if (!Array.isArray(ids) || !Array.isArray(groups)) throw new UserError('アプリを開き直してください。');
    return remindRecruitMany(ctx, me.userId, ids, groups);
  },

  setDisplayName(ctx, me, { name }) {
    const n = cleanName(name, 20);
    // 一般メンバーとして見ているときの権限（一般）を保存しないよう、シートの行に名前だけ入れる
    ctx.withLock(() => ctx.store.saveMember({ ...(ctx.store.getMember(me.userId) ?? me), name: n }));
    return { ...me, name: n };
  },

  setDefaultGroups(ctx, me, { groups }) {
    if (!Array.isArray(groups)) throw new UserError('グループの指定が不正です');
    const known = new Set(ctx.store.settings().groups.map((g) => g.id));
    const allowed = new Set(me.groups.filter((g) => known.has(g)));
    const nextGroups = [...new Set(groups.filter((g) => known.has(g) && (isAdmin(me) || allowed.size === 0 || allowed.has(g))))];
    ctx.withLock(() => ctx.store.saveMember({ ...(ctx.store.getMember(me.userId) ?? me), defaultGroups: nextGroups }));
    return { ...me, defaultGroups: nextGroups };
  },

  setSummaryTime(ctx, me, { time }) {
    const raw = typeof time === 'string' ? time.trim() : '';
    let nextTime: string;
    if (raw === 'off') {
      nextTime = 'off';
    } else {
      const normalized = normalizeTime(raw);
      if (!normalized || !/^\d{2}:00$/.test(normalized)) throw new UserError('通知時刻が不正です');
      nextTime = normalized;
    }
    ctx.withLock(() => ctx.store.saveMember({ ...(ctx.store.getMember(me.userId) ?? me), summaryTime: nextTime }));
    return { ...me, summaryTime: nextTime };
  },

  listMembers(ctx, me) {
    requireAdmin(me);
    return ctx.store.members();
  },

  updateMember(ctx, me, { userId, patch }) {
    requireAdmin(me);
    return ctx.withLock(() => {
      const m = ctx.store.getMember(userId);
      if (!m) throw new UserError('メンバーが見つかりません');
      const next: Member = { ...m };
      if (patch.name !== undefined) next.name = cleanName(patch.name, 20);
      if (patch.role !== undefined) {
        if (!(['管理者', '予約者', '一般'] as Role[]).includes(patch.role)) throw new UserError('権限が不正です');
        // 確認用アカウントは数えない（本物の管理者がいなくならないように）
        const admins = ctx.store.members().filter((x) => x.role === '管理者' && x.userId !== TEST_MEMBER_ID);
        if (m.role === '管理者' && m.userId !== TEST_MEMBER_ID && patch.role !== '管理者' && admins.length <= 1) throw new UserError('管理者が1人もいなくなります');
        next.role = patch.role;
      }
      const ids = new Set(ctx.store.settings().groups.map((g) => g.id));
      if (patch.defaultGroups !== undefined) next.defaultGroups = patch.defaultGroups.filter((g) => ids.has(g));
      // 今は無いグループの記録は残す（招待し直したときに、また見えるように）
      if (patch.groups !== undefined) {
        if (!Array.isArray(patch.groups)) throw new UserError('グループの指定が不正です');
        next.groups = [...new Set([...patch.groups.filter((g) => ids.has(g)), ...m.groups.filter((g) => !ids.has(g))])];
        // 外したグループは、覚え済みの目印も消す（発言やボタンで、すぐまた付けられるように）
        for (const g of m.groups.filter((x) => !next.groups.includes(x))) ctx.kv.remove(inGroupKey(g, userId));
      }
      ctx.store.saveMember(next);
      return next;
    });
  },

  listFeedback(ctx, me) {
    return feedbackList(ctx, me);
  },

  postFeedback(ctx, me, { text }) {
    if (!canRegister(me)) throw new UserError('グループに所属すると要望を送れます');
    const t = typeof text === 'string' ? text.trim().slice(0, 1000) : '';
    if (!t) throw new UserError('要望を入力してください');
    // 要望の連投によるシート肥大化を防ぐベストエフォート制限（1分間に5件まで）
    const rateKey = `fbrate:${me.userId}:${Math.floor(ctx.now().getTime() / 60_000)}`;
    const count = Number(ctx.kv.get(rateKey) ?? '0');
    if (count >= 5) throw new UserError('短時間に送信が集中しています。少し時間をおいてお試しください');
    ctx.kv.put(rateKey, String(count + 1), 60);
    ctx.withLock(() =>
      ctx.store.saveFeedback({ id: ctx.uuid(), userId: me.userId, name: me.name, text: t, status: '未対応', reply: '', createdAt: ctx.now().toISOString() }),
    );
    return feedbackList(ctx, me);
  },

  updateFeedback(ctx, me, { id, status, reply }) {
    requireAdmin(me);
    ctx.withLock(() => {
      const f = ctx.store.feedback().find((x) => x.id === id);
      if (!f) throw new UserError('要望が見つかりません');
      if (status !== undefined && !FEEDBACK_STATUSES.includes(status)) throw new UserError('状態が不正です');
      ctx.store.saveFeedback({ ...f, status: status ?? f.status, reply: reply !== undefined ? String(reply).trim().slice(0, 1000) : f.reply });
    });
    return feedbackList(ctx, me);
  },

  deleteFeedback(ctx, me, { id }) {
    ctx.withLock(() => {
      const f = ctx.store.feedback().find((x) => x.id === id);
      if (!f) return;
      if (!canDeleteFeedback(me, f)) throw new UserError('投稿した本人か管理者だけが消せます');
      ctx.store.deleteFeedback(id);
    });
    return feedbackList(ctx, me);
  },

  updateSettings(ctx, me, params) {
    requireAdmin(me);
    return ctx.withLock(() => {
      const s = ctx.store.settings();
      const next: Settings = {
        ...s,
        studios: params.studios === undefined ? s.studios : cleanStudios(params.studios),
        fees: (params.fees ?? [])
          .filter((f) => f.studio?.trim())
          .map((f) => {
            const from = normalizeTime(f.from ?? '') ?? '';
            const to = normalizeTime(f.to ?? '') ?? '';
            return {
              studio: f.studio.trim(),
              room: (f.room ?? '').trim(),
              days: f.days === '平日' || f.days === '土日祝' ? f.days : '',
              from: from && to ? from : '',
              to: from && to ? to : '',
              fee: nonNegative(f.fee) ?? 0,
            };
          }),
        cancelRules: (params.cancelRules ?? [])
          .filter((r) => r.studio?.trim())
          .map((r) => ({
            studio: r.studio.trim(),
            daysBefore: nonNegative(r.daysBefore) ?? 1,
            time: normalizeTime(r.time) ?? '10:00',
          })),
        minDefault: positiveOrNull(params.minDefault) ?? s.minDefault,
        roundUnit: positiveOrNull(params.roundUnit) ?? s.roundUnit,
      };
      ctx.store.saveSettings(next);
      return publicSettings(next);
    });
  },
};

/** 管理画面から来たスタジオ・部屋の一覧を整える（空の行は捨て、同じ名前はまとめる） */
function cleanStudios(list: StudioDef[]): StudioDef[] {
  const out: StudioDef[] = [];
  for (const st of Array.isArray(list) ? list : []) {
    const name = String(st?.name ?? '').trim().slice(0, 50);
    if (!name || out.some((x) => x.name === name)) continue;
    const rooms: StudioDef['rooms'] = [];
    for (const r of Array.isArray(st.rooms) ? st.rooms : []) {
      const rn = String(r?.name ?? '').trim().slice(0, 30);
      if (rn && !rooms.some((x) => x.name === rn)) rooms.push({ name: rn, size: String(r?.size ?? '').trim().slice(0, 60) });
    }
    const aliases = (Array.isArray(st.aliases) ? st.aliases : []).map((a) => String(a).trim()).filter(Boolean).slice(0, 20);
    out.push({ name, aliases, rooms });
  }
  if (out.length === 0) throw new UserError('スタジオを1つ以上登録してください');
  return out;
}

function fail(msg: string): never {
  throw new UserError(msg);
}

function toNumber(n: unknown): number {
  return typeof n === 'string' && n.trim() !== '' ? Number(n) : typeof n === 'number' ? n : NaN;
}

function nonNegative(n: unknown): number | null {
  const v = toNumber(n);
  return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

function positiveOrNull(n: unknown): number | null {
  const v = toNumber(n);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}
