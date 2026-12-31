/** LINE内アプリ・参加リンクページと Apps Script の間のやり取りの型 */
import type {
  Answer,
  AttendeeKind,
  CancelRule,
  Draft,
  DraftItem,
  FeeRule,
  FeedbackStatus,
  Group,
  Member,
  Practice,
  Reservation,
  Settings,
  StudioDef,
  Via,
} from './types';

export interface AttendeeView {
  participant: string;
  name: string;
  kind: AttendeeKind;
  via: Via;
  answer: Answer;
  addedByName: string | null;
  canRemove: boolean;
  /** 回答の更新日時（ISO文字列。出欠シートの更新日時） */
  updatedAt?: string;
}

export interface PracticeView {
  practice: Omit<Practice, 'joinKey'>;
  bookerName: string;
  groupNames: string[];
  going: AttendeeView[];
  /** 保留（まだ決めていない） */
  maybe: AttendeeView[];
  notGoing: AttendeeView[];
  goingCount: number;
  perPerson: number | null;
  myAnswer: Answer | null;
  /** 自分が答えたか、ゲストを足した練習か */
  involved: boolean;
  canEdit: boolean;
  joinUrl: string | null;
  icsUrl: string;
  googleCalendarUrl: string;
}

export interface FeedbackView {
  id: string;
  name: string;
  text: string;
  status: FeedbackStatus;
  reply: string;
  createdAt: string;
  mine: boolean;
  canDelete: boolean;
}

/**
 * 管理者が見え方を確かめるための切り替え。
 * self: 自分（管理者）、member: 自分を一般メンバーとして、test: 確認用の予約者アカウント「admin」として操作する
 */
export type ActAs = 'self' | 'member' | 'test';
export const ACT_AS: ActAs[] = ['self', 'member', 'test'];
/** 確認用の予約者アカウントのID（LINEのユーザーではないので、このIDには何も届かない） */
export const TEST_MEMBER_ID = 'test:admin';

export interface MeView {
  member: Member;
  groups: Group[];
  settings: Settings;
  /** いまどのアカウントとして操作しているか */
  actAs: ActAs;
  /** 本当は管理者で、切り替えられる */
  canSwitch: boolean;
}

export interface NewPracticeInput extends Reservation {
  max: number | null;
  min: number | null;
  memo: string;
  /** この予約だけの募集先。無ければ登録全体の募集先（createPractices の groups）を使う */
  groups?: string[];
  cancelAt?: string | null;
  remindAt?: string | null;
}

export interface ParseResult {
  items: DraftItem[];
  incomplete: Partial<Reservation>[];
  pastCount: number;
  duplicateCount: number;
}

export interface CreateResult {
  created: string[];
  extended: string[];
  skipped: string[];
  /** 募集を送れたグループ */
  recruited?: string[];
  /** 募集を送れなかったグループ（練習の送り先からは外してある） */
  notRecruited?: string[];
  /** 登録後の練習一覧（アプリが取り直さずに表示を更新できるように） */
  practices?: PracticeView[];
}

export type PracticePatch = Partial<Pick<Practice, 'start' | 'end' | 'room' | 'fee' | 'max' | 'min' | 'memo' | 'feeOverride' | 'cancelAt' | 'remindAt'>>;

export interface HomeView {
  me: MeView;
  practices: PracticeView[];
}

