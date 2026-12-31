import { NumberField, NumberValueInput } from '../components/NumberField';
import { NUMBER_ERROR, NUMBER_RULES, parseNumber } from '../components/numberLogic';
import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_STUDIOS, isAdmin, yen, type ActAs, type CancelRule, type FeeDays, type FeeRule, type Member, type Role, type StudioDef } from '@studio-attendance/shared';
import { api, setActAs } from '../api';
import { getProfile, logoutApp, type UserProfile } from '../liff';
import { Avatar, Icon, Spinner, Tabs, TopBar, go, useApp, useRunner } from '../ui';
import { clearGlobalDrafts } from './answerLogic';
import { syncPracticeNotices } from './homeLogic';
import { NoticeBell } from './List';
import { filterAvailableGroups } from './recruitLogic';

const ACT_AS_LABEL: Record<ActAs, string> = { self: '自分（管理者）', member: '自分（一般）', test: '確認用アカウント「admin」' };

/** 管理者が、参加者からの見え方を確かめるための切り替え */
function ActAsSwitch() {
  const { me, setMe, setPractices, toast } = useApp();
  const [run, busy] = useRunner();
  const change = async (v: ActAs) => {
    setActAs(v);
    clearGlobalDrafts();
    const home = await run(() => api('home'));
    if (!home) return;
    syncPracticeNotices(home.practices, home.me);
    setMe(home.me);
    setPractices(home.practices, true);
    toast(`${ACT_AS_LABEL[v]}として操作します`);
  };
  return (
    <>
      <div class="sec-head">見え方の確認</div>
      <div class="chips">
        {(['self', 'member', 'test'] as ActAs[]).map((v) => (
          <button class="chip" aria-pressed={me.actAs === v} disabled={busy} onClick={() => me.actAs !== v && change(v)}>
            {ACT_AS_LABEL[v]}
          </button>
        ))}
      </div>
      <p class="note">参加者からの見え方を確かめられます。アプリを閉じると管理者に戻ります</p>
    </>
  );
}

