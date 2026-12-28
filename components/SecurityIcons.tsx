/**
 * The symbols people know from their phone, for the moments that ask for trust.
 * The passkey symbol is Google's Material Symbol (Apache 2.0), the others are
 * from Lucide (https://lucide.dev, ISC license). All are kept as they are:
 * something familiar reassures more than something of our own.
 */
function Icon({ paths, class: cls }: { paths: string[]; class: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      class={`shrink-0 ${cls}`}
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

interface Props {
  class?: string;
}

/** A person and a key, as phones and other sites show a passkey. */
export function PasskeyIcon({ class: cls = "size-6" }: Props) {
  return (
    <svg
      viewBox="0 -960 960 960"
      class={`shrink-0 ${cls}`}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M120-160v-112q0-34 17.5-62.5T184-378q62-31 126-46.5T440-440q20 0 40 1.5t40 4.5q-4 58 21 109.5t73 84.5v80H120ZM760-40l-60-60v-186q-44-13-72-49.5T600-420q0-58 41-99t99-41q58 0 99 41t41 99q0 45-25.5 80T790-290l50 50-60 60 60 60-80 80ZM440-480q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 66-47 113t-113 47Zm300 80q17 0 28.5-11.5T780-440q0-17-11.5-28.5T740-480q-17 0-28.5 11.5T700-440q0 17 11.5 28.5T740-400Z" />
    </svg>
  );
}

export function FaceIcon({ class: cls = "size-5" }: Props) {
  return (
    <Icon
      class={cls}
      paths={[
        "M3 7V5a2 2 0 0 1 2-2h2",
        "M17 3h2a2 2 0 0 1 2 2v2",
        "M21 17v2a2 2 0 0 1-2 2h-2",
        "M7 21H5a2 2 0 0 1-2-2v-2",
        "M8 14s1.5 2 4 2 4-2 4-2",
        "M9 9h.01",
        "M15 9h.01",
      ]}
    />
  );
}

export function FingerprintIcon({ class: cls = "size-5" }: Props) {
  return (
    <Icon
      class={cls}
      paths={[
        "M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4",
        "M14 13.12c0 2.38 0 6.38-1 8.88",
        "M17.29 21.02c.12-.6.43-2.3.5-3.02",
        "M2 12a10 10 0 0 1 18-6",
        "M2 16h.01",
        "M21.8 16c.2-2 .131-5.354 0-6",
        "M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2",
        "M8.65 22c.21-.66.45-1.32.57-2",
        "M9 6.8a6 6 0 0 1 9 5.2v2",
      ]}
    />
  );
}

/** A solid green tick, as beside anything verified. */
export function VerifiedIcon({ class: cls = "size-6" }: Props) {
  return (
    <span
      class={`grid shrink-0 place-items-center rounded-full bg-gc-green text-surface ${cls}`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        class="size-[62%]"
        fill="none"
        stroke="currentColor"
        stroke-width="3.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
    </span>
  );
}