export interface ApiActions {
  me: { params: Record<string, never>; result: MeView };
  /** 起動時に1回で取る（自分の情報と今後の練習の一覧） */
  /** group と key は、グループのカードから開いたとき（先にそのグループのメンバーとして覚えてから一覧を返す） */
  /** access: トークを選んで共有したカードのリンクに付いた参加キー（?a=）。合う予約情報をしばらく見られるようにする */
  home: { params: { group?: string; key?: string; access?: string[] }; result: HomeView };
  listPractices: { params: Record<string, never>; result: PracticeView[] };
  getPractice: { params: { id: string }; result: PracticeView };
  /** グループのカードから開いたとき。グループの合言葉が合えば、開いた人をそのグループのメンバーとして覚える */
  openedFromGroup: { params: { group: string; key: string }; result: null };
  rsvp: { params: { id: string; answer: Answer }; result: PracticeView };
  addGuest: { params: { id: string; name: string }; result: PracticeView };
  removeAttendance: { params: { id: string; participant: string }; result: PracticeView };
  appendMemo: { params: { id: string; text: string }; result: PracticeView };
  /** スクショ（images、MAX_SCREENSHOTS 枚まで）か予約内容の文章（text）から予約を読み取る */
  parseReservations: { params: { images?: { mimeType: string; data: string }[]; text?: string }; result: ParseResult };
  getDraft: { params: { id: string }; result: Draft | null };
  classify: { params: { reservations: Reservation[] }; result: DraftItem[] };
  createPractices: { params: { items: NewPracticeInput[]; groups: string[]; draftId?: string }; result: CreateResult };
  updatePractice: { params: { id: string; patch: PracticePatch }; result: PracticeView };
  /** 予約情報を削除する。notifyGroups が true のとき、募集済のグループに削除の連絡を送る。結果は削除後の全予約情報一覧 */
  deletePractice: { params: { id: string; notifyGroups?: boolean }; result: PracticeView[] };
  /** 登録済みの練習の募集を、まだ送っていないグループに流す */
  recruitPractice: { params: { id: string; groups: string[] }; result: PracticeView };
  /** 選んだグループ（募集済・未募集を問わず、本人が入っているグループ）に、まとめて再募集を送る */
  remindPractice: { params: { id: string; groups: string[] }; result: PracticeView };
  /** 選んだ予約情報を、選んだグループ（本人が入っているグループ）にまとめて再募集する。グループごとに1枚のカードで送り、送ったグループ名を返す */
  remindPractices: { params: { ids: string[]; groups: string[] }; result: string[] };
  setDisplayName: { params: { name: string }; result: Member };
  setDefaultGroups: { params: { groups: string[] }; result: Member };
  setSummaryTime: { params: { time: string }; result: Member };
  listMembers: { params: Record<string, never>; result: Member[] };
  updateMember: { params: { userId: string; patch: Partial<Pick<Member, 'name' | 'role' | 'defaultGroups' | 'groups'>> }; result: Member };
  listFeedback: { params: Record<string, never>; result: FeedbackView[] };
  postFeedback: { params: { text: string }; result: FeedbackView[] };
  updateFeedback: { params: { id: string; status?: FeedbackStatus; reply?: string }; result: FeedbackView[] };
  deleteFeedback: { params: { id: string }; result: FeedbackView[] };
  updateSettings: {
    params: { studios?: StudioDef[]; fees: FeeRule[]; cancelRules: CancelRule[]; minDefault: number; roundUnit: number };
    result: Settings;
  };
}

export type ApiAction = keyof ApiActions;

export interface JoinView {
  id: string;
  date: string;
  start: string;
  end: string;
  studio: string;
  room: string;
  /** 部屋の広さなどの補足 */
  roomInfo: string | null;
  memo: string;
  status: Practice['status'];
  goingCount: number;
  perPerson: number | null;
  /** 参加リンクで回答した本人の回答（participant を渡したとき） */
  myAnswer: Answer | null;
}

export interface JoinActions {
  get: { params: { id: string; key: string; participant?: string }; result: JoinView };
  answer: {
    params: { id: string; key: string; name: string; answer: Answer; participant?: string };
    result: JoinView & { participant: string };
  };
}

export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: string };

/** 1回に読み取れるスクショの枚数（アプリでも Bot でも同じ）。多いと読み間違いが増え、読み取りにも時間がかかる（Bot は縮めずに送るので、Gemini に送れる量も超えやすい） */
export const MAX_SCREENSHOTS = 3;
