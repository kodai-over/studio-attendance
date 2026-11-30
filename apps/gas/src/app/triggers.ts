import {
  cancelWarningAt,
  dailySummaryMessage,
  dayBeforeCard,
  findCancelRule,
  goingList,
  isActive,
  jstDateTime,
  perPersonFee,
  sortPractices,
  toJstDate,
  warningCard,
  TEST_MEMBER_ID,
  type DailySummaryEntry,
  type LineMessage,
  type Practice,
} from '@studio-attendance/shared';
import type { Ctx } from './ports';
import { groupLink, remindGroups } from './practices';

/** 前日のお知らせを送る、開始の何時間前か */
const DAY_BEFORE_MS = 24 * 60 * 60 * 1000;

/**
 * 毎時実行。
 * - 日付を過ぎた練習を「終了」にする（参加リンクも無効になる）
 * - キャンセル期限前警告：警告時刻を過ぎ、参加人数が最低人数に届いていない練習を予約者に知らせる（グループに再募集できる）
 * - リマインドカード：開始の24時間前になった練習を、募集済のグループに知らせる
 * - グループ名をLINE側の名前にそろえる
 */
export function hourlyJob(ctx: Ctx): void {
  const now = ctx.now();
  const today = toJstDate(now);
  const settings = ctx.store.settings();
  const att = ctx.store.attendance();
  const warnings: { to: string; message: LineMessage }[] = [];
  const dayBefore: Practice[] = [];

  ctx.withLock(() => {
    for (const p of ctx.store.practices()) {
      if (!isActive(p)) continue;
      if (p.date < today) {
        ctx.store.savePractice({ ...p, status: '終了' });
        continue;
      }
      if (p.warned) continue;
      const rule = findCancelRule(settings.cancelRules, p.studio);
      if (!rule) continue;
      const warnAt = cancelWarningAt(p.date, rule);
      if (now < warnAt) continue;
      ctx.store.savePractice({ ...p, warned: true });
      // 警告時刻を過ぎてから入った予約には出さない
      if (new Date(p.createdAt) >= warnAt) continue;
      const going = goingList(att, p.id).length;
      const min = p.min ?? settings.minDefault;
      // 確認用アカウントはLINEのユーザーではないので送らない
      if (going < min && p.booker !== TEST_MEMBER_ID) {
        warnings.push({ to: p.booker, message: warningCard({ practice: p, going, min, groups: remindGroups(ctx, p, settings.groups), appUrl: ctx.config.appUrl }) });
      }
    }

    // 前日のお知らせ：送る時刻を過ぎたら一度だけ送る。始まったあとや、時刻を過ぎてから登録・募集したものには送らない
    for (const p of ctx.store.practices()) {
      if (!isActive(p) || p.reminded) continue;
      const start = jstDateTime(p.date, p.start);
      const remindAt = new Date(start.getTime() - DAY_BEFORE_MS);
      if (now < remindAt) continue;
      ctx.store.savePractice({ ...p, reminded: true });
      if (now >= start || new Date(p.createdAt) >= remindAt) continue;
      // 確認用アカウントはLINEのユーザーではないので送らない
      if (p.booker === TEST_MEMBER_ID || p.groups.length === 0) continue;
      dayBefore.push(p);
    }
  });

  for (const w of warnings) {
    try {
      ctx.line.push(w.to, [w.message]);
    } catch (e) {
      ctx.log('warning push failed', w.to, e);
    }
  }

  for (const p of dayBefore) sendDayBefore(ctx, p);

  // 1日1回の回答変更サマリー（デフォルト毎日12:00、ユーザーごとにアカウント画面で時刻変更可）
  try {
    sendDailyAnswerSummaries(ctx, now, today);
  } catch (e) {
    ctx.log('daily summary failed', e);
  }

  // 名前の同期が失敗しても、終了処理と警告は済ませておく
  try {
    syncGroupNames(ctx);
  } catch (e) {
    ctx.log('group name sync failed', e);
  }
}

/** 1日1回の回答変更サマリーのデフォルト通知時刻 */
export const DEFAULT_SUMMARY_TIME = '12:00';

/**
 * 予約者ごとに設定された通知時刻（デフォルト毎日12:00）を過ぎた最初の毎時実行で、
 * 前回チェック以降に他メンバーの回答更新があった予約情報を1通にまとめて個別送信する。
 */
export function sendDailyAnswerSummaries(ctx: Ctx, now: Date, today: string): void {
  const nowIso = now.toISOString();
  const fallbackSince = new Date(now.getTime() - DAY_BEFORE_MS).toISOString();
  const pushes: { to: string; message: LineMessage }[] = [];

  ctx.withLock(() => {
    const practices = sortPractices(ctx.store.practices().filter((p) => isActive(p) && p.date >= today));
    const att = ctx.store.attendance();
    const members = ctx.store.members();
    const memberNames = new Map(members.map((m) => [m.userId, m.name]));

    for (const m of members) {
      if (m.userId === TEST_MEMBER_ID) continue;
      const targetTime = m.summaryTime || DEFAULT_SUMMARY_TIME;
      if (targetTime === 'off') continue;
      const scheduledAt = jstDateTime(today, targetTime);
      if (now < scheduledAt) continue;
      if (m.summarySentAt && m.summarySentAt >= scheduledAt.toISOString()) continue;

      const since = m.summarySentAt || fallbackSince;
      const myPractices = practices.filter((p) => p.booker === m.userId);
      const entries: DailySummaryEntry[] = [];
      for (const p of myPractices) {
        const pAtt = att.filter((a) => a.practiceId === p.id);
        const changes = pAtt
          .filter((a) => a.participant !== m.userId && a.updatedAt > since)
          .map((a) => ({
            name: a.kind === 'メンバー' ? (memberNames.get(a.participant) ?? a.name) : a.name,
            answer: a.answer,
            ...(a.prevAnswer ? { prevAnswer: a.prevAnswer } : {}),
          }));
        if (changes.length > 0) {
          entries.push({
            practice: p,
            goingCount: goingList(pAtt, p.id).length,
            changes,
          });
        }
      }
      ctx.store.saveMember({ ...m, summarySentAt: nowIso });
      if (entries.length > 0) {
        pushes.push({ to: m.userId, message: dailySummaryMessage(entries, ctx.config.appUrl) });
      }
    }
  });

  for (const item of pushes) {
    try {
      ctx.line.push(item.to, [item.message]);
    } catch (e) {
      ctx.log('daily summary push failed', item.to, e);
    }
  }
}

