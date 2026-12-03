import { labelDate, shortDate } from './dates';
import { skippedNote, yen } from './practice';
import type { Answer, Draft, Group, Practice, Reservation } from './types';

/** LINE Messaging API のメッセージオブジェクト（必要な範囲だけ型付け） */
export type LineMessage = { type: string; [key: string]: unknown };
type Node = Record<string, unknown>;

const GREEN = '#06C755';
const GRAY = '#8C8C8C';
const RED = '#E5484D';

export function appLink(appUrl: string, params: Record<string, string>): string {
  const q = Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return q ? `${appUrl}${appUrl.includes('?') ? '&' : '?'}${q}` : appUrl;
}

/** カードを送るグループと、そのグループの合言葉 */
export interface LinkGroup {
  id: string;
  key: string;
}

/**
 * グループに送るカードから練習を開くリンク。グループIDとそのグループの合言葉を付け、
 * 開いた人をそのグループのメンバーとして覚えられるようにする（group が無ければ練習IDだけ）
 */
export function practiceLink(appUrl: string, p: Pick<Practice, 'id'>, group?: LinkGroup, extra: Record<string, string> = {}): string {
  return appLink(appUrl, group?.key ? { p: p.id, ...extra, g: group.id, k: group.key } : { p: p.id, ...extra });
}

export function encodePostback(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
}

