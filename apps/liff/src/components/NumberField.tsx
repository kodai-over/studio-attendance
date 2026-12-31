import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { NUMBER_ERROR, parseNumber, type NumberRule } from '@studio-attendance/shared';

interface InputProps {
  rule: NumberRule;
  placeholder?: string;
  value: string;
  onChange: (v: string) => void;
  /** 誤りの文。渡さなければ、値だけを見て決める */
  error?: string;
  'aria-label'?: string;
}

/** 数値の入力欄（docs/design.md「数値の入力」）。上下のボタンは出さず、不正な値はその場で知らせる。欄を離れたときに、全角や「4,400円」を 4400 にそろえる */
export function NumberInput({ rule, placeholder, value, onChange, error, 'aria-label': label }: InputProps) {
  const n = parseNumber(value, rule);
  const wrong = error ?? (n === undefined ? NUMBER_ERROR : undefined);
  return (
    <>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={wrong ? true : undefined}
        value={value}
        onInput={(e) => onChange(e.currentTarget.value)}
        onBlur={() => {
          if (n != null && String(n) !== value) onChange(String(n));
        }}
      />
      {wrong && (
        <p class="field-error" role="alert">
          {wrong}
        </p>
      )}
    </>
  );
}

/** 名前の付いた数値の入力欄 */
export function NumberField({ label, badge, ...input }: InputProps & { label: string; badge?: ComponentChildren }) {
  return (
    <label class="field">
      <span>
        {label}
        {badge}
      </span>
      <NumberInput {...input} />
    </label>
  );
}

/** 値を数で持つ所（管理画面の料金表など）の入力欄。不正な間は NaN を渡すので、保存の前に確かめる */
export function NumberValueInput({ value, onChange, ...input }: Omit<InputProps, 'value' | 'onChange' | 'error'> & { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(Number.isNaN(value) ? '' : String(value));
  useEffect(() => {
    // 行の削除や保存で外から値が変わったら合わせる（打っている途中の書き方は変えない）
    if (!Number.isNaN(value) && parseNumber(text, input.rule) !== value) setText(String(value));
  }, [value]);
  return (
    <NumberInput
      {...input}
      value={text}
      onChange={(v) => {
        setText(v);
        onChange(parseNumber(v, input.rule) ?? NaN);
      }}
    />
  );
}
