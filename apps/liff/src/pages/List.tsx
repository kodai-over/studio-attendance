import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { isMinePractice, isRsvpTarget, labelDate, toJstDate, toJstTime, type Answer, type PracticeView } from '@studio-attendance/shared';
import { api } from '../api';
import { CancelDeadlineBadge, FRESH_MS, Fee, Icon, ProgressRing, RsvpButtons, Spinner, StatusBadge, Stub, Syncing, Tabs, TopBar, go, place, setNavigationGuard, useApp, useRunner } from '../ui';
import {
  getDraftOwnerKey,
  needsAnswer,
  processCommitItems,
  stageAnswer,
  type ModifiedItem,
  type StageMap,
} from './answerLogic';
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
import {
  LATEST_RELEASE_VERSION,
  RELEASE_NOTES,
  buildHomeNotices,
  buildTodoNotices,
  formatNoticeTime,
  getHomeUnreadStatus,
  getNoticeReadAt,
  getTodayPractices,
  markNoticesRead,
  markReleaseNotesRead,
  syncPracticeNotices,
} from './homeLogic';
import { durationLabel, getAnswerProgress, getMinShortage, type AnswerProgress } from './scheduleLogic';

type Tab = 'all' | 'mine' | 'unanswered' | 'notGoing';
const TAB_KEY = 'pb:tab';

export function readTab(): Tab {
  try {
    const t = localStorage.getItem(TAB_KEY);
    return t === 'mine' || t === 'unanswered' || t === 'notGoing' ? t : 'all';
  } catch {
    return 'all';
  }
}

/** 自分の回答（○ △ ✕ の記号） */
export function MyAnswerBadge({ answer }: { answer: Answer | null }) {
  if (answer === '行く') return <span class="my-answer going" title="行く" aria-label="行く">○</span>;
  if (answer === '保留') return <span class="my-answer maybe" title="未定" aria-label="未定">△</span>;
  if (answer === '行かない') return <span class="my-answer not-going" title="行かない" aria-label="行かない">✕</span>;
  return <span class="my-answer none" title="未回答" aria-label="未回答">—</span>;
}

/** 選択中の回答をチケット表示にプレビュー反映（goingCount と myAnswer） */
export function applyOptimisticAnswer(v: PracticeView, next: Answer | null): PracticeView {
  const wasGoing = v.myAnswer === '行く';
  const willGo = next === '行く';
  const delta = (willGo ? 1 : 0) - (wasGoing ? 1 : 0);
  return {
    ...v,
    myAnswer: next,
    goingCount: Math.max(0, v.goingCount + delta),
  };
}