export function parsePostback(data: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of data.split('&')) {
    const [k, v = ''] = part.split('=');
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

const text = (t: string, extra: Node = {}): Node => ({ type: 'text', text: t || ' ', wrap: true, ...extra });

const row = (label: string, value: string): Node => ({
  type: 'box',
  layout: 'baseline',
  spacing: 'sm',
  contents: [text(label, { size: 'sm', color: GRAY, flex: 2 }), text(value, { size: 'sm', flex: 5 })],
});

const timeRange = (r: { start: string; end: string }) => `${r.start}〜${r.end}`;
const place = (r: { studio: string; room: string }) => `${r.studio}${r.room ? ' ' + r.room : ''}`;

export function practiceSummary(p: Pick<Practice, 'date' | 'start' | 'end' | 'studio' | 'room'>): string {
  return `${labelDate(p.date)} ${timeRange(p)} ${place(p)}`;
}

// ---------------------------------------------------------------- 確認カード

export interface ConfirmCardInput {
  draft: Draft;
  groups: Group[];
  practices: Practice[];
  appUrl: string;
}

export function confirmCard({ draft, groups, practices, appUrl }: ConfirmCardInput): LineMessage {
  const byId = new Map(practices.map((p) => [p.id, p]));
  const itemRows: Node[] = draft.items.map(({ reservation: r, kind, targetId }) => {
    const target = targetId ? byId.get(targetId) : undefined;
    const note = kind === 'extension' && target ? `${shortDate(target.date)} ${timeRange(target)}の予約情報の延長として更新（募集は出し直しません）` : '';
    return {
      type: 'box',
      layout: 'vertical',
      spacing: 'xs',
      contents: [
        text(`${labelDate(r.date)} ${timeRange(r)}`, { weight: 'bold' }),
        text(`${place(r)}　${r.fee != null ? yen(r.fee) : 'スタジオ代不明'}`, { size: 'sm' }),
        ...(note ? [text(note, { size: 'xs', color: GREEN })] : []),
      ],
    };
  });
  // 登録済み・終了した予約はカードに出さず、件数だけ添える
  const skipped = skippedNote(draft);
  if (skipped) itemRows.push(text(skipped, { size: 'xs', color: GRAY }));
  if (draft.items.length === 0 && draft.incomplete.length === 0) {
    itemRows.push(text('登録できる今後の予約情報はありませんでした。', { size: 'sm' }));
  }
  if (draft.incomplete.length > 0) {
    itemRows.push(
      text(`読み取れなかった項目がある予約情報が${draft.incomplete.length}件あります。「修正して登録」から入力してください。`, {
        size: 'sm',
        color: RED,
      }),
    );
  }
  const canRegister = draft.incomplete.length === 0 && draft.items.some((i) => i.kind !== 'duplicate');
  const canRecruit = canRegister && groups.length > 0 && draft.items.some((i) => i.kind === 'new');

  const defaultTargets = groups.filter((g) => draft.groups.includes(g.id));
  const buttons: Node[] = [];
  if (canRecruit && defaultTargets.length > 0) {
    const groupText = defaultTargets.map((g) => g.name).join('・');
    const shortName = [...groupText].length > 16 ? [...groupText].slice(0, 16).join('') + '…' : groupText;
    const directLabel = `${shortName}に登録して募集`;
    buttons.push({
      type: 'button',
      style: 'primary',
      color: GREEN,
      action: { type: 'postback', label: directLabel, data: encodePostback({ a: 'confirm', d: draft.id, r: '1' }), displayText: directLabel },
    });
    buttons.push({
      type: 'button',
      style: 'secondary',
      action: { type: 'uri', label: '内容・送り先を編集', uri: appLink(appUrl, { draft: draft.id, recruit: '1' }) },
    });
  } else if (canRecruit) {
    buttons.push({
      type: 'button',
      style: 'primary',
      color: GREEN,
      // 送り先が決まっていないときはアプリで選んでから送る
      action: { type: 'uri', label: '登録して募集', uri: appLink(appUrl, { draft: draft.id, recruit: '1' }) },
    });
  }
  if (canRegister) {
    buttons.push({
      type: 'button',
      style: canRecruit ? 'secondary' : 'primary',
      ...(canRecruit ? {} : { color: GREEN }),
      action: { type: 'postback', label: '登録のみ', data: encodePostback({ a: 'confirm', d: draft.id }), displayText: '登録のみ' },
    });
  } else {
    // 読み取れなかった項目があれば、アプリで直してから登録してもらう
    buttons.push({
      type: 'button',
      style: 'primary',
      color: GREEN,
      action: { type: 'uri', label: '修正して登録', uri: appLink(appUrl, { draft: draft.id }) },
    });
  }
  buttons.push({
    type: 'button',
    style: 'link',
    action: { type: 'postback', label: 'やめる', data: encodePostback({ a: 'discard', d: draft.id }), displayText: 'やめる' },
  });
  const note = !canRegister
    ? []
    : canRecruit && defaultTargets.length > 0
      ? [text('内容が正しければ1タップで登録して募集できます。送り先や内容を変えたいときは「内容・送り先を編集」を押してください。', { size: 'xs', color: GRAY })]
      : canRecruit
        ? [text('「登録して募集」ではアプリが開き、内容を確かめて予約情報ごとに送り先を選べます。', { size: 'xs', color: GRAY })]
        : groups.length > 0
          ? [text('グループへの募集は、登録したあとアプリの「募集」からもできます。', { size: 'xs', color: GRAY })]
          : [];

  return {
    type: 'flex',
    altText: '読み取った予約内容を確認してください',
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          text('予約内容の確認', { weight: 'bold', size: 'lg' }),
          ...itemRows,
          ...note,
        ],
      },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons },
    },
  };
}

// ---------------------------------------------------------------- 募集カード

export interface RecruitInput {
  practice: Practice;
  bookerName: string;
}

/** LINE のボタンのリンクに入れられる長さ */
const MAX_URI = 1000;
/** 1枚のカードに載せる練習の数と大きさ（LINE の上限は30KB。多すぎるとカードが送れない） */
const MAX_PER_CARD = 12;
const MAX_CARD_BYTES = 25_000;
/** カードに載せるメモの長さ（全文はアプリで見る） */
const MAX_MEMO = 40;

/** リンクの作り方。withKeys: 練習ごとの参加キー（?a=）を付け、グループの外で開いた人も見られるようにする（トークを選んで共有するとき） */
export interface LinkOptions {
  withKeys?: boolean;
}

