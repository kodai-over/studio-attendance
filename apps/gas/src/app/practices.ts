import {
  timingError,
  REMIND_PAST,
  practiceRemindAt,
  practiceNumberError,
  canEditPractice,
  canExtendPractice,
  canRegister,
  canSeePractice,
  canonicalizeStudio,
  classifyReservations,
  defaultFee,
  goingList,
  isActive,
  isAdmin,
  labelDate,
  nextStatus,
  normalizeReservation,
  practiceCancellationMessage,
  recruitMessages,
  sortPractices,
  toJstDate,
  toJstTime,
  TEST_MEMBER_ID,
  type Answer,
  type AttendeeKind,
  type CreateResult,
  type Draft,
  type DraftItem,
  type Group,
  type Member,
  type NewPracticeInput,
  type LineMessage,
  type Practice,
  type Reservation,
  type Settings,
  type Via,
  makePracticeId,
} from '@studio-attendance/shared';
import { UserError, type Ctx, type RawReservation, type ReaderInput } from './ports';

// ---------------------------------------------------------------- メンバー

export function memberName(ctx: Ctx, userId: string): string {
  return ctx.store.getMember(userId)?.name ?? '（不明）';
}

/** 未登録のLINEユーザーを一般メンバーとして登録する。名前はLINEのプロフィールから */
export function ensureMember(ctx: Ctx, userId: string, opts: { groupId?: string; name?: string } = {}): Member {
  const found = ctx.store.getMember(userId);
  if (found) return found;
  let name = opts.name ?? '';
  if (!name) {
    try {
      const prof = opts.groupId ? ctx.line.groupMemberProfile(opts.groupId, userId) : ctx.line.profile(userId);
      name = prof?.displayName ?? '';
    } catch (e) {
      ctx.log('profile error', e);
    }
  }
  // 書き込みは必ずロックの中で（同時に2回登録しないように。表の写しの目印も変わる）
  return ctx.withLock(() => {
    const again = ctx.store.getMember(userId);
    if (again) return again;
    const m: Member = { userId, name: name || 'メンバー', role: '一般', defaultGroups: [], groups: [] };
    ctx.store.saveMember(m);
    return m;
  });
}

const IN_GROUP_TTL = 6 * 60 * 60;
/** 覚え済みの目印。グループで発言があるたびにシートを読まないようにする */
export const inGroupKey = (groupId: string, userId: string) => `ingroup:${groupId}:${userId}`;

/** グループにいると分かった人を、そのグループのメンバーとして覚える。未登録なら一般メンバーとして登録する */
export function noteGroupMember(ctx: Ctx, groupId: string, userId: string): void {
  const mark = inGroupKey(groupId, userId);
  if (ctx.kv.get(mark)) return;
  if (!ctx.store.getMember(userId)?.groups.includes(groupId)) {
    if (!ctx.store.settings().groups.some((g) => g.id === groupId)) return;
    ctx.withLock(() => {
      // 複数人トーク（R で始まる）はグループのプロフィールAPIでは名前を取れないので、ふつうのプロフィールで取る
      const m = ensureMember(ctx, userId, groupId.startsWith('C') ? { groupId } : {});
      if (!m.groups.includes(groupId)) ctx.store.saveMember({ ...m, groups: [...m.groups, groupId] });
    });
  }
  ctx.kv.put(mark, '1', IN_GROUP_TTL);
}

/** グループを抜けた人を、そのグループのメンバーとふだんの送り先から外す */
export function forgetGroupMember(ctx: Ctx, groupId: string, userId: string): void {
  ctx.kv.remove(inGroupKey(groupId, userId));
  const cur = ctx.store.getMember(userId);
  if (!cur?.groups.includes(groupId) && !cur?.defaultGroups.includes(groupId)) return;
  ctx.withLock(() => {
    const m = ctx.store.getMember(userId);
    if (m && (m.groups.includes(groupId) || m.defaultGroups.includes(groupId))) {
      ctx.store.saveMember({
        ...m,
        groups: m.groups.filter((g) => g !== groupId),
        defaultGroups: m.defaultGroups.filter((g) => g !== groupId),
      });
    }
  });
}

/** グループの合言葉を新しく作り直す（複数人トークのメンバー退出時など、過去のカードURLを無効化する） */
export function rotateGroupKey(ctx: Ctx, groupId: string): void {
  ctx.withLock(() => {
    const s = ctx.store.settings();
    const g = s.groups.find((x) => x.id === groupId);
    if (!g) return;
    g.key = ctx.uuid();
    ctx.store.saveSettings(s);
  });
}