export function ListPage({ initialTab }: { initialTab?: string | null }) {
  const { me, practices: list, practicesAt, setPractices, updatePractice, touchPractice, untouchPractice, toast } = useApp();
  const [tab, setTab] = useState<Tab>(() =>
    initialTab === 'mine' || initialTab === 'all' || initialTab === 'unanswered' || initialTab === 'notGoing' ? initialTab : readTab(),
  );
  const [dayKind, setDayKind] = useState<DayKind>(() => readDayKind());
  const [showFilter, setShowFilter] = useState<boolean>(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<ScheduleViewMode>(() => readScheduleViewMode());
  // 未保存の回答変更（「保存」を押すまでサーバーへは送らない）
  const [staged, setStaged] = useState<StageMap>(() => new Map());
  const [saving, setSaving] = useState(false);
  const [run, busy] = useRunner();

  useEffect(() => {
    if (initialTab === 'mine' || initialTab === 'all' || initialTab === 'unanswered' || initialTab === 'notGoing') {
      setTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    // 起動時のまとめ取得から時間がたっていれば取り直す（前回の表示のときは起動処理が取り直すので待つ）
    if (practicesAt > 0 && Date.now() - practicesAt > FRESH_MS) {
      run(() => api('listPractices')).then((r) => {
        if (!r) return;
        syncPracticeNotices(r, me);
        setPractices(r, true);
      });
    }
  }, []);

  // 未保存の変更がある状態で別画面へ移ろうとしたときに確認する
  const hasStagedRef = useRef(false);
  hasStagedRef.current = staged.size > 0;
  useEffect(() => {
    setNavigationGuard((toPath) => {
      if (toPath === '/' || toPath.startsWith('/?')) return true;
      if (hasStagedRef.current) {
        if (!window.confirm('回答の変更が保存されていません。破棄して移動しますか？')) return false;
        hasStagedRef.current = false;
        setStaged(new Map());
      }
      return true;
    });
    return () => setNavigationGuard(null);
  }, []);

  const selectTab = (t: Tab) => {
    setTab(t);
    setSelectedDate(null);
    try {
      localStorage.setItem(TAB_KEY, t);
    } catch {
      /* 保存できなくても動く */
    }
  };

  const selectDayKind = (kind: DayKind) => {
    setDayKind(kind);
    saveDayKind(kind);
    setSelectedDate(null);
  };

  const toggleCollapse = (key: string) => {
    setCollapsedKeys((prev) => toggleCollapseKey(prev, key));
  };

  const showCalendar = viewMode === 'calendar';

  const handleToggleCalendar = () => {
    const next: ScheduleViewMode = showCalendar ? 'list' : 'calendar';
    setViewMode(next);
    saveScheduleViewMode(next);
    if (next === 'list') {
      setSelectedDate(null);
    }
  };

  /** チケット上で ○ △ ✕ を押したとき（変更をステージングし、保存ボタンで確定） */
  const handleStage = (v: PracticeView, next: Answer | null) => {
    if (saving) return;
    setStaged((prev) => stageAnswer(prev, v.practice.id, next, v.myAnswer));
  };

  /** ステージング中の変更をまとめて保存確定する */
  const handleSaveAll = async () => {
    if (saving || staged.size === 0 || !list) return;
    const items: ModifiedItem[] = [];
    for (const [id, answer] of staged.entries()) {
      const original = list.find((x) => x.practice.id === id);
      if (original && original.myAnswer !== answer) {
        items.push({ id, answer, originalAnswer: original.myAnswer, practice: original.practice });
      }
    }
    if (items.length === 0) {
      setStaged(new Map());
      return;
    }
    setSaving(true);
    try {
      const { succeeded, failed, succeededIds, lastError } = await processCommitItems(items, async (item) => {
        touchPractice(item.id);
        try {
          const updated =
            item.answer == null
              ? await api('removeAttendance', { id: item.id, participant: me.member.userId })
              : await api('rsvp', { id: item.id, answer: item.answer });
          updatePractice(updated);
        } catch (err) {
          untouchPractice?.(item.id);
          throw err;
        }
      });
      if (succeededIds.length > 0) {
        setStaged((prev) => {
          const next = new Map(prev);
          for (const id of succeededIds) next.delete(id);
          return next;
        });
      }
      if (failed > 0) {
        toast(
          succeeded > 0
            ? `${succeeded}件保存し、${failed}件の保存に失敗しました。もう一度試してください`
            : `保存に失敗しました（${lastError?.message ?? '通信エラー'}）`,
          true,
        );
      } else {
        toast(`${succeeded}件の回答を保存しました`);
      }
    } finally {
      setSaving(false);
    }
  };

  const now = new Date();
  const today = toJstDate(now);
  const currentTime = toJstTime(now);

  // 表示用にステージング中の回答をプレビュー反映したPracticeViewを作る
  const withStaged = (v: PracticeView): PracticeView =>
    staged.has(v.practice.id) ? applyOptimisticAnswer(v, staged.get(v.practice.id)!) : v;

  // タブ分類は保存済みの元の回答を基準にし、タップ直後にチケットが消えないようにする
  const mine = (list ?? []).filter((v) => isMinePractice(v, me.member.userId, me.member.groups));
  const active = mine.filter((v) => v.practice.status !== '中止');
  const unansweredTargets = (list ?? []).filter(
    (v) => isRsvpTarget(v, me.member.userId, me.member.groups, today, currentTime) && needsAnswer(v),
  );

  const groups: Record<Tab, PracticeView[]> = {
    all: mine,
    mine: active.filter((v) => v.myAnswer === '行く'),
    unanswered: unansweredTargets,
    notGoing: active.filter((v) => v.myAnswer === '行かない'),
  };
  const baseList = groups[tab];
  const tabItems: { key: Tab; label: string }[] = [
    { key: 'all', label: 'すべて' },
    { key: 'mine', label: '行く' },
    { key: 'unanswered', label: '未回答' },
    { key: 'notGoing', label: '行かない' },
  ];
  // 回答の進み具合は、保存済みの回答だけで数える（保存前の変更では動かさない）
  const progress = getAnswerProgress(list, me, today, currentTime);

  // 今日の予定（当日分がある日だけ「すべて」「行く」の先頭に表示）
  const todayPractices = getTodayPractices(list, me, today);
  const showTodaySection = (tab === 'all' || tab === 'mine') && !selectedDate && dayKind === 'all' && todayPractices.length > 0;

  // 曜日フィルターで絞り込まれた予約情報（カレンダーにも同じ絞り込みを反映）
  const filteredList = filterByDayKind(baseList, dayKind);

  // 日付選択時はその日のみ表示、非選択時は filteredList
  const displayList = selectedDate
    ? filteredList.filter((v) => v.practice.date === selectedDate)
    : filteredList;

  // 月・週グループ（「今日の予定」に出しているものは、下の一覧で繰り返さない）
  const todayIds = new Set(showTodaySection ? todayPractices.map((v) => v.practice.id) : []);
  const monthGroups: MonthGroup[] = !selectedDate ? groupByMonthWeek(displayList.filter((v) => !todayIds.has(v.practice.id))) : [];

  return (
    <>
      <TopBar title="予定">
        {(practicesAt === 0 || busy || saving) && <Syncing />}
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

      {progress.total > 0 && (
        <AnswerSummary progress={progress} onShowRest={tab === 'unanswered' ? undefined : () => selectTab('unanswered')} />
      )}

      <div class="schedule-head">
        <div class="chips schedule-tabs" role="tablist" aria-label="回答で絞り込み">
          {tabItems.map((t) => (
            <button key={t.key} type="button" class="chip" role="tab" aria-selected={tab === t.key} onClick={() => selectTab(t.key)}>
              {t.label}
              {list && <span class="count">{groups[t.key].length}</span>}
            </button>
          ))}
        </div>

        {/* 格納型曜日フィルター */}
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
                <button
                  type="button"
                  class="btn plain small"
                  onClick={() => selectDayKind('all')}
                >
                  解除
                </button>
              )}
            </div>
          </div>
        </div>

        {/* フィルター格納中に適用されている絞り込みタグ */}
        {!showFilter && dayKind !== 'all' && (
          <div class="active-filter-tags">
            <span class="filter-tag">
              {dayKind === 'weekday' ? '平日のみ' : '休日のみ'}
              <button
                type="button"
                class="tag-x"
                onClick={() => selectDayKind('all')}
                aria-label="絞り込みを解除"
              >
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

      {list == null ? (
        <Spinner />
      ) : (
        <>
          {showTodaySection && (
            <section class="today-section">
              <div class="sec-head">今日の予定</div>
              <div class="ticket-grid">
                {todayPractices.map((v) => (
                  <PracticeCard
                    key={`today:${v.practice.id}`}
                    v={withStaged(v)}
                    busy={saving}
                    onAnswer={(a) => handleStage(v, a)}
                    onClear={() => handleStage(v, null)}
                  />
                ))}
              </div>
            </section>
          )}

          {selectedDate ? (
            <>
              <div class="selected-date-banner">
                <span>{labelDate(selectedDate)} を表示中</span>
                <button
                  type="button"
                  class="clear-btn"
                  onClick={() => setSelectedDate(null)}
                  aria-label="日付選択を解除"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              {displayList.length === 0 ? (
                <div class="empty">
                  <div>この日の予約情報はありません。</div>
                </div>
              ) : (
                <div class="ticket-grid">
                  {displayList.map((v) => (
                    <PracticeCard
                      key={v.practice.id}
                      v={withStaged(v)}
                      busy={saving}
                      onAnswer={(a) => handleStage(v, a)}
                      onClear={() => handleStage(v, null)}
                    />
                  ))}
                </div>
              )}
            </>
          ) : displayList.length === 0 ? (
            <div class="empty">
              <div>
                {tab === 'mine'
                  ? '行く予約情報はありません。'
                  : tab === 'unanswered'
                  ? '未回答・未定の募集はありません。'
                  : tab === 'notGoing'
                  ? '行かない予約情報はありません。'
                  : '予約情報はまだありません。'}
              </div>
              {tab === 'all' && <p class="note">グループの予約情報が出ないときは、そのグループの募集カードの「回答」から一度開いてください</p>}
            </div>
          ) : (
            monthGroups.map((m) => {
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
                              {w.items.map((v) => (
                                <PracticeCard
                                  key={v.practice.id}
                                  v={withStaged(v)}
                                  busy={saving}
                                  onAnswer={(a) => handleStage(v, a)}
                                  onClear={() => handleStage(v, null)}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </>
      )}

      {/* 未保存の変更があるときだけ表示する保存確定バー */}
      {staged.size > 0 && (
        <div class="answer-float-bar" role="region" aria-label="回答の保存">
          <button
            type="button"
            class="btn plain small"
            disabled={saving}
            onClick={() => setStaged(new Map())}
          >
            戻す
          </button>
          <button
            type="button"
            class="btn primary small grow"
            disabled={saving}
            onClick={handleSaveAll}
          >
            <Icon name="check" size={16} />
            {saving ? '保存中…' : `${staged.size}件の変更を保存`}
          </button>
        </div>
      )}
    </>
  );
}

/** 回答の進み具合。自分に届いている予約情報のうち、回答済の件数と割合を予定画面の先頭に出す */
function AnswerSummary({ progress, onShowRest }: { progress: AnswerProgress; onShowRest?: () => void }) {
  const done = progress.answered === progress.total;
  return (
    <section class="answer-summary" aria-label="回答の進み具合">
      <ProgressRing percent={progress.percent} />
      <div class="grow">
        <b>
          {progress.answered}/{progress.total}件
        </b>
        <span>{done ? 'すべて回答済' : '回答済'}</span>
      </div>
      {!done && onShowRest && (
        <button type="button" class="btn primary small" onClick={onShowRest}>
          未回答を見る
        </button>
      )}
    </section>
  );
}

/** 予定・予約管理・アカウント画面の右上に置くお知らせベルボタン＋シート */
export function NoticeBell() {
  const { me, practices: list } = useApp();
  const [open, setOpen] = useState(false);
  const now = new Date();
  const today = toJstDate(now);
  const currentTime = toJstTime(now);
  const unreadStatus = getHomeUnreadStatus(list, me, today, currentTime);

  return (
    <>
      <button
        type="button"
        class="icon-btn bell-btn"
        onClick={() => setOpen(true)}
        aria-label={`お知らせ${unreadStatus.totalBadgeCount > 0 ? `（未読${unreadStatus.totalBadgeCount}件）` : ''}`}
      >
        <Icon name="bell" size={20} />
        {unreadStatus.totalBadgeCount > 0 && <span class="count-badge">{unreadStatus.totalBadgeCount}</span>}
      </button>
      {open && (
        <NoticeSheet
          list={list}
          today={today}
          currentTime={currentTime}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

type NoticeSheetTab = 'notices' | 'releases';

/** 予定画面のベルアイコンから開くお知らせ・リリースノートシート */
function NoticeSheet({
  list,
  today,
  currentTime,
  onClose,
}: {
  list: PracticeView[] | null;
  today: string;
  currentTime: string;
  onClose: () => void;
}) {
  const { me, practicesAt } = useApp();
  const [subTab, setSubTab] = useState<NoticeSheetTab>('notices');
  const [, setReadTick] = useState(0);

  const ownerKey = getDraftOwnerKey(me);
  const initialReadAtRef = useRef<{ ownerKey: string; readAt: string | null } | null>(null);
  if (!initialReadAtRef.current || initialReadAtRef.current.ownerKey !== ownerKey) {
    initialReadAtRef.current = { ownerKey, readAt: getNoticeReadAt(me) };
  }
  const readAtBefore = initialReadAtRef.current.readAt;

  const todoNotices = buildTodoNotices(list, me, today, currentTime);
  const historyNotices = buildHomeNotices(list, me, today, currentTime);
  const notices = [...todoNotices, ...historyNotices];
  const unreadStatus = getHomeUnreadStatus(list, me, today, currentTime);

  useEffect(() => {
    if (!list || practicesAt === 0 || subTab !== 'notices') return;
    markNoticesRead(me, historyNotices[0]?.updatedAt);
  }, [list, practicesAt, subTab, ownerKey, historyNotices[0]?.updatedAt]);

  const handleSelectSubTab = (t: NoticeSheetTab) => {
    setSubTab(t);
    if (t === 'notices') {
      markNoticesRead(me, historyNotices[0]?.updatedAt);
    } else {
      markReleaseNotesRead(me);
    }
    setReadTick((x) => x + 1);
  };

  return (
    <div
      class="overlay sheet-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="お知らせ"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="sheet">
        <div class="sheet-head">
          <h3>お知らせ</h3>
          <button type="button" class="icon-btn" aria-label="閉じる" onClick={onClose}>
            <Icon name="x" size={20} />
          </button>
        </div>

        <div class="tabs-head">
          <Tabs
            value={subTab}
            onChange={handleSelectSubTab}
            items={[
              {
                key: 'notices',
                label: 'お知らせ',
                count: unreadStatus.unreadNoticesCount > 0 ? unreadStatus.unreadNoticesCount : undefined,
              },
              {
                key: 'releases',
                label: 'リリースノート',
                count: unreadStatus.hasUnreadReleaseNote ? 1 : undefined,
              },
            ]}
          />
        </div>

        <div class="sheet-body">
          {subTab === 'notices' ? (
            notices.length === 0 ? (
              <div class="empty small">お知らせはありません。</div>
            ) : (
              <ul class="notice-list">
                {notices.map((n) => {
                  const isTodo = n.kind === 'todo';
                  const isUnread = !isTodo && readAtBefore != null && n.updatedAt > readAtBefore;
                  return (
                    <li key={n.id}>
                      <button
                        class={`notice${isUnread ? ' is-unread' : ''}`}
                        onClick={() => {
                          onClose();
                          go(`/p/${encodeURIComponent(n.practiceId)}`);
                        }}
                      >
                        <span class={`notice-icon ${n.kind}`}>
                          <Icon
                            name={
                              n.kind === 'todo'
                                ? 'check'
                                : n.kind === 'practice_canceled'
                                ? 'x'
                                : n.kind === 'practice_changed'
                                ? 'edit'
                                : 'user'
                            }
                            size={16}
                          />
                        </span>
                        <span class="notice-body">
                          <span class="notice-title">
                            {isUnread && <span class="sr">未読 </span>}
                            {n.title}
                          </span>
                          <span class="notice-sub">
                            <span class="notice-detail">{n.detail}</span>
                            {!isTodo && <time>{formatNoticeTime(n.updatedAt)}</time>}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : RELEASE_NOTES.length === 0 ? (
            <div class="empty small">リリースノートはありません。</div>
          ) : (
            <ul class="notice-list">
              {RELEASE_NOTES.map((rel) => (
                <li key={rel.version}>
                  <article class="release">
                    <div class="release-head">
                      <span class="ver">{rel.version}</span>
                      {rel.version === LATEST_RELEASE_VERSION && <span class="label">最新</span>}
                      <time>{rel.date}</time>
                    </div>
                    {rel.summary && <p class="release-summary">{rel.summary}</p>}
                    {rel.sections.map((sec) => (
                      <div key={sec.heading} class="release-sec">
                        <h4>{sec.heading}</h4>
                        <ul>
                          {sec.items.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </article>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** チケットの下の段。予約者とキャンセル期限 */
export function TicketSub({ booker, date, studio }: { booker?: string | null; date: string; studio: string }) {
  return (
    <div class="ticket-sub">
      {booker && (
        <span class="meta-item" title={`予約者: ${booker}`}>
          <Icon name="user" size={13} />
          {booker}
        </span>
      )}
      <CancelDeadlineBadge date={date} studio={studio} />
    </div>
  );
}

/**
 * 押した瞬間の見た目。記号・行く人数・満員かどうかを先に変える
 * （名前の並びと1人あたりはサーバーの結果で差し替える）
 */
export function PracticeCard({
  v,
  onAnswer,
  onClear,
  onOpen,
  footer,
  busy,
  highlighted,
}: {
  v: PracticeView;
  onAnswer?: (a: Answer) => void;
  onClear?: () => void;
  /** チケット本体タップ時の挙動を上書き（省略時は詳細画面 `/p/:id` へ遷移） */
  onOpen?: () => void;
  /** チケット下部に展開表示するコンテンツ（フォーカス回答画面のアコーディオン等） */
  footer?: ComponentChildren;
  busy?: boolean;
  highlighted?: boolean;
}) {
  const { toast, me } = useApp();
  const p = v.practice;
  const shortage = getMinShortage(v, me?.settings);
  const open = onOpen ?? (() => go(`/p/${encodeURIComponent(p.id)}`));

  const handleBlocked = (reason: 'full' | 'closed') => {
    if (reason === 'full') toast('満員のため「行く」は選べません', true);
  };

  return (
    <article
      class={`ticket${highlighted ? ' is-cal-highlighted' : ''}`}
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
          {!onAnswer && <MyAnswerBadge answer={v.myAnswer} />}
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
        {shortage && (
          <div class="min-meter">
            <span class="pips" aria-hidden="true">
              {Array.from({ length: shortage.min }, (_, i) => (
                <i key={i} class={i < v.goingCount ? 'on' : undefined} />
              ))}
            </span>
            <span>最低人数まであと{shortage.rest}人</span>
          </div>
        )}
        <TicketSub booker={v.bookerName} date={p.date} studio={p.studio} />
      </button>
      {onAnswer && <RsvpButtons value={v.myAnswer} status={p.status} busy={busy} onAnswer={onAnswer} onClear={onClear} onBlocked={handleBlocked} />}
      {footer}
    </article>
  );
}
