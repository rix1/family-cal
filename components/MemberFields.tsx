import { TextField } from "@/components/TextField.tsx";
import type { ValidationError } from "@/lib/validation.ts";

export interface MemberMistakes {
  name?: string;
  email?: string;
  /** Not about any one field. */
  form?: string;
}

/** What to correct in a member's name or address, for the field it is about. */
export function memberMistakes(error: ValidationError): MemberMistakes {
  if (error.key === "validation.nameRequired") return { name: "Write a name." };
  if (error.key === "validation.email") {
    return { email: "This is not a complete email address. It should look like kari@example.com." };
  }
  return { form: error.message };
}

export function MemberFields(
  { typed, mistakes, emailHint }: {
    typed: { name: string; email: string };
    mistakes: MemberMistakes;
    emailHint: string;
  },
) {
  return (
    <>
      {mistakes.form && <p role="alert" class="text-danger">{mistakes.form}</p>}
      <TextField
        name="name"
        label="Name"
        value={typed.name}
        error={mistakes.name}
        required
        autocomplete="off"
        focus={Boolean(mistakes.name)}
      />
      <TextField
        name="email"
        type="email"
        label="Email (optional)"
        value={typed.email}
        hint={emailHint}
        error={mistakes.email}
        autocomplete="off"
        focus={Boolean(mistakes.email && !mistakes.name)}
      />
    </>
  );
}