const LINE_SYNC_TTL = 5 * 60;
const lineSyncKey = (userId: string) => `linesync:${userId}`;
/** LINE API が失敗したあと、確かめ直しを待つ時間（起動やメッセージのたびに問い合わせを繰り返さない） */
const LINE_SYNC_RETRY_MS = 60 * 1000;
const lineSyncErrorKey = (userId: string) => `linesyncerr:${userId}`;

/**
 * Bot が参加している LINE グループ（C 始まり）のうち、まだ所属に無いグループでの実在籍を LINE API で確認して補完する。
 * Bot を招待した本人は join イベントに載らないため、ほかのグループに所属済みでも、あとから招待したグループを拾えるようにする。
 * 確かめたグループの並びを 5 分覚え、同じ並びのあいだは問い合わせない（グループが増えればすぐ確かめ直す）。
 * LINE API の一時的な例外時は確かめた印を置かず、1 分たてば確かめ直す（それまでは問い合わせない）。
 * Bot が抜けたグループは LINE API が 404（null）を返すので、例外にはならず印が置かれる。
 */
export function syncMemberGroupsFromLine(ctx: Ctx, m: Member): Member {
  if (m.userId === TEST_MEMBER_ID) return m;
  const unknown = ctx.store.settings().groups.filter((g) => g.id.startsWith('C') && !m.groups.includes(g.id));
  if (unknown.length === 0) return m;
  const checked = unknown.map((g) => g.id).join(',');
  if (ctx.kv.get(lineSyncKey(m.userId)) === checked) return m;
  const failedAt = Number(ctx.kv.get(lineSyncErrorKey(m.userId)));
  if (failedAt && ctx.now().getTime() - failedAt < LINE_SYNC_RETRY_MS) return m;
  const matched: string[] = [];
  let hadError = false;
  for (const g of unknown) {
    try {
      if (ctx.line.groupMemberProfile(g.id, m.userId)) matched.push(g.id);
    } catch (e) {
      hadError = true;
      ctx.log('syncMemberGroupsFromLine failed', g.id, m.userId, e);
    }
  }
  // 見つかったグループは所属に入るので、残りの並びを覚える
  if (hadError) ctx.kv.put(lineSyncErrorKey(m.userId), String(ctx.now().getTime()), LINE_SYNC_TTL);
  else ctx.kv.put(lineSyncKey(m.userId), unknown.filter((g) => !matched.includes(g.id)).map((g) => g.id).join(','), LINE_SYNC_TTL);
  if (matched.length === 0) return m;
  for (const gid of matched) noteGroupMember(ctx, gid, m.userId);
  return ctx.store.getMember(m.userId) ?? { ...m, groups: matched };
}

/** カードのリンクに付けるグループの合言葉。まだ無ければ作って設定に保存する。設定に無いグループなら null */
export function groupLink(ctx: Ctx, groupId: string): { id: string; key: string } | null {
  const found = ctx.store.settings().groups.find((g) => g.id === groupId);
  if (!found) return null;
  if (found.key) return { id: groupId, key: found.key };
  return ctx.withLock(() => {
    const s = ctx.store.settings();
    const g = s.groups.find((x) => x.id === groupId);
    if (!g) return null;
    if (!g.key) {
      g.key = ctx.uuid();
      ctx.store.saveSettings(s);
    }
    return { id: groupId, key: g.key };
  });
}

/**
 * 公開前からいるメンバーの所属グループを、今あるデータから埋める（一度だけ実行する）。
 * ふだんの送り先グループと、1つのグループにだけ流した練習に答えたときのグループを、今の所属に足す（何度実行しても同じ）。
 * 所属が増えた人数を返す
 */
export function backfillGroupMembers(ctx: Ctx): number {
  return ctx.withLock(() => {
    const known = new Set(ctx.store.settings().groups.map((g) => g.id));
    const practices = new Map(ctx.store.practices().map((p) => [p.id, p]));
    const att = ctx.store.attendance();
    let count = 0;
    for (const m of ctx.store.members()) {
      const found = new Set([...m.groups, ...m.defaultGroups.filter((g) => known.has(g))]);
      for (const a of att) {
        const p = a.participant === m.userId ? practices.get(a.practiceId) : undefined;
        if (p?.groups.length === 1 && known.has(p.groups[0])) found.add(p.groups[0]);
      }
      if (found.size > m.groups.length) {
        ctx.store.saveMember({ ...m, groups: [...found] });
        count++;
      }
    }
    return count;
  });
}

// ---------------------------------------------------------------- 下書き（確認カード）