/**
 * 募集の練習だけを並べた回答画面を開くリンク（?r=練習ID を練習の数だけ付ける）。
 * group があれば、開いた人をそのグループのメンバーとして覚えられるようグループIDと合言葉も付ける
 */
export function answerLink(
  appUrl: string,
  practices: (Pick<Practice, 'id'> & { joinKey?: string })[],
  group?: LinkGroup,
  opts: LinkOptions = {},
): string {
  const q = practices.map((p) => `r=${encodeURIComponent(p.id)}`);
  if (opts.withKeys) for (const p of practices) if (p.joinKey) q.push(`a=${encodeURIComponent(p.joinKey)}`);
  if (group?.key) q.push(`g=${encodeURIComponent(group.id)}`, `k=${encodeURIComponent(group.key)}`);
  return `${appUrl}${appUrl.includes('?') ? '&' : '?'}${q.join('&')}`;
}

/** 募集の1件分。日時・場所・予約者（広さ・料金・参加状況はアプリで見る） */
function recruitItem({ practice: p, bookerName }: RecruitInput, first: boolean): Node {
  return {
    type: 'box',
    layout: 'vertical',
    spacing: 'xs',
    margin: first ? 'lg' : 'xl',
    contents: [
      ...(first ? [] : [{ type: 'separator' }]),
      text(`${labelDate(p.date)}　${timeRange(p)}`, { weight: 'bold', size: 'md', margin: first ? 'none' : 'lg' }),
      row('場所', place(p)),
      row('予約者', bookerName),
      ...(p.max ? [row('上限人数', `${p.max}人`)] : []),
      ...(p.memo ? [row('メモ', [...p.memo].length > MAX_MEMO ? [...p.memo].slice(0, MAX_MEMO).join('') + '…' : p.memo)] : []),
    ],
  };
}

/** 「回答」のリンク（回答画面を開く）。1件でもリンクに入りきらない（スタジオ名が極端に長いなど）ときは、アプリのトップを開く */
function cardLink(items: RecruitInput[], appUrl: string, group?: LinkGroup, opts: LinkOptions = {}): string {
  const links = [answerLink(appUrl, items.map((c) => c.practice), group, opts), group?.key ? appLink(appUrl, { g: group.id, k: group.key }) : appUrl];
  return links.find((l) => l.length <= MAX_URI) ?? appUrl;
}

/** カードの UTF-8 での大きさ（Apps Script には TextEncoder が無いので数える） */
function bytes(m: LineMessage): number {
  let n = 0;
  for (const ch of JSON.stringify(m.contents)) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * 参加者募集のカード。その回に募集した練習を1枚に並べ、ボタンは「回答」だけ（開く画面は「回答」）。
 * 押すとアプリでその練習だけの回答画面が開く（グループのトークには何も流れない）
 */
function recruitCard(items: RecruitInput[], appUrl: string, group?: LinkGroup, opts: LinkOptions = {}): LineMessage {
  return {
    type: 'flex',
    altText: `参加者募集: ${items.map((c) => labelDate(c.practice.date)).join('・')}`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        contents: [text('参加者募集', { weight: 'bold', size: 'xl', color: GREEN }), ...items.map((c, i) => recruitItem(c, i === 0))],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: GREEN,
            action: { type: 'uri', label: '回答', uri: cardLink(items, appUrl, group, opts) },
          },
        ],
      },
    },
  };
}

