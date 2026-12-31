import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { durationLabel, isAdmin, labelDate, recruitMessages, toJstDate, type PracticeView } from '@studio-attendance/shared';
import { api } from '../api';
import { appBaseUrl, canShareTargetPicker, shareFlexMessages, shareLink } from '../liff';
import { CalendarView } from './CalendarView';
import {
  filterByDayKind,
  groupByMonthWeek,
  readDayKind,
  readScheduleViewMode,
  saveDayKind,
  saveScheduleViewMode,
  toggleCollapseKey,
  type DayKind,
  type MonthGroup,
  type ScheduleViewMode,
} from './calendarLogic';
import { MyAnswerBadge, NoticeBell, TicketSub } from './List';
import { DeleteConfirmDialog, Fee, Icon, Spinner, StatusBadge, Stub, TopBar, go, place, useApp, useRunner } from '../ui';
import { buildSummaryAnswerShareData, canPickForRemind, defaultRemindTargets, filterAvailableGroups, filterRecruitPractices, joinKeyOf, readRecruitScope, registerPath, saveRecruitScope, sendResultToast, unsentGroupNames, type RecruitScope } from './recruitLogic';
import { getMinShortage } from './scheduleLogic';

/**
 * 「募集」。自分が登録した練習（管理者はすべての練習）を並べ、押すと募集・編集の画面へ。
 * 左にスワイプすると削除が出る。右上の＋から登録する
 */