const DRAFT_TTL = 6 * 60 * 60;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
/** 画像1枚あたりの base64 上限（約10.5MB バイナリ相当。Gemini インライン上限約20MBに収まる余裕値） */
const MAX_IMAGE_BASE64_LEN = 14 * 1024 * 1024;
/** ユーザーごとの読み取りレート制限（1分間に10回まで。ロックなしのベストエフォート抑止） */
const READ_RATE_WINDOW_SEC = 60;
const READ_RATE_LIMIT = 10;

/** スクショか文章から予約を読み取る。設定済みのスタジオ・部屋一覧だけを手がかりとして渡す */
export function readReservations(ctx: Ctx, input: ReaderInput, userId?: string): RawReservation[] {
  const images = input.images.map((img) => {
    const mime = typeof img?.mimeType === 'string' ? img.mimeType.split(';')[0].trim().toLowerCase() : '';
    if (!ALLOWED_IMAGE_MIMES.has(mime)) {
      throw new UserError('対応していない形式のスクショです');
    }
    if (typeof img.data !== 'string' || !img.data || img.data.length > MAX_IMAGE_BASE64_LEN) {
      throw new UserError('スクショの容量が大きすぎます。画質を下げて送り直すか、アプリから入力してください');
    }
    return { mimeType: mime, data: img.data };
  });
  if (userId) {
    // 厳密な上限ではなくスパム・課金乱用抑止のためのベストエフォート制限
    const rateKey = `readrate:${userId}:${Math.floor(ctx.now().getTime() / (READ_RATE_WINDOW_SEC * 1000))}`;
    const count = Number(ctx.kv.get(rateKey) ?? '0');
    if (count >= READ_RATE_LIMIT) {
      throw new UserError('短時間に読み取りが集中しています。少し時間をおいてお試しください');
    }
    ctx.kv.put(rateKey, String(count + 1), READ_RATE_WINDOW_SEC);
  }
  const settings = ctx.store.settings();
  // 他ユーザーが自由入力した過去予約の studio 名をプロンプトに混ぜない（間接プロンプトインジェクション防止）
  return ctx.reader.read({ ...input, images }, { today: toJstDate(ctx.now()), studios: settings.studios });
}

/**
 * 読み取った予約から下書きを作る。
 * 対象外の予約（今日より前・今日すでに終わった時間帯・登録済み）は除いて件数だけ数える。
 * 同じ部屋で続く予約は1件にまとめ（classifyReservations）、料金が読めなければ標準料金を入れる。
 */
export function buildDraft(ctx: Ctx, booker: Member, raws: RawReservation[]): Draft {
  const settings = ctx.store.settings();
  const today = toJstDate(ctx.now());
  const nowTime = toJstTime(ctx.now());
  const isPast = (r: Partial<Reservation>) => !!r.date && (r.date < today || (r.date === today && !!r.end && r.end <= nowTime));
  const complete: Reservation[] = [];
  const incomplete: Partial<Reservation>[] = [];
  let pastCount = 0;
  for (const raw of raws) {
    const n = normalizeReservation(raw);
    // スタジオ名・部屋名を一覧の正式な名前にそろえる（「わーくる横浜」「横浜 301」→ studio worcle 横浜 301）
    const r = n && canonicalizeStudio(settings.studios, n);
    const partial = r ? null : pickPartial(raw);
    if (r ? isPast(r) : isPast(partial!)) pastCount++;
    else if (r) complete.push(r);
    else incomplete.push(canonicalizePartial(settings.studios, partial!));
  }
  // 続いている予約をまとめ、閲覧可能な登録済みのものを除いてから、料金が読めなかったものに標準料金を入れる
  const classified = classifyFor(visiblePractices(ctx, booker), booker, complete);
  const items = classified.filter((i) => i.kind !== 'duplicate').map((i) => withDefaultFee(settings, i));
  return {
    id: ctx.uuid(),
    booker: booker.userId,
    items,
    incomplete,
    pastCount,
    duplicateCount: classified.length - items.length,
    groups: defaultGroupsFor(booker, settings.groups.map((g) => g.id)),
    createdAt: ctx.now().toISOString(),
  };
}

/** そのメンバーから見える予約情報だけに絞る（他グループの予約の存在推測を防ぐ） */
export function visiblePractices(ctx: Ctx, me: Member): Practice[] {
  const att = ctx.store.attendance();
  return ctx.store.practices().filter((p) => {
    const inv = att.some((a) => a.practiceId === p.id && (a.participant === me.userId || a.addedBy === me.userId));
    return canSeePractice(me, p, inv);
  });
}

/** 予約を分類する。延長するのは登録する人が予約した練習（管理者ならどの練習も）だけ */
export function classifyFor(practices: Practice[], me: Member, reservations: Reservation[]): DraftItem[] {
  return classifyReservations(practices, reservations, (p) => canExtendPractice(me, p));
}

