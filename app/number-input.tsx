"use client";

import { useState, type InputHTMLAttributes } from "react";

/**
 * A number that counts once it is finished: what is typed stays as typed, and the value is taken, brought into its
 * range, on Enter or on leaving the field. An emptied field goes back to the last value.
 */
export function NumberInput({ value, min = -Infinity, max = Infinity, integer = false, onCommit, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur" | "onKeyDown" | "min" | "max" | "type"> & {
  value: number; min?: number; max?: number; integer?: boolean; onCommit: (value: number) => void;
}) {
  const [text, setText] = useState<string>();
  function commit() {
    if (text === undefined) return;
    setText(undefined);
    const number = Number(text);
    if (!text.trim() || !Number.isFinite(number)) return;
    const next = Math.min(max, Math.max(min, integer ? Math.round(number) : number));
    if (next !== value) onCommit(next);
  }
  return <input {...rest} type="number" min={Number.isFinite(min) ? min : undefined} max={Number.isFinite(max) ? max : undefined} value={text ?? value}
    onChange={event => setText(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === "Enter") commit(); }} />;
}
