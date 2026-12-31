import { useEffect, useRef, useState } from 'preact/hooks';
import { durationLabel, endAfterStart, practiceCancelDeadline, roomInfo, yen, type Answer, type AttendeeView, type PracticePatch, type PracticeView } from '@studio-attendance/shared';
import { api } from '../api';
import { CancelAtField, RemindAtField } from '../components/Timing';
import { NumberField } from '../components/NumberField';
import { NUMBER_RULES, parseNumber } from '@studio-attendance/shared';
import { numberErrorMessage, practiceNumberErrors } from '../components/numberLogic';
import { TimeField } from '../components/Pick';
import { RoomSelect } from '../components/StudioRoom';
import { openCalendar, prefersIcs, shareLink } from '../liff';
import { Avatar, DeleteConfirmDialog, FRESH_MS, Icon, Pass, RsvpButtons, Spinner, Syncing, TopBar, go, shareData, useApp, useRunner } from '../ui';
import { applyOptimisticAnswer } from './List';
import { canSendRecruit, resolveRecruitGroups, sendConfirmMessage, sendResultToast, unsentGroupNames } from './recruitLogic';
import { getMinShortage } from './scheduleLogic';

/**
 * 一覧にある内容ですぐ表示し、最新の内容は裏で取り直す（取り直している間もボタンは押せる）。
 * 一覧を取ったばかり（FRESH_MS 以内）なら取り直さない。取り直した・操作した結果は一覧に入れ、画面は一覧に合わせる
 * （一覧に無い練習だけ手元の内容を出す）。回答を送っている途中は、取り直した結果で押した回答を戻さない
 */
export function usePractice(id: string) {
  const { toast, practices, practicesAt, updatePractice } = useApp();
  const inList = practices?.find((x) => x.practice.id === id) ?? null;
  const fresh = () => inList != null && practicesAt > 0 && Date.now() - practicesAt < FRESH_MS;
  // 取り直した・操作した結果。一覧に無い練習のときだけ使う
  const [own, setV] = useState<PracticeView | null>(null);
  const v = inList ?? own;
  const latest = useRef(inList);
  latest.current = inList;
  const [loading, setLoading] = useState(() => !fresh());
  const [run, busy] = useRunner();

  useEffect(() => {
    setV(null);
    if (fresh()) return setLoading(false);
    setLoading(true);
    api('getPractice', { id })
      .then((r) => {
        setV(r);
        updatePractice(r);
      })
      .catch((e) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setLoading(false));
  }, [id]);

  const update = async (fn: () => Promise<PracticeView>, done?: string) => {
    const r = await run(fn, done);
    if (r) {
      setV(r);
      updatePractice(r); // 一覧にもすぐ反映する
    }
    return r;
  };
  return { v, inList, loading, run, busy, update, setV };
}

/** 練習のパス。日時・場所・金額・人数 */
export function PracticePass({ v }: { v: PracticeView }) {
  const { me } = useApp();
  const p = v.practice;
  const deadline = practiceCancelDeadline(p, me?.settings?.cancelRules ?? []);
  const shortage = getMinShortage(v, me?.settings);
  return (
    <Pass
      date={p.date}
      time={`${p.start}–${p.end}`}
      duration={durationLabel(p.start, p.end)}
      status={p.status}
      fields={[
        { label: 'スタジオ', value: p.studio, wide: !p.room },
        ...(p.room ? [{ label: '部屋', value: p.room, note: roomInfo(me.settings.studios, p.studio, p.room) }] : []),
        {
          label: 'スタジオ代',
          value: (
            <>
              {yen(p.fee)}
              {v.perPerson != null && <small class="of">（1人 {yen(v.perPerson)}）</small>}
            </>
          ),
          note: p.feeOverride ? '調整済み' : null,
        },
        { label: '参加人数', value: <>{v.goingCount}{p.max ? <small class="of"> / {p.max}</small> : null}人</>, note: shortage > 0 ? <span class="min-short">最低人数まであと{shortage}人</span> : p.min ? `最低人数 ${p.min}人` : null },
        { label: '予約者', value: v.bookerName, wide: !deadline },
        ...(deadline
          ? [
              {
                label: 'キャンセル期限',
                value: (
                  <span class={`deadline-text${deadline.isSoon ? ' is-soon' : ''}${deadline.isPast ? ' is-past' : ''}`}>
                    {deadline.isPast ? 'キャンセル期限超過' : deadline.formatted}
                  </span>
                ),
              },
            ]
          : []),
        ...(p.memo ? [{ label: 'メモ', value: p.memo, wide: true }] : []),
      ]}
    />
  );
}