/** 料金を読み取れなかった予約に標準料金を入れる。まとめる前の予約（parts）にも入れ、分け直しても空にならないようにする */
export function withDefaultFee<T extends { reservation: Reservation; parts?: Reservation[] }>(settings: Settings, item: T): T {
  const fill = (r: Reservation): Reservation => ({ ...r, fee: r.fee ?? (defaultFee(settings, r) || null) });
  const parts = item.parts?.map(fill);
  // まとめた予約の料金は、まとめる前の料金の合計にそろえる
  const fee = parts && parts.every((p) => p.fee != null) ? parts.reduce((n, p) => n + p.fee!, 0) : fill(item.reservation).fee;
  return { ...item, reservation: { ...item.reservation, fee }, ...(parts ? { parts } : {}) };
}

/** ふだんの送り先。未設定で、本人が送れるグループが1つしかなければ、そのグループにする */
export function defaultGroupsFor(m: Member, groupIds: string[]): string[] {
  const mine = m.defaultGroups.filter((g) => groupIds.includes(g));
  if (mine.length > 0) return mine;
  const allowed = isAdmin(m) ? groupIds : groupIds.filter((g) => m.groups.includes(g));
  return allowed.length === 1 ? allowed : [];
}

/** 読み取れなかった項目がある予約も、スタジオ名・部屋名だけは正式な名前にそろえる */
function canonicalizePartial(studios: Settings['studios'], p: Partial<Reservation>): Partial<Reservation> {
  if (!p.studio) return p;
  const c = canonicalizeStudio(studios, { date: '', start: '', end: '', fee: null, room: '', ...p, studio: p.studio });
  return { ...p, studio: c.studio, ...(p.room ? { room: c.room } : {}) };
}

function pickPartial(raw: RawReservation): Partial<Reservation> {
  const out: Partial<Reservation> = {};
  for (const k of ['date', 'start', 'end', 'studio', 'room'] as const) {
    if (typeof raw[k] === 'string' && raw[k]) out[k] = raw[k] as string;
  }
  if (typeof raw.fee === 'number') out.fee = raw.fee;
  return out;
}

export function saveDraft(ctx: Ctx, d: Draft): void {
  ctx.kv.put(`draft:${d.id}`, JSON.stringify(d), DRAFT_TTL);
}

export function loadDraft(ctx: Ctx, id: string): Draft | null {
  const s = ctx.kv.get(`draft:${id}`);
  return s ? (JSON.parse(s) as Draft) : null;
}

export function removeDraft(ctx: Ctx, id: string): void {
  ctx.kv.remove(`draft:${id}`);
}

// ---------------------------------------------------------------- 登録と募集

/**
 * 練習を登録する。送り先グループを指定したときだけ、新しく登録した練習の募集をそのグループに流す。
 * 同じ練習IDは登録済みとして飛ばし、直後に続く予約は既存の練習の延長として更新する（募集は出さない）。
 */
/** 1回の一括登録で受け付ける予約情報の上限件数 */
const MAX_CREATE_PRACTICES = 30;