/** 1回の募集につき1枚。練習が多くてリンクやカードに入りきらないときだけ、複数枚に分ける。group は送り先のグループ */
export function recruitMessages(items: RecruitInput[], appUrl: string, group?: LinkGroup, opts: LinkOptions = {}): LineMessage[] {
  const chunks: RecruitInput[][] = [];
  let cur: RecruitInput[] = [];
  for (const item of items) {
    const next = [...cur, item];
    const fits =
      next.length <= MAX_PER_CARD &&
      answerLink(appUrl, next.map((c) => c.practice), group, opts).length <= MAX_URI &&
      bytes(recruitCard(next, appUrl, group, opts)) <= MAX_CARD_BYTES;
    if (cur.length && !fits) {
      chunks.push(cur);
      cur = [item];
    } else cur = next;
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((c) => recruitCard(c, appUrl, group, opts));
}

// ---------------------------------------------------------------- 練習一覧（「練習」への応答）

export interface ListItem {
  practice: Practice;
  going: number;
}

/** group はグループでの「練習」への応答のときのグループ */
export function practiceListMessage(items: ListItem[], appUrl: string, group?: LinkGroup): LineMessage {
  if (items.length === 0) {
    return { type: 'text', text: `今後の予約情報はまだありません。\n${appUrl}` };
  }
  const shown = items.slice(0, 10);
  const rows: Node[] = shown.map(({ practice: p, going }) => ({
    type: 'box',
    layout: 'horizontal',
    spacing: 'sm',
    action: { type: 'uri', label: '詳細', uri: practiceLink(appUrl, p, group) },
    contents: [
      {
        type: 'box',
        layout: 'vertical',
        flex: 5,
        contents: [
          text(`${labelDate(p.date)} ${timeRange(p)}`, { size: 'sm', weight: 'bold' }),
          text(place(p), { size: 'xs', color: GRAY }),
        ],
      },
      // 上限があれば「1/12人」のように出す
      text(`${p.max ? `${going}/${p.max}` : going}人${p.status === '満員' ? ' 満員' : ''}`, {
        size: 'sm',
        flex: 2,
        align: 'end',
        gravity: 'center',
        color: p.status === '満員' ? RED : '#111111',
      }),
    ],
  }));
  if (items.length > shown.length) rows.push(text(`ほか${items.length - shown.length}件`, { size: 'xs', color: GRAY }));
  return {
    type: 'flex',
    altText: '今後の予約情報',
    contents: {
      type: 'bubble',
      body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [text('今後の予約情報', { weight: 'bold', size: 'lg' }), ...rows] },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'button', style: 'primary', color: GREEN, action: { type: 'uri', label: 'アプリを開く', uri: appUrl } }],
      },
    },
  };
}

// ---------------------------------------------------------------- テキスト通知

/** postback の data は300文字まで（練習IDにスタジオ名が入るので、長いと入りきらない） */
const MAX_POSTBACK = 300;

export interface WarningCardInput {
  practice: Practice;
  going: number;
  min: number;
  /** 「再募集」を出すグループ */
  groups: Group[];
  appUrl: string;
}

/**
 * キャンセル期限前のお知らせ（予約者の個別トークに送る）。
 * グループごとの「再募集」と、削除などをする「予約情報を開く」（「募集」の練習の画面）を付ける
 */
export function warningCard({ practice: p, going, min, groups, appUrl }: WarningCardInput): LineMessage {
  const remind: Node[] = groups
    .map((g) => ({ label: `${[...g.name].length > 20 ? [...g.name].slice(0, 20).join('') + '…' : g.name}に再募集`, data: encodePostback({ a: 'remind', p: p.id, g: g.id }) }))
    // 入りきらないボタンは出さない（カードごと送れなくなるので）
    .filter((b) => b.data.length <= MAX_POSTBACK)
    // ボタンの文字は40文字まで
    .map(({ label, data }) => ({ type: 'button', style: 'primary', color: GREEN, height: 'sm', action: { type: 'postback', label, data, displayText: label } }));
  const next = remind.length > 0 ? '再募集するか、キャンセルするか判断してください。' : 'キャンセルするか判断してください。';
  return {
    type: 'flex',
    altText: `参加は現在${going}人です（最低人数${min}人）: ${labelDate(p.date)}`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          text('キャンセル期限前のお知らせ', { weight: 'bold', size: 'lg', color: RED }),
          text(practiceSummary(p), { weight: 'bold', size: 'sm' }),
          text(`参加は現在${going}人です（最低人数${min}人）。まもなくキャンセル料がかかります。${next}`, { size: 'sm' }),
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          ...remind,
          // 削除は「募集」の練習の画面でするので、そこを開く
          { type: 'button', style: 'secondary', height: 'sm', action: { type: 'uri', label: '予約情報を開く', uri: appLink(appUrl, { manage: p.id }) } },
        ],
      },
    },
  };
}

