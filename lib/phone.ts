/**
 * Phone numbers. Stored as `+` and digits, which is what a phone needs to call
 * from any country. Eight digits without a country code count as Norwegian.
 */

/** Countries where people often write the 0 that is only dialled inside the country. */
const LEADING_ZERO = ["31", "32", "33", "358", "41", "43", "44", "46", "49"];

const NORWEGIAN = /^\+47[2-9]\d{7}$/;

/** The number to store, null when empty, or undefined when it can't be a phone number. */
export function normalizePhone(text: string): string | null | undefined {
  const written = text.trim();
  if (!written) return null;
  // Only digits and the marks people put between them.
  if (!/^\+?[\d\s()./\u2010-\u2013-]+$/.test(written)) return undefined;
  const international = /^(\+|\(?00)/.test(written);
  const digits = written.replace(/\(0\)/, international ? "" : "0").replace(/\D/g, "");
  if (!international) {
    const national = digits.length === 10 && digits.startsWith("47") ? digits.slice(2) : digits;
    const number = `+47${national}`;
    return NORWEGIAN.test(number) ? number : undefined;
  }
  let rest = written.startsWith("+") ? digits : digits.slice(2);
  const code = LEADING_ZERO.find((candidate) => rest.startsWith(`${candidate}0`));
  if (code) rest = code + rest.slice(code.length + 1);
  const number = `+${rest}`;
  if (number.startsWith("+47")) return NORWEGIAN.test(number) ? number : undefined;
  return /^\+[1-9]\d{6,14}$/.test(number) ? number : undefined;
}

export function isNorwegian(phone: string): boolean {
  return NORWEGIAN.test(phone);
}

/** Whether it may receive text messages: not a Norwegian landline. */
export function canText(phone: string): boolean {
  return !isNorwegian(phone) || /^\+47[49]/.test(phone);
}

/** Country codes are one, two or three digits long; these are the first two kinds. */
const SHORT_CODE = /^(?:[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;

/** For reading: "912 34 567", "22 12 34 56" or "+45 20 12 34 56". */
export function readablePhone(phone: string): string {
  const pairs = (digits: string) => digits.match(/\d{2}/g)!.join(" ");
  if (isNorwegian(phone)) {
    const digits = phone.slice(3);
    return canText(phone) ? digits.replace(/(\d{3})(\d{2})(\d{3})/, "$1 $2 $3") : pairs(digits);
  }
  const digits = phone.slice(1);
  const code = digits.match(SHORT_CODE)?.[0] ?? digits.slice(0, 3);
  const rest = digits.slice(code.length);
  if (code === "45" && rest.length === 8) return `+45 ${pairs(rest)}`;
  // Threes, without leaving a single digit at the end.
  return `+${code} ${rest.replace(/(\d{3})(?=\d{2})/g, "$1 ")}`;
}