export function createPractices(ctx: Ctx, booker: Member, inputs: NewPracticeInput[], groups: string[]): CreateResult {
  if (!canRegister(booker)) throw new UserError('グループに所属すると予約情報を登録できます');
  if (inputs.length > MAX_CREATE_PRACTICES) throw new UserError(`一度に登録できる予約情報は${MAX_CREATE_PRACTICES}件までです`);
  const settings = ctx.store.settings();
  const canSendTo = (g: string) =>
    isAdmin(booker) || booker.userId === TEST_MEMBER_ID || booker.groups.includes(g) || booker.defaultGroups.includes(g);
  const known = (gs: string[]) => {
    const uniq = [...new Set(gs)].filter((g) => settings.groups.some((s) => s.id === g));
    if (uniq.some((g) => !canSendTo(g))) throw new UserError('所属しているグループにだけ送れます');
    return uniq;
  };
  const validGroups = known(groups);
  // 予約ごとに募集先を選んだときは、そちらを使う
  const groupsOf = (input: NewPracticeInput) => (Array.isArray(input.groups) ? known(input.groups) : validGroups);
  const result: CreateResult = { created: [], extended: [], skipped: [] };
  const created: Practice[] = [];

  const normalized = inputs.map((input) => {
    const raw = normalizeReservation(input);
    if (!raw) throw new UserError(`入力が足りない予約情報があります（${input.date || '日付なし'}）`);
    const r = { ...raw, studio: raw.studio.slice(0, 100), room: raw.room.slice(0, 50) };
    return { input, r: { ...r, fee: r.fee ?? defaultFee(settings, r) } };
  });
  // 確認画面の分類（classifyReservations は日時順に見る）と同じ結果になるよう、日時順に並べてから1件ずつ分類する
  normalized.sort((a, b) => (a.r.date + a.r.start).localeCompare(b.r.date + b.r.start));

  ctx.withLock(() => {
    const practices = ctx.store.practices();
    // この登録で作る練習のID
    const batch = new Set<string>();
    const sameGroups = (a: string[], b: string[]) => a.length === b.length && a.every((g) => b.includes(g));
    // 先に全件を分類し、送り先がないまま一部だけ登録されることを防ぐ
    const plan = normalized.map(({ input, r }) => {
      let [item] = classifyFor(practices, booker, [r]);
      if (item.kind === 'extension') {
        const target = practices.find((p) => p.id === item.targetId)!;
        const mine = groupsOf(input);
        // 同じ登録内で続く予約（19-21時と21-22時など）は1つの練習にまとめる。ただし募集先が違えば別の練習にする。
        // 既存の練習に続く予約も、予約ごとに選んだ募集先がその練習にまだ送っていないグループなら、延長にせず別の練習として募集する
        const separate = batch.has(item.targetId!)
          ? !sameGroups(target.groups, mine)
          : Array.isArray(input.groups) && mine.some((g) => !target.groups.includes(g));
        if (separate) item = { reservation: item.reservation, kind: 'new' };
      }
      if (item.kind === 'new') {
        // 続く予約を延長として扱えるよう、仮に積んでおく
        const d = draftPractice(ctx, booker, r, input, groupsOf(input));
        practices.push(d);
        batch.add(d.id);
      } else if (item.kind === 'extension') {
        // その場で終了を伸ばし、さらに続く予約（3件目など）も同じ練習の延長と判定できるようにする
        const target = practices.find((p) => p.id === item.targetId)!;
        target.end = r.end;
        target.fee += r.fee;
      }
      return { input, r, item };
    });
    // 1件でも誤りがあれば、何も登録しない
    for (const p of practices.filter((x) => batch.has(x.id))) {
      const wrong = practiceNumberError(p) ?? timingError(p) ?? (p.remindAt && practiceRemindAt(p) <= ctx.now() ? REMIND_PAST : null);
      if (wrong) throw new UserError(`${wrong}（${labelDate(p.date)}）`);
    }
    for (const { r, item } of plan) {
      if (item.kind === 'duplicate') {
        result.skipped.push(item.targetId!);
      } else if (item.kind === 'extension') {
        // この登録で作る練習の延長は、作るときに一緒に保存する
        if (!batch.has(item.targetId!) && !result.extended.includes(item.targetId!)) {
          ctx.store.savePractice(practices.find((p) => p.id === item.targetId)!);
          result.extended.push(item.targetId!);
        }
      } else {
        // 同じIDの中止した練習が残っていても、この登録で積んだ方（後ろ）を使う
        created.push([...practices].reverse().find((p) => p.id === makePracticeId(r))!);
      }
    }
    for (const p of created) {
      ctx.store.savePractice(p, booker.name);
      // 登録した人は自動で「行く」にする
      ctx.store.saveAttendance({
        practiceId: p.id,
        participant: booker.userId,
        name: booker.name,
        kind: 'メンバー',
        via: 'アプリ',
        addedBy: booker.userId,
        answer: '行く',
        updatedAt: ctx.now().toISOString(),
      });
      result.created.push(p.id);
    }
  });

  if (created.length > 0) {
    // グループごとに、そのグループを募集先にした練習だけをまとめて送る
    const sorted = sortPractices(created);
    // 送る順は設定シートのグループの順
    const targets = settings.groups.map((g) => g.id).filter((g) => sorted.some((p) => p.groups.includes(g)));
    result.recruited = targets.filter((g) => sendRecruit(ctx, sorted.filter((p) => p.groups.includes(g)), [g], booker.name).length > 0);
    // 送れなかったグループは練習の送り先から外す（その人たちに見えてしまわないように。アプリの「募集」から送り直せる）
    const failed = targets.filter((g) => !result.recruited!.includes(g));
    if (failed.length) {
      result.notRecruited = failed;
      ctx.withLock(() => {
        for (const p of created) {
          const cur = ctx.store.getPractice(p.id);
          if (cur && cur.groups.some((g) => failed.includes(g))) ctx.store.savePractice({ ...cur, groups: cur.groups.filter((g) => !failed.includes(g)) });
        }
      });
    }
  }
  return result;
}

