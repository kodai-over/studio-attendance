export interface InitialRouteOptions {
  /** 起動時のハッシュ（location.hash） */
  currentHash?: string;
  /** LINE内アプリ（LIFFブラウザ）での起動か */
  isInClient?: boolean;
}

/**
 * 起動時のURLパラメータ（?p= / ?r= / ?view= 等）から初期ハッシュルーティング先を解決する。
 * リッチメニューの「予約登録」（?view=register）や、募集カード・確認カードの遷移で使用される。
 * パラメータ指定がない場合は、LINE内・外部ブラウザを問わず統合された「予定」画面（`/`）を開く。
 */
export function resolveInitialHash(params: URLSearchParams, _opts?: InitialRouteOptions): string | undefined {
  const p = params.get('p');
  const manage = params.get('manage');
  const answers = params.getAll('r');
  const draft = params.get('draft');
  // ?view= はリッチメニューの「予約登録」（?view=register）や過去のリンクから各画面を開くのに使用
  const views: Record<string, string> = {
    home: '/',
    schedule: '/',
    register: '/register',
    recruit: '/recruit',
    mine: '/?tab=mine',
    answer: '/?tab=unanswered',
    feedback: '/feedback',
  };
  const viewKey = params.get('view') ?? '';
  const view = Object.prototype.hasOwnProperty.call(views, viewKey) ? views[viewKey] : undefined;

  // 優先順位: 回答画面(?r=) > 募集詳細(?manage=→統合詳細) > 予約詳細(?p=) > 下書き登録(?draft=) > メニューリンク(?view=)
  const paramHash = answers.length
    ? `/answer?${answers.map((id) => `r=${encodeURIComponent(id)}`).join('&')}`
    : manage
      ? `/p/${encodeURIComponent(manage)}`
      : p
        ? `/p/${encodeURIComponent(p)}${params.get('cal') ? '?cal=1' : ''}`
        : draft
          ? `/register?draft=${encodeURIComponent(draft)}${params.get('recruit') === '1' ? '&recruit=1' : ''}`
          : view;

  return paramHash || undefined;
}
