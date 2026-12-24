import { useState } from "preact/hooks";

interface Props {
  value: string;
  label?: string;
  /** What it says for a moment afterwards. */
  copiedLabel?: string;
}

export function CopyButton({ value, label = "Copy", copiedLabel = "Copied" }: Props) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" onClick={copy} class="btn btn-ghost shrink-0">
      {copied ? copiedLabel : label}
    </button>
  );
}