/** 練習の募集をグループに流す（1グループにつき1メッセージ）。送れたグループを返す。lead はカードの前に送る文 */
export function sendRecruit(ctx: Ctx, practices: Practice[], groups: string[], bookerName: string | ((p: Practice) => string), lead?: string): string[] {
  if (practices.length === 0 || groups.length === 0) return [];
  const items = practices.map((practice) => ({ practice, bookerName: typeof bookerName === 'function' ? bookerName(practice) : bookerName }));
  const sent: string[] = [];
  for (const g of groups) {
    try {
      // カードのリンクに送り先のグループと合言葉を入れるので、グループごとに作る
      const messages: LineMessage[] = [
        ...(lead ? [{ type: 'text' as const, text: lead }] : []),
        ...recruitMessages(items, ctx.config.appUrl, groupLink(ctx, g) ?? undefined),
      ];
      // 1回に送れるのは5通まで。練習が多くてカードが増えたときは分けて送る
      for (let i = 0; i < messages.length; i += 5) {
        try {
          ctx.line.push(g, messages.slice(i, i + 5));
        } catch (e) {
          // 先の分がもう届いているときは、送ったことにする（送り直すと二重に流れるので）
          if (i === 0) throw e;
          ctx.log('recruit push partly failed', g, `${i}/${messages.length}通まで送信`, e);
          break;
        }
      }
      sent.push(g);
    } catch (e) {
      ctx.log('recruit push failed', g, e);
    }
  }
  return sent;
}

/**
 * 選んだ予約情報を、選んだグループにまとめて募集を送る。送り先は、本人が入っているグループ（Bot も入っているもの）から選ぶ。
 * グループごとに、選んだ予約情報を1枚（多いときだけ複数枚）のカードにして送り、まだ募集していなかったグループは募集済にする。
 * 送ったグループ名を返す。1件でも送れない予約情報や送れないグループが混じっていたら、何も送らずに理由を UserError で返す
 */
export function remindRecruitMany(ctx: Ctx, userId: string, practiceIds: string[], groupIds: string[]): string[] {
  const ids = [...new Set(practiceIds)];
  if (ids.length === 0) throw new UserError('募集を送る予約情報を選んでください。');
  const me = ctx.store.getMember(userId);
  const today = toJstDate(ctx.now());
  const known = ctx.store.settings().groups;
  const practices: Practice[] = [];
  for (const id of ids) {
    const p = ctx.store.getPractice(id);
    if (!p) throw new UserError('削除された予約情報が含まれています。選び直してください。');
    if (!canEditPractice(me, p)) throw new UserError('予約者か管理者の予約情報だけ、募集を送れます。');
    if (!isActive(p) || p.date < today) throw new UserError('終了した予約情報には募集を送れません。');
    if (p.status === '満員') throw new UserError('満員の予約情報には募集を送れません。');
    practices.push(p);
  }
  // 送り先は、Bot が入っていて、本人も入っているグループ（選んだ予約情報がすでに募集済のグループも可）
  const targets = [...new Set(groupIds ?? [])];
  if (targets.length === 0) throw new UserError('募集を送るグループを選んでください。');
  for (const g of targets) {
    if (!known.some((k) => k.id === g)) throw new UserError('このグループには今は送れません（Bot がグループにいません）。');
    if (!practices.every((p) => canRemindTo(ctx, me, p, g))) throw new UserError('あなたが入っているグループにだけ送れます。');
  }
  const byGroup = new Map<string, Practice[]>(targets.map((g) => [g, practices]));
  // 続けて押しても二重に流さない（1件ずつの「再募集」と同じ印を使う）
  const keys = [...byGroup].flatMap(([g, ps]) => ps.map((p) => remindKey(p.id, g)));
  let recent = '';
  const fresh = ctx.withLock(() => {
    for (const [g, ps] of byGroup) {
      const hit = ps.find((p) => ctx.kv.get(remindKey(p.id, g)));
      if (hit) {
        recent = `${labelDate(hit.date)}の予約情報を${known.find((k) => k.id === g)?.name ?? g}に`;
        return false;
      }
    }
    for (const k of keys) ctx.kv.put(k, '1', REMIND_GAP);
    return true;
  });
  if (!fresh) throw new UserError(`${recent}少し前に募集を送りました。続けて送るときは10分ほどあけてください。`);
  // 1件だけのときは、今の人数も添える
  const only = practices.length === 1 ? practices[0] : null;
  const lead = only
    ? `まだ参加者を募集しています。参加は現在${goingList(ctx.store.attendance(only.id), only.id).length}人です（最低人数${only.min ?? ctx.store.settings().minDefault}人）。`
    : 'まだ参加者を募集しています。';
  const sent: string[] = [];
  try {
    for (const [g, ps] of byGroup) {
      // 「まだ募集しています」の一文は、すでに募集済のグループにだけ付ける（初めて送るグループには、募集カードだけ）
      const again = ps.every((p) => p.groups.includes(g));
      if (sendRecruit(ctx, ps, [g], (p) => memberName(ctx, p.booker), again ? lead : undefined).length > 0) sent.push(g);
    }
  } finally {
    // 送れなかったグループの分は、すぐ押し直せるようにする
    for (const [g, ps] of byGroup) if (!sent.includes(g)) for (const p of ps) ctx.kv.remove(remindKey(p.id, g));
  }
  if (sent.length === 0) throw new UserError('募集を送れませんでした。時間をおいてもう一度お試しください。');
  // まだ募集していなかったグループは、募集済にする
  ctx.withLock(() => {
    for (const p of practices) {
      const cur = ctx.store.getPractice(p.id);
      if (cur) ctx.store.savePractice({ ...cur, groups: [...new Set([...cur.groups, ...sent])] });
    }
  });
  return sent.map((g) => known.find((k) => k.id === g)?.name ?? g);
}