/**
 * 前日のお知らせを、募集済のグループに送る。どのグループにも送れなかったときは、次の回で送り直せるよう印を戻す。
 * 参加人数は送る時点のもの
 */
function sendDayBefore(ctx: Ctx, p: Practice): void {
  const att = ctx.store.attendance(p.id).filter((a) => a.practiceId === p.id);
  const going = goingList(att, p.id);
  const maybe = att.filter((a) => a.answer === '保留');
  const perPerson = perPersonFee(p.fee, going.length, ctx.store.settings().roundUnit, p.feeOverride);
  let sent = 0;
  for (const g of p.groups) {
    try {
      const link = groupLink(ctx, g);
      // Bot が入っていないグループ（設定から外れたもの）には送らない
      if (!link) continue;
      const card = dayBeforeCard({ practice: p, going: going.map((a) => a.name), maybe: maybe.map((a) => a.name), perPerson, appUrl: ctx.config.appUrl, group: link });
      ctx.line.push(g, [card]);
      sent++;
    } catch (e) {
      ctx.log('day-before push failed', g, e);
    }
  }
  if (sent === 0) {
    ctx.withLock(() => {
      const cur = ctx.store.getPractice(p.id);
      if (cur) ctx.store.savePractice({ ...cur, reminded: false });
    });
  }
}

/** 名前を取得できない（Botが入っていない）ことがこの回数続いたら、設定から外す */
const GONE_LIMIT = 3;
/** 数えた回数を覚えておく時間。毎時数えるので GONE_LIMIT 時間より長くする */
const GONE_TTL = 6 * 60 * 60;
export const goneKey = (id: string) => `groupgone:${id}`;

/**
 * グループ名をLINE側の名前にそろえる（グループ名の変更はWebhookで届かないため、毎時取得し直す）。
 * あわせて、Botが入っていないグループ（招待直後に外れて退出の知らせが届かなかったものなど）を設定から外す。
 * - 外すのは「見つからない」が GONE_LIMIT 回続き、外す直前に確かめてもまだ見つからないときだけ
 * - 通信エラーなど一時的な失敗は数えない
 * - その回に確かめたグループが全部見つからないときは、トークンの設定ミス（別チャネルのトークンなど）を疑い、数えない
 * 複数人トーク（IDが C で始まらない）は名前を取得できないので対象外
 */
export function syncGroupNames(ctx: Ctx): void {
  const latest = new Map<string, string>();
  const missing: string[] = [];
  let checked = 0;
  for (const g of ctx.store.settings().groups) {
    if (!g.id.startsWith('C')) continue;
    let summary;
    try {
      summary = ctx.line.groupSummary(g.id);
    } catch (e) {
      ctx.log('group summary error', g.id, e);
      continue;
    }
    checked++;
    if (!summary) {
      missing.push(g.id);
      continue;
    }
    ctx.kv.remove(goneKey(g.id));
    // 設定シートは読み込み時に前後の空白を除くので、そろえておかないと毎回「変わった」とみなしてしまう
    const name = summary.groupName?.trim().slice(0, 50);
    if (name) latest.set(g.id, name);
  }

  const gone = new Set<string>();
  if (missing.length > 0 && missing.length === checked) {
    ctx.log('group summary not found for all groups; check LINE_CHANNEL_ACCESS_TOKEN', missing);
  } else {
    for (const id of missing) {
      const count = (parseInt(ctx.kv.get(goneKey(id)) ?? '', 10) || 0) + 1;
      ctx.log('group summary not found', id, count);
      if (count < GONE_LIMIT) {
        ctx.kv.put(goneKey(id), String(count), GONE_TTL);
        continue;
      }
      // 数えている間に招待し直された場合に備え、外す直前にもう一度確かめる
      try {
        if (ctx.line.groupSummary(id)) {
          ctx.kv.remove(goneKey(id));
          continue;
        }
      } catch (e) {
        ctx.log('group summary error', id, e);
        continue;
      }
      gone.add(id);
    }
  }

  const removed: { id: string; name: string }[] = [];
  ctx.withLock(() => {
    const s = ctx.store.settings();
    let changed = false;
    for (const g of s.groups) {
      const name = latest.get(g.id);
      if (name && name !== g.name) {
        g.name = name;
        changed = true;
      }
    }
    const kept = s.groups.filter((g) => {
      if (!gone.has(g.id)) return true;
      removed.push(g);
      return false;
    });
    if (removed.length) {
      s.groups = kept;
      changed = true;
    }
    if (changed) ctx.store.saveSettings(s);
  });
  for (const g of removed) {
    ctx.kv.remove(goneKey(g.id));
    ctx.log('group removed (bot not in group)', g.id, g.name);
  }
}
