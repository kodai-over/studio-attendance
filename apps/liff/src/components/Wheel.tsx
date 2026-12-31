/**
 * 回して選ぶホイール（時刻・年月）。指・トラックパッドで回す、マウスでつかんで引く、押して選ぶ、↑↓ と数字キーで選ぶ、のどれでも使える。
 * HCJ Battle Suite のホイールと同じ操作にしている。値は、止まってから伝える（回す途中の開始時刻で、終了時刻が動かないように）
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

/** 1行の高さ。styles.css の .wheel-row と同じ */
const ROW = 40;
/** 端のない（ぐるぐる回る）ホイールで、同じ並びを繰り返す数。止まるたびに真ん中へ戻す */
const COPIES = 7;
/** マウスでこれより引いたら、押したのではなく、つかんで回しているとみなす（px） */
const GRAB = 4;
/** 離したあとに、勢いで進む分（ミリ秒） */
const COAST = 160;

export interface WheelItem {
  value: number;
  label: string;
}

export const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

export function Wheel({ label, items, value, loop, onChange }: { label: string; items: WheelItem[]; value: number; loop?: boolean; onChange: (value: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const n = items.length;
  const index = Math.max(0, items.findIndex((i) => i.value === value));
  /** いちばん新しい描画の値と伝え先（あとから動くタイマーが、古い値を使わないように） */
  const latest = useRef({ index, value, onChange });
  latest.current = { index, value, onChange };
  /** こちらから動かしている間の行き先 */
  const target = useRef<number | null>(null);
  /** こちらから動かし始めた時刻 */
  const movedAt = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const back = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const touching = useRef(false);
  const turning = useRef(false);
  const typed = useRef({ text: '', at: 0 });
  const mounted = useRef(false);
  const grab = useRef<{ y: number; top: number; moved: boolean; lastY: number; lastAt: number; speed: number } | null>(null);
  const grabbed = useRef(false);

  const moveTo = (to: number) => {
    const el = ref.current;
    if (!el) return;
    const now = target.current ?? Math.round(el.scrollTop / ROW);
    if (now % n === to) return;
    // いちばん近い、同じ値の行へ動かす
    const base = Math.floor(now / n) * n + to;
    const row = loop ? [base - n, base, base + n].reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a)) : to;
    target.current = row;
    turning.current = false;
    movedAt.current = Date.now();
    el.scrollTo({ top: row * ROW, behavior: smooth() });
    settleSoon();
  };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!mounted.current) {
      mounted.current = true;
      el.scrollTop = ((loop ? Math.floor(COPIES / 2) * n : 0) + index) * ROW;
      return;
    }
    if (!turning.current) moveTo(index);
  }, [index, loop, n]);

  const report = (el: HTMLDivElement) => {
    const item = items[((Math.round(el.scrollTop / ROW) % n) + n) % n];
    if (item && item.value !== latest.current.value) latest.current.onChange(item.value);
  };

  // 回っている途中で閉じても、見えていた値を取りこぼさない
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      clearTimeout(settle.current);
      clearTimeout(back.current);
      if (turning.current && el?.isConnected) report(el);
    };
  }, []);

  // 回っている途中でほかの所（「決定」など）を押したら、見えている値を先に伝える
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = ref.current;
      if (el && turning.current && target.current === null && e.target instanceof Node && !el.contains(e.target)) report(el);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, []);

  function settleSoon() {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const el = ref.current;
      if (!el || touching.current) return;
      // こちらから動かしている途中で一瞬止まっただけなら、着くまで待つ（途中の値を、選んだ値として扱わない）
      if (target.current !== null && Math.round(el.scrollTop / ROW) !== target.current && Date.now() - movedAt.current < 1500) return settleSoon();
      if (target.current === null) report(el);
      target.current = null;
      turning.current = false;
      el.classList.remove('is-grabbed');
      const middle = Math.floor(COPIES / 2);
      const copy = Math.floor(Math.round(el.scrollTop / ROW) / n);
      if (loop && Math.abs(copy - middle) > 1) el.scrollTop += (middle - copy) * n * ROW;
      // 選べない値で止まったら、受け入れられた値へ戻す
      back.current = setTimeout(() => moveTo(latest.current.index), 50);
    }, 150);
  }

  /** 押す・キーで選ぶ。回っている途中でも、選んだ値へ動かす */
  const choose = (next: number) => {
    turning.current = false;
    onChange(next);
  };
  const step = (delta: number) => {
    const next = loop ? (index + delta + n) % n : Math.min(n - 1, Math.max(0, index + delta));
    if (next !== index) choose(items[next].value);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1);
    else if (/^\d$/.test(e.key)) {
      // 続けて打った数字は、つなげて読む（1 → 13）。合う値がなければ、打った数字から読み直す
      const now = Date.now();
      const joined = (now - typed.current.at < 1500 ? typed.current.text : '') + e.key;
      const find = (text: string) => items.find((i) => i.value === Number(text));
      const text = find(joined) || (joined.length < 4 && items[0].value > 999) ? joined : e.key;
      typed.current = { text, at: now };
      const item = find(text);
      if (item) choose(item.value);
    } else return;
    e.preventDefault();
  };

  // 指やトラックパッドで触ったら、こちらから動かすのをやめる
  const release = () => {
    target.current = null;
  };
  const touchEnd = () => {
    touching.current = false;
    settleSoon();
  };
  const onPointerEnd = (e: PointerEvent) => {
    const g = grab.current;
    grab.current = null;
    const el = ref.current;
    if (!g?.moved || !el) return;
    touching.current = false;
    // 止めてから離したときは、勢いを付けない
    const coast = e.timeStamp - g.lastAt < 60 ? g.speed * COAST : 0;
    el.scrollTo({ top: Math.round((el.scrollTop + coast) / ROW) * ROW, behavior: smooth() });
    settleSoon();
  };

  return (
    <div
      ref={ref}
      class="wheel"
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuetext={items[index]?.label}
      aria-valuemin={items[0]?.value}
      aria-valuemax={items[n - 1]?.value}
      onScroll={() => {
        if (target.current === null) turning.current = true;
        settleSoon();
      }}
      onKeyDown={onKeyDown}
      onWheel={release}
      onPointerDown={(e) => {
        release();
        grabbed.current = false;
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        grab.current = { y: e.clientY, top: e.currentTarget.scrollTop, moved: false, lastY: e.clientY, lastAt: e.timeStamp, speed: 0 };
      }}
      onPointerMove={(e) => {
        const g = grab.current;
        if (!g) return;
        if (!g.moved) {
          if (Math.abs(e.clientY - g.y) < GRAB) return;
          g.moved = true;
          grabbed.current = true;
          touching.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          // 引いている間は、行に吸い付かせない
          e.currentTarget.classList.add('is-grabbed');
        }
        const passed = e.timeStamp - g.lastAt;
        if (passed > 0) g.speed = (g.lastY - e.clientY) / passed;
        g.lastY = e.clientY;
        g.lastAt = e.timeStamp;
        e.currentTarget.scrollTop = g.top + g.y - e.clientY;
      }}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(e) => {
        // つかんで引いたあとの click で、離した所の値を選ばない
        if (!grabbed.current) return;
        grabbed.current = false;
        e.stopPropagation();
      }}
      onTouchStart={() => {
        touching.current = true;
        release();
      }}
      onTouchEnd={touchEnd}
      onTouchCancel={touchEnd}
    >
      {Array.from({ length: (loop ? COPIES : 1) * n }, (_, row) => {
        const item = items[row % n];
        return (
          <div key={row} aria-hidden="true" class={`wheel-row${item.value === value ? ' is-on' : ''}`} onClick={() => choose(item.value)}>
            {item.label}
          </div>
        );
      })}
    </div>
  );
}

/** ホイールを横に並べる台。真ん中の、選んでいる行に帯を敷く */
export const Wheels = ({ children }: { children: ComponentChildren }) => <div class="wheels">{children}</div>;