/** 予約情報が削除されたことを募集済グループに知らせる */
export function sendPracticeCancellation(ctx: Ctx, practice: Practice, groups: string[], bookerName?: string): string[] {
  if (groups.length === 0) return [];
  const msg = practiceCancellationMessage(practice, bookerName);
  const sent: string[] = [];
  for (const g of groups) {
    try {
      ctx.line.push(g, [msg]);
      sent.push(g);
    } catch (e) {
      ctx.log('practice cancellation push failed', g, e);
    }
  }
  return sent;
}

function draftPractice(ctx: Ctx, booker: Member, r: Reservation & { fee: number }, input: NewPracticeInput, groups: string[]): Practice {
  return {
    id: makePracticeId(r),
    date: r.date,
    start: r.start,
    end: r.end,
    studio: r.studio,
    room: r.room,
    fee: r.fee,
    booker: booker.userId,
    max: positiveOrNull(input.max),
    min: positiveOrNull(input.min),
    memo: (input.memo ?? '').trim().slice(0, 1000),
    status: '募集中',
    groups,
    joinKey: ctx.uuid(),
    feeOverride: null,
    warned: false,
    reminded: false,
    cancelAt: input.cancelAt || null,
    remindAt: input.remindAt || null,
    createdAt: ctx.now().toISOString(),
  };
}

const positiveOrNull = (n: unknown): number | null => {
  const v = typeof n === 'string' ? Number(n) : n;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
};

export function upcoming(ctx: Ctx, groupId?: string): Practice[] {
  const today = toJstDate(ctx.now());
  return sortPractices(
    ctx.store.practices().filter((p) => isActive(p) && p.date >= today && (!groupId || p.groups.includes(groupId))),
  );
}

// ---------------------------------------------------------------- 出欠

export interface Respondent {
  participant: string;
  name: string;
  kind: AttendeeKind;
  via: Via;
  addedBy: string;
}

/** 出欠を記録する。受け付けられないときは理由を返す */
export function recordAnswer(ctx: Ctx, practiceId: string, who: Respondent, answer: Answer): { ok: true } | { ok: false; reason: string } {
  return ctx.withLock(() => {
    const p = ctx.store.getPractice(practiceId);
    if (!p) return { ok: false as const, reason: '予約情報が見つかりません' };
    if (p.status === '中止') return { ok: false as const, reason: '中止になりました' };
    if (p.status === '終了' || p.date < toJstDate(ctx.now())) return { ok: false as const, reason: 'この予約情報は終了しました' };
    const att = ctx.store.attendance(p.id);
    const existing = att.find((a) => a.participant === who.participant);
    const going = goingList(att, p.id).length;
    if (answer === '行く' && existing?.answer !== '行く' && p.max != null && p.max > 0 && going >= p.max) {
      return { ok: false as const, reason: '満員です' };
    }
    const prevAnswer = existing ? (existing.answer !== answer ? existing.answer : existing.prevAnswer) : undefined;
    ctx.store.saveAttendance({
      practiceId: p.id,
      participant: who.participant,
      name: who.name,
      kind: who.kind,
      via: existing?.via ?? who.via,
      addedBy: existing?.addedBy ?? who.addedBy,
      answer,
      ...(prevAnswer ? { prevAnswer } : {}),
      updatedAt: ctx.now().toISOString(),
    });
    refreshStatus(ctx, p);
    return { ok: true as const };
  });
}

export function refreshStatus(ctx: Ctx, p: Practice): void {
  const going = goingList(ctx.store.attendance(p.id), p.id).length;
  const status = nextStatus(p, going);
  if (status !== p.status) ctx.store.savePractice({ ...p, status });
}

