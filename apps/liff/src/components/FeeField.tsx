import type { ComponentChildren } from 'preact';
import { FEE_ERROR, parseFee } from './pickLogic';

/** スタジオ代の入力欄。上下のボタンは出さず、数字でない入力はその場で知らせる。全角や「4,400円」は、欄を離れたときに 4400 にそろえる */
export function FeeField({ badge, value, onChange }: { badge?: ComponentChildren; value: string; onChange: (v: string) => void }) {
  const fee = parseFee(value);
  const wrong = fee === undefined;
  return (
    <label class="field">
      <span>スタジオ代 ¥{badge}</span>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="円"
        aria-invalid={wrong || undefined}
        value={value}
        onInput={(e) => onChange(e.currentTarget.value)}
        onBlur={() => {
          if (fee != null && String(fee) !== value) onChange(String(fee));
        }}
      />
      {wrong && (
        <p class="field-error" role="alert">
          {FEE_ERROR}
        </p>
      )}
    </label>
  );
}