export interface DayBeforeCardInput {
  practice: Practice;
  /** 「行く」の人の名前（ゲスト含む） */
  going: string[];
  /** 「未定」の人の名前 */
  maybe: string[];
  /** 1人あたり（人数が決まらないなどで出せないときは null） */
  perPerson: number | null;
  appUrl: string;
  /** 送り先のグループ（回答のリンクに付けて、開いた人をそのグループのメンバーとして覚える） */
  group?: LinkGroup;
}

/** 参加者の名前を並べる。多いときは途中までにして人数を添える */
const MAX_NAMES = 30;
function names(list: string[]): string {
  if (list.length === 0) return 'まだいません';
  const shown = list.slice(0, MAX_NAMES).join('、');
  return list.length > MAX_NAMES ? `${shown} ほか${list.length - MAX_NAMES}人` : shown;
}

/**
 * リマインドカード（前日のお知らせ）。開始の24時間前に、募集済のグループへ送る。
 * 場所・日時・スタジオ代・現在の参加者を載せ、回答し忘れている人が「回答」からそのまま答えられるようにする
 */
export function dayBeforeCard({ practice: p, going, maybe, perPerson, appUrl, group }: DayBeforeCardInput): LineMessage {
  // 料金は合計を大きく、1人あたりは小さく添える（人数が決まらないなど出せないときは合計だけ）
  // LINE は baseline の箱の中に箱を置けない（置くとカードごと送れない）ので、この行だけ horizontal にする
  const fee: Node = {
    type: 'box',
    layout: 'horizontal',
    spacing: 'sm',
    contents: [
      text('料金', { size: 'sm', color: GRAY, flex: 2 }),
      {
        type: 'box',
        layout: 'vertical',
        flex: 5,
        contents: [
          text(`合計 ${yen(p.fee)}`, { size: 'sm' }),
          ...(perPerson != null ? [text(`1人 ${yen(perPerson)}`, { size: 'xs', color: GRAY })] : []),
        ],
      },
    ],
  };
  return {
    type: 'flex',
    altText: `リマインド: ${practiceSummary(p)}`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          text('リマインド', { weight: 'bold', size: 'xl', color: GREEN }),
          text(`${labelDate(p.date)}　${timeRange(p)}`, { weight: 'bold', size: 'md' }),
          row('場所', place(p)),
          fee,
          { type: 'separator' },
          row(`行く ${going.length}人`, names(going)),
          ...(maybe.length > 0 ? [row(`未定 ${maybe.length}人`, names(maybe))] : []),
          text('まだ回答していない人は、下の「回答」から答えられます。', { size: 'xs', color: GRAY }),
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: GREEN,
            action: { type: 'uri', label: '回答', uri: cardLink([{ practice: p, bookerName: '' }], appUrl, group) },
          },
        ],
      },
    },
  };
}

/**
 * 回答画面の「グループに伝える」で、本人の発言としてグループに送る文。
 * 行く・保留・行かないを日付でまとめ、未回答は載せない。載せるものが無ければ null
 */
export function answerReport(items: { practice: Pick<Practice, 'date' | 'start'>; answer: Answer | null }[]): string | null {
  // 同じ日に練習が2つあるときだけ、開始時刻も付けて見分ける
  const label = (p: Pick<Practice, 'date' | 'start'>) =>
    items.filter((x) => x.practice.date === p.date).length > 1 ? `${labelDate(p.date)} ${p.start}` : labelDate(p.date);
  const pick = (a: Answer) =>
    items
      .filter((x) => x.answer === a)
      .sort((x, y) => (x.practice.date + x.practice.start).localeCompare(y.practice.date + y.practice.start))
      .map((x) => label(x.practice))
      .join('・');
  const going = pick('行く');
  const maybe = pick('保留');
  const notGoing = pick('行かない');
  const lines = [going && `○ ${going} 行きます`, maybe && `△ ${maybe} 未定です`, notGoing && `✕ ${notGoing} 行きません`].filter(Boolean);
  return lines.length ? ['回答しました', ...lines].join('\n') : null;
}