/**
 * 募集の送り先に選べるか（まとめて・個別の「募集を送る」、お知らせの「再募集」）。
 * 本人が入っているグループ（Bot も入っているもの）。管理者はどのグループにも送れる。すでに募集済のグループと、本人のふだんの送り先は、入っているグループとして記録されていなくても選べる
 */
export function canRemindTo(_ctx: Ctx, me: Member | null, p: Pick<Practice, 'groups'>, groupId: string): boolean {
  // 管理者（および管理者が切り替えた確認用アカウント）は Bot が入っているグループならどこにでも送れる
  if (isAdmin(me) || me?.userId === TEST_MEMBER_ID) return true;
  if (!me) return false;
  return me.groups.includes(groupId) || p.groups.includes(groupId) || me.defaultGroups.includes(groupId);
}

/** カードに並べる再募集のボタンの数（多いとカードが長くなるので、募集済のグループを先に並べて切る） */
const MAX_REMIND_BUTTONS = 6;

/**
 * キャンセル期限前のお知らせで「再募集」を出すグループ。募集済のグループを先に、続けて予約者が入っているグループ（Bot も入っているもの）。
 * 入っているグループが分からない予約者は、ふだんの送り先
 */
export function remindGroups(ctx: Ctx, p: Practice, allGroups?: Group[]): Group[] {
  const groups = allGroups ?? ctx.store.settings().groups;
  const booker = ctx.store.getMember(p.booker);
  const sent = groups.filter((g) => p.groups.includes(g.id));
  const mine = groups.filter((g) => !p.groups.includes(g.id) && (booker?.groups ?? []).includes(g.id));
  const all = [...sent, ...mine];
  if (all.length > 0) return all.slice(0, MAX_REMIND_BUTTONS);
  if (!booker) return [];
  const ids = defaultGroupsFor(booker, groups.map((g) => g.id));
  return groups.filter((g) => ids.includes(g.id));
}

/** 続けて押しても二重に流さないよう、同じグループへの再募集はこの時間あける */
const REMIND_GAP = 10 * 60;
export const remindKey = (practiceId: string, groupId: string) => `remind:${practiceId}:${groupId}`;

/**
 * お知らせの「再募集」。募集済でも、そのグループに募集カードをもう一度送る。
 * 送れたらグループ名を返す。送れないときは理由を UserError で返す
 */
export function remindRecruit(ctx: Ctx, userId: string, practiceId: string, groupId: string): string {
  const p = ctx.store.getPractice(practiceId);
  if (!p) throw new UserError('この予約情報は削除されています。');
  if (!canEditPractice(ctx.store.getMember(userId), p)) throw new UserError('この予約情報の予約者か管理者だけが募集を送れます。');
  if (!isActive(p) || p.date < toJstDate(ctx.now())) throw new UserError('終了した予約情報には募集を送れません。');
  if (p.status === '満員') throw new UserError('満員なので、募集は送れません。');
  const group = ctx.store.settings().groups.find((g) => g.id === groupId);
  if (!group) throw new UserError('このグループには今は送れません（Bot がグループにいません）。');
  if (!canRemindTo(ctx, ctx.store.getMember(userId), p, groupId)) throw new UserError('あなたが入っているグループにだけ送れます。');
  const key = remindKey(p.id, group.id);
  const fresh = ctx.withLock(() => {
    if (ctx.kv.get(key)) return false;
    ctx.kv.put(key, '1', REMIND_GAP);
    return true;
  });
  if (!fresh) throw new UserError(`${group.name}には少し前に募集を送りました。続けて送るときは10分ほどあけてください。`);
  let sent;
  try {
    const going = goingList(ctx.store.attendance(p.id), p.id).length;
    const min = p.min ?? ctx.store.settings().minDefault;
    const lead = `まだ参加者を募集しています。参加は現在${going}人です（最低人数${min}人）。`;
    sent = sendRecruit(ctx, [p], [group.id], ctx.store.getMember(p.booker)?.name ?? '（不明）', lead).length > 0;
  } catch (e) {
    // 送る前に失敗したときも、すぐ押し直せるようにする
    ctx.kv.remove(key);
    throw e;
  }
  if (!sent) {
    ctx.kv.remove(key);
    throw new UserError('募集を送れませんでした。時間をおいてもう一度お試しください。');
  }
  // ふだんの送り先に初めて送ったときは、募集済にする
  if (!p.groups.includes(group.id)) {
    ctx.withLock(() => {
      const cur = ctx.store.getPractice(p.id);
      if (cur && !cur.groups.includes(group.id)) ctx.store.savePractice({ ...cur, groups: [...cur.groups, group.id] });
    });
  }
  return group.name;
}