export function RecruitListPage() {
  const { me, practices, setPractices, deletePractice, toast } = useApp();
  const [run, busy] = useRunner();
  const [fresh, setFresh] = useState(false);
  // 削除ボタンを出しているチケット（一度に1枚だけ）
  const [opened, setOpened] = useState<string | null>(null);
  // 削除確認ダイアログを出している予約情報
  const [deletingTarget, setDeletingTarget] = useState<PracticeView | null>(null);
  // 「選ぶ」でまとめて募集を送る予約情報
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  // 募集を送るグループを選ぶダイアログ
  const [choosing, setChoosing] = useState(false);
  const [targets, setTargets] = useState<string[]>([]);
  // 曜日絞り込み・カレンダー表示・月週折りたたみ
  const [dayKind, setDayKind] = useState<DayKind>(() => readDayKind());
  const [showFilter, setShowFilter] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const [viewMode, setViewMode] = useState<ScheduleViewMode>(() => readScheduleViewMode());
  const showCalendar = viewMode === 'calendar';

  const toggleCollapse = (key: string) => {
    setCollapsedKeys((prev) => toggleCollapseKey(prev, key));
  };

  const selectDayKind = (kind: DayKind) => {
    setDayKind(kind);
    saveDayKind(kind);
    setSelectedDate(null);
  };
  const handleToggleCalendar = () => {
    const next: ScheduleViewMode = showCalendar ? 'list' : 'calendar';
    setViewMode(next);
    saveScheduleViewMode(next);
    if (next === 'list') setSelectedDate(null);
  };

  // 手元の一覧ですぐ表示し、最新の一覧は裏で取り直す
  useEffect(() => {
    run(() => api('listPractices')).then((r) => {
      if (r) setPractices(r, true);
      setFresh(true);
    });
  }, []);

  const admin = isAdmin(me.member);
  const [scope, setScope] = useState<RecruitScope>(() => readRecruitScope());

  const selectScope = (s: string) => {
    const next = s === 'all' ? 'all' : 'mine';
    setScope(next);
    saveRecruitScope(next);
  };

  const rawPractices = practices == null && !fresh ? null : practices;
  const { mine, all, shown: scopedList } = filterRecruitPractices(rawPractices, admin, me.member.userId, scope);
  const filteredList = filterByDayKind(scopedList, dayKind);
  const list = rawPractices == null ? null : selectedDate ? filteredList.filter((v) => v.practice.date === selectedDate) : filteredList;
  const monthGroups: MonthGroup[] = !selectedDate && list ? groupByMonthWeek(list) : [];

  const today = toJstDate(new Date());
  const pickable = (list ?? []).filter((v) => canPickForRemind(v, today));
  const stopSelecting = () => {
    setSelecting(false);
    setPicked([]);
  };
  const togglePick = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  // 送り先に選べるのは、自分とBotが入っているグループすべて
  const myGroups = filterAvailableGroups(me.groups, me.member.groups);
  const pickedViews = pickable.filter((v) => picked.includes(v.practice.id));
  const chooseTargets = () => {
    const initial = defaultRemindTargets(pickedViews, myGroups);
    if (initial.length > 0) {
      setTargets(initial);
    } else {
      const defaults = myGroups.filter((g) => me.member.defaultGroups.includes(g.id)).map((g) => g.id);
      setTargets(defaults.length > 0 ? defaults : myGroups.length === 1 ? [myGroups[0].id] : []);
    }
    setChoosing(true);
  };
  const remindPicked = async () => {
    if (pickedViews.length === 0 || targets.length === 0) return;
    const sent = await run(() => api('remindPractices', { ids: pickedViews.map((v) => v.practice.id), groups: targets }));
    setChoosing(false);
    if (!sent) return;
    const r = sendResultToast(unsentGroupNames(myGroups.filter((g) => targets.includes(g.id)), sent));
    toast(r.msg, r.error);
    stopSelecting();
  };
  const sharePickedLink = async () => {
    if (pickedViews.length === 0) return;
    const data = buildSummaryAnswerShareData(pickedViews, appBaseUrl());
    const res = await shareLink(data);
    if (res === 'copied') toast(`${pickedViews.length}件のまとめ回答リンクをコピーしました`);
    if (res !== 'cancelled') stopSelecting();
  };
  const sharePickedCards = async () => {
    if (pickedViews.length === 0) return;
    const base = appBaseUrl();
    const msgs = recruitMessages(
      pickedViews.map((v) => ({ practice: { ...v.practice, joinKey: joinKeyOf(v) }, bookerName: v.bookerName })),
      base,
      undefined,
      // 送り先はグループに所属していない人かもしれないので、参加キーを付けて見られるようにする
      { withKeys: true },
    );
    const res = await run(() => shareFlexMessages(msgs));
    if (res === 'sent') {
      setChoosing(false);
      toast('LINEに募集カードを送りました');
      stopSelecting();
    }
  };

  const remove = (v: PracticeView) => {
    setOpened(null);
    setDeletingTarget(v);
  };

  return (
    <>
      <TopBar title="予約管理">
        <button
          type="button"
          class={`icon-btn${dayKind !== 'all' ? ' is-filtered' : ''}`}
          onClick={() => setShowFilter(!showFilter)}
          aria-pressed={showFilter}
          aria-label={showFilter ? '絞り込みを閉じる' : '曜日で絞り込み'}
        >
          <Icon name="filter" size={20} />
        </button>
        <button
          type="button"
          class="icon-btn"
          onClick={handleToggleCalendar}
          aria-pressed={showCalendar}
          aria-label={showCalendar ? 'カレンダーを閉じる' : 'カレンダーを開く'}
        >
          <Icon name={showCalendar ? 'x' : 'calendar'} size={20} />
        </button>
        <NoticeBell />
      </TopBar>
      <div class="schedule-head">
        <div class="recruit-actions">
          <button
            type="button"
            class="btn primary"
            onClick={() => (opened ? setOpened(null) : go(registerPath(selectedDate, today)))}
          >
            <Icon name="plus" size={18} />
            予約を登録
          </button>
          <button
            type="button"
            class="btn"
            disabled={!selecting && pickable.length === 0}
            aria-pressed={selecting}
            onClick={() => {
              setOpened(null);
              if (selecting) stopSelecting();
              else setSelecting(true);
            }}
          >
            <Icon name={selecting ? 'x' : 'send'} size={18} />
            {selecting ? '選択をやめる' : 'まとめて共有'}
          </button>
        </div>
        {admin && (
          <div class="chips schedule-tabs is-short" role="tablist" aria-label="予約者で絞り込み">
            {([
              { key: 'mine', label: '自分', count: mine.length },
              { key: 'all', label: 'すべて', count: all.length },
            ] as const).map((t) => (
              <button
                key={t.key}
                type="button"
                class="chip"
                role="tab"
                aria-selected={scope === t.key}
                onClick={() => {
                  selectScope(t.key);
                  setSelectedDate(null);
                }}
              >
                {t.label}
                <span class="count">{t.count}</span>
              </button>
            ))}
          </div>
        )}
        <div class="filter-fold" aria-hidden={!showFilter} data-open={showFilter} inert={!showFilter ? true : undefined}>
          <div class="filter-fold-inner">
            <div class="filter-chips" role="radiogroup" aria-label="曜日で絞り込み">
              <button
                type="button"
                class={`filter-chip${dayKind === 'weekday' ? ' active' : ''}`}
                aria-pressed={dayKind === 'weekday'}
                onClick={() => selectDayKind(dayKind === 'weekday' ? 'all' : 'weekday')}
              >
                平日のみ
              </button>
              <button
                type="button"
                class={`filter-chip${dayKind === 'holiday' ? ' active' : ''}`}
                aria-pressed={dayKind === 'holiday'}
                onClick={() => selectDayKind(dayKind === 'holiday' ? 'all' : 'holiday')}
              >
                休日のみ
              </button>
              {dayKind !== 'all' && (
                <button type="button" class="btn plain small" onClick={() => selectDayKind('all')}>
                  解除
                </button>
              )}
            </div>
          </div>
        </div>
        {!showFilter && dayKind !== 'all' && (
          <div class="active-filter-tags">
            <span class="filter-tag">
              {dayKind === 'weekday' ? '平日のみ' : '休日のみ'}
              <button type="button" class="tag-x" onClick={() => selectDayKind('all')} aria-label="絞り込みを解除">
                <Icon name="x" size={12} />
              </button>
            </span>
          </div>
        )}
      </div>
      {showCalendar && (
        <div class="calendar-wrap">
          <CalendarView
            practices={filteredList}
            selectedDate={selectedDate}
            onSelectDate={(d) => setSelectedDate(d)}
          />
        </div>
      )}
      {selectedDate && (
        <div class="selected-date-banner">
          <span>{labelDate(selectedDate)} を表示中</span>
          <button type="button" class="clear-btn" onClick={() => setSelectedDate(null)} aria-label="日付選択を解除">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      {list == null ? (
        <Spinner />
      ) : list.length === 0 ? (
        <div class="empty">
          <div>{admin && scope === 'mine' && all.length > 0 ? '自分が登録した予約情報はありません' : '予約情報はまだありません'}</div>
          {admin && scope === 'mine' && all.length > 0 && (
            <p class="note">他の人が登録した予約情報は「すべて」で見られます</p>
          )}
          <button class="btn primary" onClick={() => go(registerPath(selectedDate, today))}>
            <Icon name="plus" size={18} />
            スタジオ予約を登録
          </button>
        </div>
      ) : selectedDate ? (
        <div class={`ticket-grid${selecting ? ' picking' : ''}`}>
          {list.map((v) =>
            selecting ? (
              <PickRow
                key={v.practice.id}
                v={v}
                showBooker={admin && scope === 'all'}
                enabled={canPickForRemind(v, today)}
                on={picked.includes(v.practice.id)}
                onToggle={() => togglePick(v.practice.id)}
              />
            ) : (
              <SwipeRow
                key={v.practice.id}
                open={opened === v.practice.id}
                anyOpen={opened != null}
                onOpen={(o) => setOpened(o ? v.practice.id : null)}
                onDelete={() => remove(v)}
              >
                <RecruitTicket v={v} showBooker={admin && scope === 'all'} />
              </SwipeRow>
            ),
          )}
        </div>
      ) : (
        <div class={selecting ? 'picking' : undefined}>
          {monthGroups.map((m) => {
            const mKey = `month:${m.month}`;
            const isMOpen = !collapsedKeys.has(mKey);
            // 1週分しかない月は、月見出しだけで足りる
            const hasWeekHeads = m.weeks.length > 1;
            return (
              <section key={m.month} class="schedule-group">
                <button
                  type="button"
                  class="schedule-group-head month"
                  onClick={() => toggleCollapse(mKey)}
                  data-open={isMOpen}
                  aria-expanded={isMOpen}
                >
                  <span class="chevron-icon">
                    <Icon name="chevron" size={16} />
                  </span>
                  <span>{m.label}</span>
                  <span class="group-count">{m.totalCount}件</span>
                </button>
                <div class="schedule-group-body" data-open={isMOpen}>
                  {m.weeks.map((w) => {
                    const wKey = `week:${m.month}:${w.start}`;
                    const isWOpen = !hasWeekHeads || !collapsedKeys.has(wKey);
                    return (
                      <div key={wKey} class="schedule-subgroup">
                        {hasWeekHeads && <button
                          type="button"
                          class="schedule-group-head week"
                          onClick={() => toggleCollapse(wKey)}
                          data-open={isWOpen}
                          aria-expanded={isWOpen}
                        >
                          <span class="chevron-icon">
                            <Icon name="chevron" size={14} />
                          </span>
                          <span>{w.label}</span>
                          <span class="group-count">{w.items.length}件</span>
                        </button>}
                        <div class="schedule-group-body" data-open={isWOpen}>
                          <div class="ticket-grid">
                            {w.items.map((v) =>
                              selecting ? (
                                <PickRow
                                  key={v.practice.id}
                                  v={v}
                                  showBooker={admin && scope === 'all'}
                                  enabled={canPickForRemind(v, today)}
                                  on={picked.includes(v.practice.id)}
                                  onToggle={() => togglePick(v.practice.id)}
                                />
                              ) : (
                                <SwipeRow
                                  key={v.practice.id}
                                  open={opened === v.practice.id}
                                  anyOpen={opened != null}
                                  onOpen={(o) => setOpened(o ? v.practice.id : null)}
                                  onDelete={() => remove(v)}
                                >
                                  <RecruitTicket v={v} showBooker={admin && scope === 'all'} />
                                </SwipeRow>
                              ),
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {selecting && (
        <div class="pick-bar">
          <div class="pick-bar-row">
            <button class="btn" disabled={busy || picked.length === 0} onClick={sharePickedLink}>
              <Icon name="link" size={18} />
              リンクを作成
            </button>
            <button class="btn primary grow" disabled={busy || picked.length === 0} onClick={chooseTargets}>
              <Icon name="send" size={18} />
              {picked.length > 0 ? `${picked.length}件を共有` : '予約情報を選ぶ'}
            </button>
          </div>
        </div>
      )}

      {choosing && (
        <div
          class="overlay"
          role="dialog"
          aria-modal="true"
          aria-label="グループに共有"
          onClick={(e) => {
            if (!busy && e.target === e.currentTarget) setChoosing(false);
          }}
        >
          <div class="dialog">
            <h3>グループに共有</h3>
            <p class="muted">{pickedViews.length}件の予約情報を、選んだグループにBotから共有します</p>
            {myGroups.length === 0 ? (
              <p class="note">Botをグループに招待すると共有できます</p>
            ) : (
              <div class="chips">
                {myGroups.map((g) => (
                  <button
                    key={g.id}
                    class="chip"
                    aria-pressed={targets.includes(g.id)}
                    onClick={() => setTargets((cur) => (cur.includes(g.id) ? cur.filter((x) => x !== g.id) : [...cur, g.id]))}
                  >
                    {g.name}
                  </button>
                ))}
              </div>
            )}
            <div class="dialog-actions">
              <button class="btn primary block" disabled={busy || targets.length === 0} onClick={remindPicked}>
                <Icon name="send" size={18} />
                {targets.length > 0 ? `${targets.length}グループに共有` : 'グループに共有'}
              </button>
              {canShareTargetPicker() && (
                <button type="button" class="btn block" disabled={busy} onClick={sharePickedCards}>
                  <Icon name="share" size={18} />
                  LINEでトークを選んで共有
                </button>
              )}
              <button class="btn plain block" disabled={busy} onClick={() => setChoosing(false)}>
                キャンセル
              </button>
            </div>
          </div>
        </div>
      )}

      <DeleteConfirmDialog
        view={deletingTarget}
        onClose={() => setDeletingTarget(null)}
        onConfirm={async (notifyGroups) => {
          const target = deletingTarget;
          setDeletingTarget(null);
          if (target) await deletePractice(target, { notifyGroups });
        }}
      />
    </>
  );
}

/** 「選ぶ」の間のチケット。押すと選ぶ／外す。募集を送れないもの（満員など）は薄くして選べない */
function PickRow({
  v,
  showBooker,
  enabled,
  on,
  onToggle,
}: {
  v: PracticeView;
  showBooker: boolean;
  enabled: boolean;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <button class={`pick-row${on ? ' on' : ''}`} role="checkbox" aria-checked={on} aria-disabled={!enabled} disabled={!enabled} onClick={onToggle}>
      <RecruitTicket v={v} showBooker={showBooker} />
      <span class="pick-mark" aria-hidden="true">
        {on && <Icon name="check" size={16} />}
      </span>
    </button>
  );
}

function RecruitTicket({ v, showBooker }: { v: PracticeView; showBooker: boolean }) {
  const { me } = useApp();
  const p = v.practice;
  const open = () => go(`/p/${encodeURIComponent(p.id)}`);
  const targetGroups =
    v.groupNames.length > 0
      ? v.groupNames
      : p.groups.map((gid) => me.groups.find((g) => g.id === gid)?.name ?? gid);
  const hasGroups = targetGroups.length > 0;
  const shortage = getMinShortage(v, me.settings);

  return (
    <article
      class="ticket"
      data-answer={v.myAnswer ?? 'none'}
      data-status={p.status}
      data-ticket-date={p.date}
    >
      <Stub date={p.date} onClick={open} />
      <button class="ticket-main" onClick={open}>
        <span class="sr">{labelDate(p.date)}</span>
        <div class="time">
          <span>
            {p.start}–{p.end}
          </span>
          <span class="duration">{durationLabel(p.start, p.end)}</span>
          <StatusBadge v={v} />
          <MyAnswerBadge answer={v.myAnswer} />
        </div>
        <div class="place">{place(p)}</div>
        <div class="ticket-meta">
          <span class="meta-item" aria-label={`行く ${v.goingCount}人`}>
            <Icon name="people" size={16} />
            {v.goingCount}
            {p.max ? `/${p.max}` : ''}
          </span>
          <Fee v={v} />
        </div>
        {shortage > 0 && <div class="min-short">最低人数まであと{shortage}人</div>}
        <div class="ticket-groups-row">
          <div class="ticket-groups">
            {hasGroups ? (
              <>
                <span class="recruited-label">募集済</span>
                {targetGroups.map((name) => (
                  <span class="label" key={name}>
                    {name}
                  </span>
                ))}
              </>
            ) : (
              <span class="label">未募集</span>
            )}
          </div>
        </div>
        <TicketSub booker={showBooker ? v.bookerName : null} date={p.date} studio={p.studio} cancelAt={p.cancelAt} />
      </button>
    </article>
  );
}

/** 削除ボタンの幅。これより左に引くと開いたままになる */
const DELETE_WIDTH = 82;

/**
 * iPhone のメールのように、左にスワイプすると右端に削除ボタンが出る行。
 * 縦のスクロールは邪魔しない（横に動かしたときだけスワイプにする）。開いている間にチケットを押すと閉じる
 */
function SwipeRow({
  open,
  anyOpen,
  onOpen,
  onDelete,
  children,
}: {
  open: boolean;
  /** どれかの行が開いているか。開いている間のタップは、移らずに閉じるだけにする（iPhone のメールと同じ） */
  anyOpen: boolean;
  onOpen: (open: boolean) => void;
  onDelete: () => void;
  children: ComponentChildren;
}) {
  const [dx, setDx] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; id: number; mode: 'wait' | 'swipe' | 'scroll' } | null>(null);
  // スワイプした直後のクリック（指を離したときに出る）で、練習の画面に移らないようにする
  const swiped = useRef(false);

  const base = open ? -DELETE_WIDTH : 0;
  // ボタンの幅より先は、引いても少ししか動かない
  const raw = dx == null ? base : base + dx;
  const x = Math.min(0, raw < -DELETE_WIDTH ? -DELETE_WIDTH + (raw + DELETE_WIDTH) * 0.25 : raw);

  return (
    <div class={`swipe${open ? ' open' : ''}${dx != null ? ' dragging' : ''}`}>
      <button class="swipe-delete" tabIndex={open ? 0 : -1} aria-hidden={!open} onClick={onDelete}>
        <Icon name="trash" size={20} />
        削除
      </button>
      <div
        class="swipe-body"
        style={{ transform: `translateX(${x}px)`, transition: dx == null ? 'transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none' }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, mode: 'wait' };
          swiped.current = false;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const mx = e.clientX - d.x;
          const my = e.clientY - d.y;
          if (d.mode === 'wait') {
            if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
            d.mode = Math.abs(mx) > Math.abs(my) ? 'swipe' : 'scroll';
            if (d.mode === 'swipe') {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* 取れなくても、この行の上で動かしている間はスワイプできる */
              }
            }
          }
          if (d.mode === 'swipe') {
            swiped.current = true;
            setDx(mx);
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (!d || d.mode !== 'swipe') return setDx(null);
          const moved = e.clientX - d.x;
          setDx(null);
          onOpen(base + moved < -DELETE_WIDTH / 2);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDx(null);
        }}
        onClickCapture={(e) => {
          if (swiped.current || anyOpen) {
            e.preventDefault();
            e.stopPropagation();
            // スワイプで開いた直後は開いたまま。それ以外（開いている行がある間のタップ）は閉じる
            if (!swiped.current) onOpen(false);
            swiped.current = false;
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