/**
 * 統合された予約情報詳細画面（`/p/:id` および旧 `/recruit/:id`）。
 * どの画面から開いても、その場で ○△✕ の回答変更・カレンダー追加・参加者確認が可能。
 * 予約者・管理者（canEdit）には同一画面内にゲスト追加・参加リンク・募集送信・編集・削除を表示する。
 */
export function DetailPage({ id, focus }: { id: string; focus: 'calendar' | null }) {
  const { v, loading, busy, update, run, setV } = usePractice(id);
  const { me, toast, updatePractice, touchPractice, untouchPractice, deletePractice } = useApp();
  const calRef = useRef<HTMLDivElement>(null);
  const [answering, setAnswering] = useState(false);
  const going = v ? v.myAnswer === '行く' && v.practice.status !== '中止' : false;

  useEffect(() => {
    if (v && focus === 'calendar') calRef.current?.scrollIntoView({ behavior: 'smooth', block: going ? 'nearest' : 'start' });
  }, [v != null, focus, going]);

  if (!v) return <><TopBar back />{loading ? <Spinner /> : <div class="empty">予約情報が見つかりません</div>}</>;

  const handleAnswer = async (next: Answer | null) => {
    if (answering) return;
    setAnswering(true);
    touchPractice(id);
    const optimistic = applyOptimisticAnswer(v, next);
    setV(optimistic);
    updatePractice(optimistic);
    try {
      const updated =
        next == null
          ? await api('removeAttendance', { id, participant: me.member.userId })
          : await api('rsvp', { id, answer: next });
      setV(updated);
      updatePractice(updated);
      toast(next == null ? '回答を取り消しました' : '回答を記録しました');
    } catch (e) {
      untouchPractice?.(id);
      setV(v);
      updatePractice(v, { revert: true });
      toast(e instanceof Error ? e.message : '保存に失敗しました', true);
    } finally {
      setAnswering(false);
    }
  };

  const removeAttendee = (a: AttendeeView) => update(() => api('removeAttendance', { id, participant: a.participant }), '削除しました');
  const isBooker = v.practice.booker === me.member.userId;
  const calendar = (
    <div class="detail-extra" key="calendar">
      <div class="sec-head" ref={calRef}>
        カレンダーに追加
      </div>
      <CalendarButtons v={v} highlight={going && !isBooker} />
    </div>
  );

  return (
    <>
      <TopBar back>
        {loading && <Syncing />}
        {isBooker && v.joinUrl && (
          <button
            class="icon-btn"
            aria-label="参加リンクを共有"
            onClick={async () => {
              if ((await shareLink(shareData(v, v.joinUrl!))) === 'copied') toast('参加リンクをコピーしました');
            }}
          >
            <Icon name="share" size={20} />
          </button>
        )}
      </TopBar>

      <div class="detail-layout">
        <div class="detail-primary">
          <PracticePass v={v} />

          <section class="detail-rsvp">
            <div class="detail-rsvp-row">
              <span class="detail-rsvp-label">あなたの回答</span>
              <div class="detail-rsvp-controls">
                <RsvpButtons
                  labels
                  value={v.myAnswer}
                  status={v.practice.status}
                  busy={answering}
                  onAnswer={(a) => handleAnswer(a)}
                  onClear={() => handleAnswer(null)}
                  onBlocked={(reason) => reason === 'full' && toast('満員のため「行く」は選べません', true)}
                />
              </div>
            </div>
          </section>
        </div>

        {/* 行くと答えたら、カレンダーに追加を回答のすぐ下に出す */}
        {going && calendar}

        <div class="detail-side" key="side">
          <Attendees v={v} onRemove={removeAttendee} />

          {isBooker && (
            <>
              <section class="guest-add">
                <GuestForm onAdd={(name) => update(() => api('addGuest', { id, name }), `${name}さんを追加しました`)} busy={busy} />
              </section>

              {v.joinUrl && <JoinLink v={v} />}

              {(v.practice.status === '募集中' || v.practice.status === '満員') && (
                <RecruitForm
                  v={v}
                  busy={busy}
                  onRemind={async (groups) => {
                    const sent = await run(() => api('remindPractices', { ids: [id], groups }));
                    if (sent) await update(() => api('getPractice', { id }));
                    return sent;
                  }}
                />
              )}

              <EditForm
                v={v}
                busy={busy}
                onSave={(patch) => update(() => api('updatePractice', { id, patch }), '保存しました')}
                onDelete={async (notifyGroups) => {
                  if (history.length > 1) history.back();
                  else go('/recruit');
                  await deletePractice(v, { notifyGroups });
                }}
              />
            </>
          )}
        </div>

        {!going && calendar}
      </div>
    </>
  );
}