/**
 * 回答画面の「回答済み」タブで、回答を変更したときにグループに送る文。
 * 変更前と変更後の回答を明示し、どういう変更をしたかがわかるようにする。
 */
export function answerChangeReport(
  items: { practice: Pick<Practice, 'date' | 'start'>; from: Answer | null; to: Answer | null }[],
): string | null {
  if (items.length === 0) return null;

  // 日付ごとの件数を集計（同日に複数練習がある場合のみ開始時刻を併記）
  const dateCounts = new Map<string, number>();
  for (const it of items) {
    const d = it.practice.date;
    dateCounts.set(d, (dateCounts.get(d) ?? 0) + 1);
  }

  const label = (p: Pick<Practice, 'date' | 'start'>) =>
    (dateCounts.get(p.date) ?? 0) > 1 ? `${labelDate(p.date)} ${p.start}` : labelDate(p.date);
  const text = (a: Answer | null) => (a === '行く' ? '行く' : a === '保留' ? '未定' : a === '行かない' ? '行かない' : '未回答');

  const lines = [...items]
    .sort((x, y) => (x.practice.date + x.practice.start).localeCompare(y.practice.date + y.practice.start))
    .map((x) => `・${label(x.practice)}: ${text(x.from)} → ${text(x.to)}`);

  return ['回答を変更しました', ...lines].join('\n');
}

export function reservationLabel(r: Reservation): string {
  return practiceSummary(r);
}

/** 予約情報が削除されたときに、募集済グループへ送るメッセージ */
export function practiceCancellationMessage(
  p: Pick<Practice, 'date' | 'start' | 'end' | 'studio' | 'room' | 'memo'>,
  bookerName?: string,
): LineMessage {
  const lines = [
    '【予約の削除連絡】',
    '以下の予約情報が削除されました。',
    '',
    `日時: ${labelDate(p.date)} ${timeRange(p)}`,
    `場所: ${place(p)}`,
  ];
  if (bookerName) lines.push(`予約者: ${bookerName}`);
  if (p.memo) lines.push(`メモ: ${p.memo}`);
  return {
    type: 'text',
    text: lines.join('\n'),
  };
}

export interface DailySummaryEntry {
  practice: Pick<Practice, 'id' | 'date' | 'start' | 'end' | 'studio' | 'room'>;
  goingCount: number;
  changes: { name: string; answer: Answer; prevAnswer?: Answer }[];
}

const SUMMARY_ANSWER_TEXT: Record<Answer, string> = {
  行く: '○',
  保留: '△',
  行かない: '✕',
};

/** 予約者宛ての1日1回の回答変更サマリーメッセージ */
export function dailySummaryMessage(entries: DailySummaryEntry[], appUrl: string): LineMessage {
  const blocks = entries.map((e) => {
    const header = `■ ${practiceSummary(e.practice)}（現在 ${e.goingCount}人）`;
    const rows = e.changes.map((c) =>
      c.prevAnswer && c.prevAnswer !== c.answer
        ? `  ・${c.name}: ${SUMMARY_ANSWER_TEXT[c.prevAnswer]} → ${SUMMARY_ANSWER_TEXT[c.answer]}`
        : `  ・${c.name}: ${SUMMARY_ANSWER_TEXT[c.answer]}`,
    );
    return [header, ...rows].join('\n');
  });
  return {
    type: 'text',
    text: ['【回答の更新まとめ】', ...blocks, '', appUrl].join('\n'),
  };
}
