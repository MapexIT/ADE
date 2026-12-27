import { useEffect, useState } from 'react';
import { inputClass } from '../Modal.tsx';

/**
 * A number the user types in peace: the text stays theirs while they type ("0.0" on the way to "0.05"), only a number
 * within the limits is passed on, and leaving the field shows what counts.
 */
export function NumberInput({ value, min, max, whole = false, optional = false, placeholder, label, className, onChange }: { value: number | null; min: number; max: number; whole?: boolean; /** Empty means none. */ optional?: boolean; placeholder?: string; label?: string; className?: string; onChange: (n: number | null) => void }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setText(value === null ? '' : String(value));
  }, [value, typing]);
  const read = (t: string): number | null | undefined => {
    if (!t.trim()) return optional ? null : undefined;
    const n = Number(t.replace(',', '.'));
    if (!Number.isFinite(n)) return undefined;
    return Math.min(max, Math.max(min, whole ? Math.round(n) : n));
  };
  return (
    <input
      type="text"
      inputMode={whole ? 'numeric' : 'decimal'}
      aria-label={label}
      className={`${inputClass} min-h-9 ${className ?? ''}`}
      placeholder={placeholder}
      value={text}
      onFocus={() => setTyping(true)}
      onChange={(e) => {
        setText(e.target.value);
        const n = read(e.target.value);
        if (n !== undefined) onChange(n);
      }}
      onBlur={() => setTyping(false)}
    />
  );
}