/** カレンダーに追加。iPhone・Mac なら iPhone のカレンダーを、それ以外なら Google を大きく出す */
export function CalendarButtons({ v, highlight }: { v: PracticeView; highlight: boolean }) {
  const ics = { label: 'iPhone', open: () => openCalendar(v.icsUrl, 'ics') };
  const google = { label: 'Google', open: () => openCalendar(v.googleCalendarUrl, 'google') };
  const [first, second] = prefersIcs() ? [ics, google] : [google, ics];
  return (
    <div class="grid2">
      <button class={`btn${highlight ? ' primary' : ''}`} onClick={first.open}>
        <Icon name="calendar" size={18} />
        {first.label}
      </button>
      <button class="btn" onClick={second.open}>
        {second.label}
      </button>
    </div>
  );
}

/** 参加メンバーの一覧。行く・保留・行かないの順に名前を出す。自分が足したゲスト（予約者と管理者はすべてのゲスト）は取り消せる */
export function Attendees({ v, onRemove }: { v: PracticeView; onRemove: (a: AttendeeView) => void }) {
  const groups = [
    { key: 'going' as const, mark: '○', label: '行く', people: v.going },
    { key: 'maybe' as const, mark: '△', label: '未定', people: v.maybe },
    { key: 'notGoing' as const, mark: '✕', label: '行かない', people: v.notGoing },
  ];
  const total = v.going.length + v.maybe.length + v.notGoing.length;

  return (
    <div class="attendees-section">
      <div class="sec-head">
        参加者 <span class="n">{total}</span>
      </div>
      {groups.map(({ key, mark, label, people }) =>
        people.length === 0 ? null : (
          <div key={key} class={`attendee-group status-${key}`}>
            <div class="attendee-head">
              <span class="attendee-mark" aria-hidden="true">
                {mark}
              </span>
              <span>{label}</span>
              <span class="n">{people.length}</span>
            </div>
            <div class={`people${key === 'notGoing' ? ' dim' : ''}`}>
              {people.map((a) => (
                <span class="person" key={a.participant}>
                  <Avatar name={a.name} guest={a.kind === 'ゲスト'} />
                  <span>{a.name}</span>
                  {a.kind === 'ゲスト' && a.canRemove && (
                    <button class="x" aria-label={`${a.name}さんを削除`} onClick={() => confirm(`${a.name}さんを削除しますか？`) && onRemove(a)}>
                      <Icon name="x" size={14} />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        ),
      )}
      {total === 0 && <p class="note">まだ誰も回答していません</p>}
    </div>
  );
}

/** ゲストの追加。めったに使わないので、ふだんは小さなボタンだけ。押すと名前の入力欄と×が出る */
function GuestForm({ onAdd, busy }: { onAdd: (name: string) => Promise<unknown>; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const close = () => {
    setName('');
    setOpen(false);
  };
  if (!open) {
    return (
      <button type="button" class="btn plain small" onClick={() => setOpen(true)}>
        <Icon name="plus" size={16} />
        ゲストを追加
      </button>
    );
  }
  return (
    <form
      class="inline-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (name.trim() && (await onAdd(name.trim()))) {
          setName('');
          setOpen(false);
        }
      }}
    >
      <input
        type="text"
        placeholder="ゲストの名前"
        aria-label="ゲストの名前"
        value={name}
        autoFocus
        onInput={(e) => setName(e.currentTarget.value)}
        onBlur={() => !name.trim() && close()}
        onKeyDown={(e) => e.key === 'Escape' && close()}
        maxLength={30}
      />
      <button type="button" class="icon-btn" aria-label="ゲストの追加をやめる" onClick={close}>
        <Icon name="x" />
      </button>
      <button class="round-btn" aria-label="ゲストを追加" disabled={busy || !name.trim()}>
        <Icon name="plus" />
      </button>
    </form>
  );
}

/** グループへの募集送信 */
function RecruitForm({ v, onRemind, busy }: { v: PracticeView; onRemind: (groups: string[]) => Promise<string[] | undefined>; busy: boolean }) {
  const { me, toast } = useApp();
  const { unrecruited, sent } = resolveRecruitGroups(me.groups, me.member.groups, v.practice.groups);
  const groups = [...sent, ...unrecruited];
  const sentIds = new Set(sent.map((g) => g.id));
  const [picked, setPicked] = useState<string[]>(() => sent.map((g) => g.id));
  const [confirming, setConfirming] = useState(false);
  const chosen = groups.filter((g) => picked.includes(g.id));
  const canSend = canSendRecruit(v, chosen.length);

  const send = async () => {
    setConfirming(false);
    const sentNames = await onRemind(chosen.map((g) => g.id));
    if (!sentNames) return;
    const res = sendResultToast(unsentGroupNames(chosen, sentNames));
    toast(res.msg, res.error);
  };

  return (
    <section>
      <div class="sec-head">グループに共有</div>
      {groups.length === 0 ? (
        <p class="note">Botをグループに招待すると共有できます</p>
      ) : (
        <>
          <div class="chips">
            {groups.map((g) => (
              <button
                key={g.id}
                class="chip"
                disabled={!v.canEdit}
                aria-pressed={picked.includes(g.id)}
                onClick={() => setPicked(picked.includes(g.id) ? picked.filter((x) => x !== g.id) : [...picked, g.id])}
              >
                {sentIds.has(g.id) ? g.name : `${g.name}（未募集）`}
              </button>
            ))}
          </div>
          {!v.canEdit && <p class="note">共有できるのは予約者と管理者です</p>}
          <button class="btn primary block section-gap" disabled={busy || !canSend} onClick={() => setConfirming(true)}>
            <Icon name="send" size={18} />
            {chosen.length > 0 ? `${chosen.length}グループに共有` : 'グループに共有'}
          </button>
        </>
      )}

      {confirming && (
        <div class="overlay" role="dialog" aria-modal="true" aria-label="グループに共有の確認">
          <div class="dialog">
            <h3>グループに共有</h3>
            <p>{sendConfirmMessage({ name: chosen.map((g) => g.name).join('・') }, me.actAs === 'test')}</p>
            <div class="btn-row">
              <button class="btn" onClick={() => setConfirming(false)}>
                キャンセル
              </button>
              <button class="btn primary" onClick={send}>
                共有する
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function JoinLink({ v }: { v: PracticeView }) {
  const { toast } = useApp();
  const url = v.joinUrl!;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('参加リンクをコピーしました');
    } catch {
      prompt('参加リンク', url);
    }
  };
  return (
    <section>
      <div class="sec-head">参加リンク</div>
      <div class="copy-row">
        <code>{url.replace(/^https?:\/\//, '')}</code>
        <button class="icon-btn" aria-label="参加リンクをコピー" onClick={copy}>
          <Icon name="copy" size={18} />
        </button>
      </div>
    </section>
  );
}

/** 練習の編集（予約者と管理者） */
export function EditForm({
  v,
  onSave,
  onDelete,
  busy,
}: {
  v: PracticeView;
  onSave: (p: PracticePatch) => Promise<unknown>;
  onDelete: (notifyGroups: boolean) => Promise<unknown> | void;
  busy: boolean;
}) {
  const { me } = useApp();
  const p = v.practice;
  const [confirming, setConfirming] = useState(false);
  const initial = {
    start: p.start,
    end: p.end,
    room: p.room,
    fee: String(p.fee),
    max: p.max ? String(p.max) : '',
    min: p.min ? String(p.min) : '',
    feeOverride: p.feeOverride ? String(p.feeOverride) : '',
    memo: p.memo,
    cancelAt: p.cancelAt ?? '',
    remindAt: p.remindAt ?? '',
  };
  const [f, setF] = useState(initial);
  const set = (k: keyof typeof f) => (e: Event) => setF({ ...f, [k]: (e.currentTarget as HTMLInputElement).value });
  const wrong = practiceNumberErrors(f);
  // 数値を触っていなければ、もとの値が範囲の外でも保存を止めず、その値のまま残す
  const numbersChanged = (['fee', 'max', 'min', 'feeOverride'] as const).some((k) => f[k] !== initial[k]);
  const numbers = (): PracticePatch =>
    numbersChanged
      ? { fee: parseNumber(f.fee, NUMBER_RULES.fee) ?? 0, max: parseNumber(f.max, NUMBER_RULES.people) ?? null, min: parseNumber(f.min, NUMBER_RULES.people) ?? null, feeOverride: parseNumber(f.feeOverride, NUMBER_RULES.perPerson) ?? null }
      : {};

  return (
    <>
      <details class="menu section">
        <summary class="menu-row">
          <Icon name="edit" size={20} />
          <span class="grow">編集</span>
          <Icon name="chevron" size={18} />
        </summary>
        <div class="menu-item">
          <div class="pick-list">
            <TimeField label="開始" value={f.start} fallback="19:00" onChange={(start) => setF((c) => ({ ...c, start, end: endAfterStart(start, c.end) }))} />
            <TimeField label="終了" value={f.end} fallback="21:00" onChange={(end) => setF((c) => ({ ...c, end }))} />
            <RoomSelect studios={me.settings.studios} studio={p.studio} value={f.room} onChange={(room) => setF({ ...f, room })} />
          </div>
          <NumberField label="スタジオ代 ¥" placeholder="円" rule={NUMBER_RULES.fee} value={f.fee} onChange={(fee) => setF((c) => ({ ...c, fee }))} />
          <div class="grid3">
            <NumberField label="上限人数" placeholder="なし" rule={NUMBER_RULES.people} value={f.max} onChange={(max) => setF((c) => ({ ...c, max }))} error={wrong.max} />
            <NumberField label="最低人数" placeholder={`標準 ${me.settings.minDefault}人`} rule={NUMBER_RULES.people} value={f.min} onChange={(min) => setF((c) => ({ ...c, min }))} error={wrong.min} />
            <NumberField label="1人あたり ¥" placeholder="自動" rule={NUMBER_RULES.perPerson} value={f.feeOverride} onChange={(feeOverride) => setF((c) => ({ ...c, feeOverride }))} error={wrong.feeOverride} />
          </div>
          <div class="pick-list">
            <CancelAtField date={p.date} start={f.start} studio={p.studio} value={f.cancelAt} onChange={(cancelAt) => setF((c) => ({ ...c, cancelAt }))} />
            <RemindAtField date={p.date} start={f.start} value={f.remindAt} onChange={(remindAt) => setF((c) => ({ ...c, remindAt }))} />
          </div>
          <label class="field">
            <span>メモ</span>
            <textarea rows={3} value={f.memo} onInput={set('memo')} />
          </label>
          <button
            class="btn primary block"
            disabled={busy || (numbersChanged && numberErrorMessage(wrong) != null)}
            onClick={() =>
              onSave({ start: f.start, end: f.end, room: f.room, ...numbers(), memo: f.memo, cancelAt: f.cancelAt || null, remindAt: f.remindAt || null })
            }
          >
            保存
          </button>
          <button class="btn danger block" disabled={busy} onClick={() => setConfirming(true)}>
            削除する
          </button>
        </div>
      </details>

      <DeleteConfirmDialog
        view={confirming ? v : null}
        onClose={() => setConfirming(false)}
        onConfirm={async (notifyGroups) => {
          setConfirming(false);
          await onDelete(notifyGroups);
        }}
        busy={busy}
      />
    </>
  );
}
