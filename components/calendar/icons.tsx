const iconProps = {
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "1.4",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": true,
} as const;

/* Four-point spark marking milestone birthdays. */
export function SparkIcon({ class: cls = "size-3" }: { class?: string }) {
  return (
    <svg class={cls} {...iconProps}>
      <path d="M8 2.2 9.3 6.7 13.8 8 9.3 9.3 8 13.8 6.7 9.3 2.2 8 6.7 6.7Z" />
    </svg>
  );
}

/* Five-pip die for the family quiz — reads as "game", not "feature". */
export function DiceIcon({ class: cls = "size-4" }: { class?: string }) {
  return (
    <svg class={cls} {...iconProps}>
      <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.4" />
      <circle cx="5.4" cy="5.4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="10.6" cy="5.4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="5.4" cy="10.6" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="10.6" cy="10.6" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function SearchIcon({ class: cls = "size-4" }: { class?: string }) {
  return (
    <svg class={cls} {...iconProps} stroke-width="1.6">
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </svg>
  );
}

export function CalendarIcon({ class: cls = "size-4" }: { class?: string }) {
  return (
    <svg class={cls} {...iconProps}>
      <path d="M2.7 3.7h10.6v9.6H2.7zM2.7 6.5h10.6M5.4 2.2v2.6M10.6 2.2v2.6" />
    </svg>
  );
}

export function PlusIcon({ class: cls = "size-4" }: { class?: string }) {
  return (
    <svg class={cls} {...iconProps} stroke-width="1.8">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function ArrowUpIcon({ class: cls = "size-4" }: { class?: string }) {
  return (
    <svg class={cls} {...iconProps} stroke-width="1.6">
      <path d="M8 13V3M3.8 7.2 8 3l4.2 4.2" />
    </svg>
  );
}

/* Check mark for confirmed states. */
/* Event-type glyphs: cake, candle, rings, droplet, spark, pennant. */
export function TypeIcon({ type, class: cls = "size-4" }: { type: string; class?: string }) {
  if (type === "memorial") {
    return (
      <svg class={cls} {...iconProps}>
        <path d="M6.6 13.5V9.2c0-.4.3-.7.7-.7h1.4c.4 0 .7.3.7.7v4.3" />
        <path d="M4.5 13.5h7" />
        <path d="M8 6.6c1-.7 1-2 0-2.9-1 .9-1 2.2 0 2.9Z" />
      </svg>
    );
  }
  if (type === "anniversary" || type === "wedding") {
    return (
      <svg class={cls} {...iconProps}>
        <circle cx="6" cy="9.2" r="3.4" />
        <circle cx="10" cy="9.2" r="3.4" />
      </svg>
    );
  }
  if (type === "baptism") {
    return (
      <svg class={cls} {...iconProps}>
        <path d="M8 2.5C5.7 5.6 4.6 7.7 4.6 9.5a3.4 3.4 0 0 0 6.8 0c0-1.8-1.1-3.9-3.4-7Z" />
      </svg>
    );
  }
  if (type === "confirmation") {
    return (
      <svg class={cls} {...iconProps}>
        <path d="M8 2.2 9.3 6.7 13.8 8 9.3 9.3 8 13.8 6.7 9.3 2.2 8 6.7 6.7Z" />
      </svg>
    );
  }
  if (type === "other") {
    return (
      <svg class={cls} {...iconProps}>
        <path d="M4.2 13.8V2.5" />
        <path d="M4.2 2.8h7.3L9.6 5.4l1.9 2.6H4.2" />
      </svg>
    );
  }
  return (
    <svg class={cls} {...iconProps}>
      <path d="M3.2 13.5V9.9c0-.7.6-1.3 1.3-1.3h7c.7 0 1.3.6 1.3 1.3v3.6" />
      <path d="M1.8 13.5h12.4" />
      <path d="M8 8.6V6.4" />
      <path d="M8 4.8c.8-.5.8-1.6 0-2.3-.8.7-.8 1.8 0 2.3Z" />
    </svg>
  );
}