/** アカウントページ */
export function SettingsPage() {
  const { me, setMe } = useApp();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [name, setName] = useState(me.member.name);
  const [run, busy] = useRunner();
  const [editing, setEditing] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');

  const postFeedback = async (e: Event) => {
    e.preventDefault();
    if (!feedbackText.trim()) return;
    if (await run(() => api('postFeedback', { text: feedbackText }), '要望を送りました')) {
      setFeedbackText('');
    }
  };

  useEffect(() => {
    getProfile().then((p) => p && setProfile(p));
  }, []);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === me.member.name) {
      setEditing(false);
      return;
    }
    const m = await run(() => api('setDisplayName', { name: trimmed }), '表示名を変更しました');
    if (m) {
      setMe({ ...me, member: m });
      setEditing(false);
    }
  };

  const isBoss = isAdmin(me.member);
  const myGroups = filterAvailableGroups(me.groups, me.member.groups);
  const summaryTime = me.member.summaryTime ?? '12:00';
  const summaryEnabled = summaryTime !== 'off';
  const [lastSummaryTime, setLastSummaryTime] = useState(summaryEnabled ? summaryTime : '12:00');
  const [pickerOpen, setPickerOpen] = useState(false);
  const summaryPresets = ['09:00', '12:00', '18:00', '21:00'];
  const summaryHours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

  const toggleDefaultGroup = async (gid: string) => {
    const cur = me.member.defaultGroups;
    const next = cur.includes(gid) ? cur.filter((x) => x !== gid) : [...cur, gid];
    const m = await run(() => api('setDefaultGroups', { groups: next }), '普段の送り先を保存しました');
    if (m) setMe({ ...me, member: m });
  };

  const changeSummaryTime = async (time: string) => {
    if (time !== 'off') setLastSummaryTime(time);
    const m = await run(() => api('setSummaryTime', { time }), time === 'off' ? '通知をオフにしました' : `通知時刻を ${time} に設定しました`);
    if (m) {
      setMe({ ...me, member: m });
      setPickerOpen(false);
    }
  };

  return (
    <>
      <TopBar title="アカウント">
        <NoticeBell />
      </TopBar>

      <section class="profile">
        {profile?.pictureUrl ? (
          <img class="profile-avatar" src={profile.pictureUrl} alt="" onError={() => setProfile(null)} />
        ) : (
          <div class="profile-avatar" aria-hidden="true">
            {[...me.member.name.trim()][0] ?? '?'}
          </div>
        )}
        {editing ? (
          <form
            class="profile-edit"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <input type="text" value={name} maxLength={20} aria-label="表示名" autoFocus onInput={(e) => setName(e.currentTarget.value)} />
            <button class="round-btn" aria-label="保存" disabled={busy || !name.trim()}>
              <Icon name="check" size={20} />
            </button>
          </form>
        ) : (
          <div>
            <div class="profile-name">
              <span>{me.member.name}</span>
              <button class="icon-btn" aria-label="表示名を変更" onClick={() => setEditing(true)}>
                <Icon name="edit" size={18} />
              </button>
            </div>
            <div class="profile-sub">
              <span>LINEと連携済み</span>
              {isBoss && <span class="label">管理者</span>}
            </div>
          </div>
        )}
        {editing && (
          <button
            type="button"
            class="btn plain small"
            onClick={() => {
              setName(me.member.name);
              setEditing(false);
            }}
          >
            キャンセル
          </button>
        )}
      </section>

      {myGroups.length > 0 && (
        <section class="section">
          <div class="sec-head">普段の送り先</div>
          <div class="chips">
            {myGroups.map((g) => (
              <button
                key={g.id}
                type="button"
                class="chip"
                aria-pressed={me.member.defaultGroups.includes(g.id)}
                disabled={busy}
                onClick={() => toggleDefaultGroup(g.id)}
              >
                {g.name}
              </button>
            ))}
          </div>
        </section>
      )}

      <section class="section">
        <div class="sec-head">回答変更通知設定</div>
        <ul class="menu">
          <li>
            <div class="menu-row switch-row">
              <Icon name="bell" size={20} />
              <span class="grow">LINE通知</span>
              <button
                type="button"
                role="switch"
                class="switch"
                aria-checked={summaryEnabled}
                aria-label="回答変更のLINE通知"
                disabled={busy}
                onClick={() => changeSummaryTime(summaryEnabled ? 'off' : lastSummaryTime)}
              >
                <span class="switch-thumb" />
              </button>
            </div>
          </li>
          {summaryEnabled && (
            <li>
              <div class="menu-item notify-time-item">
                <div class="notify-time-head">
                  <span class="notify-time-label">通知時刻</span>
                </div>
                <div class="chips">
                  {summaryPresets.map((t) => (
                    <button
                      key={t}
                      type="button"
                      class="chip"
                      aria-pressed={summaryTime === t}
                      disabled={busy}
                      onClick={() => summaryTime !== t && changeSummaryTime(t)}
                    >
                      {t}
                    </button>
                  ))}
                  <button
                    type="button"
                    class="chip"
                    aria-pressed={pickerOpen || !summaryPresets.includes(summaryTime)}
                    aria-expanded={pickerOpen}
                    disabled={busy}
                    onClick={() => setPickerOpen(!pickerOpen)}
                  >
                    {summaryPresets.includes(summaryTime) ? '他の時刻' : `他の時刻（${summaryTime}）`}
                  </button>
                </div>
                {pickerOpen && (
                  <div class="hour-grid" role="group" aria-label="通知時刻を選ぶ">
                    {summaryHours.map((t) => (
                      <button
                        key={t}
                        type="button"
                        class="hour-cell"
                        aria-pressed={summaryTime === t}
                        disabled={busy}
                        onClick={() => changeSummaryTime(t)}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </li>
          )}
        </ul>
        <p class="note">回答の更新がある場合、設定した時刻にLINE通知が届きます</p>
      </section>

      <div class="sec-head">{isBoss ? '管理と要望' : '要望'}</div>
      <ul class="menu">
        {isBoss && (
          <li>
            <button class="menu-row" onClick={() => go('/admin')}>
              <Icon name="gear" size={22} />
              <span class="grow">管理画面</span>
              <Icon name="chevron" size={18} />
            </button>
          </li>
        )}
        <li>
          <details>
            <summary class="menu-row">
              <Icon name="chat" size={22} />
              <span class="grow">要望を送る</span>
              <Icon name="chevron" size={18} />
            </summary>
            <form class="menu-item" onSubmit={postFeedback}>
              <p class="note section-gap-bottom">{me.member.name} として、管理者だけに届きます</p>
              <textarea
                rows={4}
                maxLength={1000}
                value={feedbackText}
                aria-label="要望"
                placeholder="こうなったら便利、ここが使いにくい、など"
                onInput={(e) => setFeedbackText(e.currentTarget.value)}
              />
              <button class="btn primary block section-gap" disabled={busy || !feedbackText.trim()}>
                <Icon name="send" size={18} />
                送る
              </button>
            </form>
          </details>
        </li>
      </ul>

      {isBoss && me.canSwitch && <ActAsSwitch />}

      <ul class="menu section">
        <li>
          <button class="menu-row danger" onClick={() => confirm('ログアウトしますか？') && logoutApp()}>
            ログアウト
          </button>
        </li>
      </ul>
    </>
  );
}

type AdminTab = 'members' | 'studios' | 'fees';

/** 管理画面（タブ整理版） */
export function AdminPage() {
  const { me, setMe, toast } = useApp();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [tab, setTab] = useState<AdminTab>('members');
  const [run, busy] = useRunner();
  const [studios, setStudios] = useState<StudioDef[]>(me.settings.studios);
  const [fees, setFees] = useState<FeeRule[]>(me.settings.fees);
  // 料金表の見出し（スタジオ名）。入力の途中で行が別の見出しへ動かないよう、読み込み・保存したときの名前で分ける
  const [feeHeads, setFeeHeads] = useState<string[]>(() => me.settings.fees.map((f) => f.studio));
  const setFee = (i: number, patch: Partial<FeeRule>) => setFees(fees.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const [rules, setRules] = useState<CancelRule[]>(me.settings.cancelRules);
  const [minDefault, setMinDefault] = useState(String(me.settings.minDefault));
  const [roundUnit, setRoundUnit] = useState(String(me.settings.roundUnit));

  useEffect(() => {
    run(() => api('listMembers')).then((m) => m && setMembers(m));
  }, []);

  if (!isAdmin(me.member)) {
    return (
      <>
        <TopBar title="管理画面" back />
        <div class="empty">管理者だけが使えます</div>
      </>
    );
  }

  const saveMember = async (userId: string, patch: Partial<Pick<Member, 'role' | 'defaultGroups' | 'groups'>>) => {
    const m = await run(() => api('updateMember', { userId, patch }), '保存しました');
    if (m) setMembers((ms) => ms!.map((x) => (x.userId === userId ? m : x)));
  };

  const saveSettings = async () => {
    // どのタブから保存しても全部が送られるので、不正な値が1つでもあれば止める
    const bad =
      fees.some((f) => Number.isNaN(f.fee)) ? '30分あたり' :
      rules.some((r) => Number.isNaN(r.daysBefore)) ? 'キャンセル期限の「何日前」' :
      parseNumber(minDefault, NUMBER_RULES.minDefault) === undefined ? '最低人数の標準値' :
      parseNumber(roundUnit, NUMBER_RULES.roundUnit) === undefined ? '割り勘の切り上げ単位' : null;
    if (bad) return toast(`${bad}が${NUMBER_ERROR}`, true);
    const settings = await run(
      () => api('updateSettings', { studios, fees, cancelRules: rules, minDefault: parseNumber(minDefault, NUMBER_RULES.minDefault)!, roundUnit: parseNumber(roundUnit, NUMBER_RULES.roundUnit)! }),
      '設定を保存しました',
    );
    if (settings) {
      setMe({ ...me, settings });
      setStudios(settings.studios);
      setFees(settings.fees);
      setFeeHeads(settings.fees.map((f) => f.studio));
      setRules(settings.cancelRules);
    }
  };

  const groupNamesOf = (ids: string[]) => me.groups.filter((g) => ids.includes(g.id)).map((g) => g.name).join('、');

  const tabs = [
    { key: 'members' as const, label: 'メンバー', count: members?.length },
    { key: 'studios' as const, label: 'スタジオ', count: studios.length },
    { key: 'fees' as const, label: '料金・ルール' },
  ];

  return (
    <>
      <TopBar title="管理画面" back showTheme />

      <div class="tabs-head">
        <Tabs items={tabs} value={tab} onChange={setTab} />
      </div>

      {tab === 'members' && (
        <div>
          <div class="sec-head">
            登録グループ <span class="n">{me.groups.length}</span>
          </div>
          {me.groups.length === 0 ? (
            <p class="note">Botをグループに招待すると自動で登録されます</p>
          ) : (
            <>
              <ul class="menu">
                {me.groups.map((g) => (
                  <li key={g.id}>
                    <div class="menu-row">
                      <Icon name="people" size={20} />
                      <span class="grow">{g.name}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <p class="note">グループ名はLINEのグループ名と1時間ごとにそろえます</p>
            </>
          )}

          <div class="sec-head">メンバー</div>
          <p class="note">予約情報が見えるのは、予約者・送り先のメンバー・回答者・管理者です</p>

          {members == null ? (
            <Spinner />
          ) : (
            <ul class="menu">
              {members.map((m) => (
                <li key={m.userId}>
                  <details>
                    <summary class="menu-row">
                      <Avatar name={m.name} />
                      <span class="grow">
                        <span class="row-title">{m.name}</span>
                        <span class="row-sub">{groupNamesOf(m.groups) || '所属グループなし'}</span>
                      </span>
                      <span class="val">{m.role}</span>
                      <Icon name="chevron" size={18} />
                    </summary>
                    <div class="menu-item">
                      <label class="field">
                        <span>権限</span>
                        <select value={m.role} disabled={busy} onChange={(e) => saveMember(m.userId, { role: e.currentTarget.value as Role })}>
                          <option>一般</option>
                          <option>予約者</option>
                          <option>管理者</option>
                        </select>
                      </label>
                      {me.groups.length > 0 && (
                        <>
                          <div class="field-label">所属（発言や予約情報を開くと自動で付きます）</div>
                          <div class="chips">
                            {me.groups.map((g) => (
                              <label key={g.id} class="chip">
                                <input
                                  type="checkbox"
                                  checked={m.groups.includes(g.id)}
                                  disabled={busy}
                                  onChange={(e) =>
                                    saveMember(m.userId, {
                                      groups: e.currentTarget.checked ? [...m.groups, g.id] : m.groups.filter((x) => x !== g.id),
                                    })
                                  }
                                />
                                <span>{g.name}</span>
                              </label>
                            ))}
                          </div>

                          <div class="field-label">普段の送り先</div>
                          <div class="chips">
                            {me.groups.map((g) => (
                              <label key={g.id} class="chip">
                                <input
                                  type="checkbox"
                                  checked={m.defaultGroups.includes(g.id)}
                                  disabled={busy}
                                  onChange={(e) =>
                                    saveMember(m.userId, {
                                      defaultGroups: e.currentTarget.checked
                                        ? [...m.defaultGroups, g.id]
                                        : m.defaultGroups.filter((x) => x !== g.id),
                                    })
                                  }
                                />
                                <span>{g.name}</span>
                              </label>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === 'studios' && (
        <div>
          <StudioEditor studios={studios} onChange={setStudios} />
          <button class="btn primary block section" disabled={busy} onClick={saveSettings}>
            スタジオ・部屋の変更を保存
          </button>
        </div>
      )}

      {tab === 'fees' && (
        <div>
          <div class="sec-head">スタジオ代の料金表（30分あたり）</div>
          <p class="note">予約登録のときにスタジオ代を計算します。部屋が空欄なら全部屋、時間が空欄なら終日に使います</p>
          <ul class="menu">
            {[...new Set(feeHeads)].map((head) => (
              <li key={head}>
                <details open={head === ''}>
                  <summary class="menu-row">
                    <span class="grow">{head || '新しい料金ルール'}</span>
                    <span class="val">{feeHeads.filter((h) => h === head).length}件</span>
                    <Icon name="chevron" size={18} />
                  </summary>
                  <div class="fee-rules">
                    {fees.map((f, i) =>
                      feeHeads[i] !== head ? null : (
                        <details key={i} open={head === ''}>
                          <summary class="menu-row">
                            <span class="grow">
                              <span class="row-title">{f.room || '全部屋'}</span>
                              <span class="row-sub">
                                {f.days || '毎日'} {f.from && f.to ? `${f.from}–${f.to}` : '終日'}
                              </span>
                            </span>
                            <span class="fee">{Number.isNaN(f.fee) ? '—' : yen(f.fee)}</span>
                            <Icon name="chevron" size={16} />
                          </summary>
                          <div class="menu-item">
                            <div class="grid2">
                              <label class="field">
                                <span>スタジオ</span>
                                <input type="text" value={f.studio} onInput={(e) => setFee(i, { studio: e.currentTarget.value })} />
                              </label>
                              <label class="field">
                                <span>部屋</span>
                                <input type="text" placeholder="全部屋" value={f.room} onInput={(e) => setFee(i, { room: e.currentTarget.value })} />
                              </label>
                              <label class="field">
                                <span>曜日</span>
                                <select value={f.days ?? ''} onChange={(e) => setFee(i, { days: e.currentTarget.value as FeeDays })}>
                                  <option value="">毎日</option>
                                  <option value="平日">平日</option>
                                  <option value="土日祝">土日祝</option>
                                </select>
                              </label>
                              <label class="field">
                                <span>30分あたり ¥</span>
                                <NumberValueInput rule={NUMBER_RULES.unitFee} value={f.fee} onChange={(fee) => setFee(i, { fee })} />
                              </label>
                              <label class="field">
                                <span>開始</span>
                                <input type="text" inputMode="numeric" placeholder="例：17:00" value={f.from ?? ''} onInput={(e) => setFee(i, { from: e.currentTarget.value })} />
                              </label>
                              <label class="field">
                                <span>終了</span>
                                <input type="text" inputMode="numeric" placeholder="例：23:30" value={f.to ?? ''} onInput={(e) => setFee(i, { to: e.currentTarget.value })} />
                              </label>
                            </div>
                            <button
                              type="button"
                              class="btn danger block"
                              onClick={() => {
                                setFees(fees.filter((_, j) => j !== i));
                                setFeeHeads(feeHeads.filter((_, j) => j !== i));
                              }}
                            >
                              このルールを削除
                            </button>
                          </div>
                        </details>
                      ),
                    )}
                  </div>
                </details>
              </li>
            ))}
          </ul>
          <button
            class="btn plain section-gap"
            onClick={() => {
              setFees([...fees, { studio: '', room: '', days: '', from: '', to: '', fee: 0 }]);
              setFeeHeads([...feeHeads, '']);
            }}
          >
            <Icon name="plus" size={18} />
            料金ルールを追加
          </button>

          <div class="sec-head">キャンセル期限前のお知らせ</div>
          <p class="note">スタジオごとの無料キャンセル期限です。最低人数に届かないとき、期限の24時間前に予約者へお知らせが届きます</p>
          <section class="card">
            <div class="grid3 rule-cols grid-labels" aria-hidden="true">
              <span>スタジオ</span>
              <span>何日前</span>
              <span>時刻</span>
            </div>
            {rules.map((r, i) => (
              <div class="grid3 rule-cols" key={i}>
                <input
                  type="text"
                  placeholder="スタジオ名"
                  aria-label="スタジオ"
                  value={r.studio}
                  onInput={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, studio: e.currentTarget.value } : x)))}
                />
                <div>
                  <NumberValueInput
                    rule={NUMBER_RULES.daysBefore}
                    placeholder="日前"
                    aria-label="何日前"
                    value={r.daysBefore}
                    onChange={(daysBefore) => setRules(rules.map((x, j) => (j === i ? { ...x, daysBefore } : x)))}
                  />
                </div>
                <input
                  type="time"
                  aria-label="時刻"
                  value={r.time}
                  onInput={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, time: e.currentTarget.value } : x)))}
                />
              </div>
            ))}
            <button class="btn plain section-gap" onClick={() => setRules([...rules, { studio: '', daysBefore: 1, time: '10:00' }])}>
              <Icon name="plus" size={18} />
              キャンセルルールを追加
            </button>
          </section>

          <div class="sec-head">共通ルール</div>
          <section class="card">
            <div class="grid2">
              <NumberField label="最低人数の標準値" rule={NUMBER_RULES.minDefault} value={minDefault} onChange={setMinDefault} />
              <NumberField label="割り勘の切り上げ単位（円）" rule={NUMBER_RULES.roundUnit} value={roundUnit} onChange={setRoundUnit} />
            </div>
          </section>

          <button class="btn primary block section" disabled={busy} onClick={saveSettings}>
            料金・共通ルールの変更を保存
          </button>
        </div>
      )}
    </>
  );
}

/** スタジオと部屋の一覧。スタジオ側で部屋や広さが変わったら、ここで直す（コードの変更は要らない） */
function StudioEditor({ studios, onChange }: { studios: StudioDef[]; onChange: (s: StudioDef[]) => void }) {
  const setStudio = (i: number, patch: Partial<StudioDef>) => onChange(studios.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <>
      <div class="sec-head">スタジオと部屋</div>
      <p class="note">登録しておくと、予約登録のときに部屋や広さを選べます</p>
      <ul class="menu">
        {studios.map((s, i) => (
          <li key={i}>
            <details>
              <summary class="menu-row">
                <span class="grow">{s.name || '新しいスタジオ'}</span>
                <span class="val">{s.rooms.length}部屋</span>
                <Icon name="chevron" size={18} />
              </summary>
              <div class="menu-item">
                <label class="field">
                  <span>スタジオ名</span>
                  <input type="text" value={s.name} onInput={(e) => setStudio(i, { name: e.currentTarget.value })} />
                </label>
                <label class="field">
                  <span>表記ゆれ（カンマ区切り）</span>
                  <input
                  type="text"
                  value={s.aliases.join(', ')}
                  onInput={(e) =>
                    setStudio(i, {
                      aliases: e.currentTarget.value
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean),
                    })
                  }
                  />
                </label>
                <div class="field-label">部屋</div>
                {s.rooms.map((r, ri) => (
                  <div class="row section-gap-sm" key={ri}>
                    <input
                      type="text"
                      placeholder="部屋名（例: 202）"
                      value={r.name}
                      onInput={(e) =>
                        setStudio(i, {
                          rooms: s.rooms.map((x, j) => (j === ri ? { ...x, name: e.currentTarget.value } : x)),
                        })
                      }
                    />
                    <input
                      type="text"
                      placeholder="広さ（例: 30㎡）"
                      value={r.size}
                      onInput={(e) =>
                        setStudio(i, {
                          rooms: s.rooms.map((x, j) => (j === ri ? { ...x, size: e.currentTarget.value } : x)),
                        })
                      }
                    />
                    <button
                      type="button"
                      class="icon-btn"
                      aria-label="この部屋を削除"
                      onClick={() =>
                        setStudio(i, {
                          rooms: s.rooms.filter((_, j) => j !== ri),
                        })
                      }
                    >
                      <Icon name="x" size={18} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  class="btn plain section-gap"
                  onClick={() =>
                    setStudio(i, {
                      rooms: [...s.rooms, { name: '', size: '' }],
                    })
                  }
                >
                  <Icon name="plus" size={18} />
                  部屋を追加
                </button>
                <button
                  type="button"
                  class="btn danger block section-gap"
                  onClick={() => {
                    if (confirm(`${s.name}を削除しますか？`)) onChange(studios.filter((_, j) => j !== i));
                  }}
                >
                  このスタジオを削除
                </button>
              </div>
            </details>
          </li>
        ))}
      </ul>
      <div class="row spread section-gap">
        <button class="btn plain" onClick={() => onChange([...studios, { name: '', aliases: [], rooms: [] }])}>
          <Icon name="plus" size={18} />
          スタジオを追加
        </button>
        <button
          class="btn plain"
          onClick={() =>
            confirm('スタジオと部屋の一覧を初期値に戻しますか？') &&
            onChange(DEFAULT_STUDIOS.map((s) => ({ ...s, rooms: s.rooms.map((r) => ({ ...r })) })))
          }
        >
          初期値に戻す
        </button>
      </div>
    </>
  );
}
