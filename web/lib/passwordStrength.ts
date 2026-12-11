// web/lib/passwordStrength.ts — AA-1276 slice 2: the simple strength meter under a new password (the own "Forgot
// password" page and the join page's "Choose your password"), as commercial sign-up pages show. Display only: it
// refuses nothing. What is enforced is the pool's minimum length and the common-password list, on the server
// (lib/passwordReset.ts, lib/firstPassword.ts). Client-safe (no Node API): the common-password list is checked only on
// the server, so a listed password can still read "good" here until the server refuses it.

export type Strength = "short" | "weak" | "fair" | "good" | "strong";

export const STRENGTHS: readonly Strength[] = ["short", "weak", "fair", "good", "strong"];

// The meter's bands (display heuristics, not limits): characters beyond the minimum and kinds of characters.
const LONGER = 4; // technical-constant: display band
const LONGEST = 10; // technical-constant: display band
const FEW_DISTINCT = 6; // technical-constant: display band ("aaaaaaaaaaaaaa1" reads weak)

/** How many kinds of characters: lower case, upper case, digits, anything else (spaces and symbols). */
function kinds(password: string): number {
  return [/\p{Ll}/u, /\p{Lu}/u, /\p{Nd}/u, /[^\p{Ll}\p{Lu}\p{Nd}]/u].filter((re) => re.test(password)).length;
}

/** The meter's reading of a password, given the pool's minimum length. */
export function passwordStrength(password: string, minLength: number): Strength {
  const length = [...password].length;
  if (length < minLength) return "short";
  if (new Set(password.toLowerCase()).size < FEW_DISTINCT) return "weak";
  let score = 0;
  if (length >= minLength + LONGER) score += 1;
  if (length >= minLength + LONGEST) score += 1;
  if (kinds(password) >= 3) score += 1;
  return score >= 2 ? "strong" : score === 1 ? "good" : "fair";
}
