/**
 * A labelled text field for forms the server checks. What is wrong is said right
 * below the field, and read out with it when the field gets focus.
 */
export function TextField(
  { name, label, type = "text", value = "", hint, error, required = false, autocomplete, focus }: {
    name: string;
    label: string;
    type?: "text" | "email";
    value?: string;
    hint?: string;
    error?: string;
    required?: boolean;
    autocomplete?: string;
    /** Start here: set it on the first field with an error. */
    focus?: boolean;
  },
) {
  const id = `field-${name}`;
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ");
  return (
    <div class="grid gap-1.5">
      <label for={id} class="font-medium">{label}</label>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        required={required}
        autofocus={focus}
        autocomplete={autocomplete}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={describedBy || undefined}
        class={`input ${error ? "input-invalid" : ""}`}
      />
      {error && <p id={`${id}-error`} class="text-danger">{error}</p>}
      {hint && <p id={`${id}-hint`} class="text-sm leading-relaxed text-ink-3">{hint}</p>}
    </div>
  );
}
