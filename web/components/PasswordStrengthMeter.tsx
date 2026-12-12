// web/components/PasswordStrengthMeter.tsx — AA-1276 slice 2: the simple strength meter under a new password (four
// bars and a word), as commercial sign-up pages show. Display only (lib/passwordStrength.ts): the server enforces the
// pool's minimum length and the common-password list. Nothing is shown while the field is empty.
import { K, TYPE, space } from "@/app/_kit";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { passwordStrength, STRENGTHS, type Strength } from "@/lib/passwordStrength";

const COLOUR: Record<Strength, string> = {
  short: K.danger,
  weak: K.danger,
  fair: K.amber,
  good: K.success,
  strong: K.success,
};

export function PasswordStrengthMeter({ lang, password, minLength }: { lang: Lang; password: string; minLength: number }) {
  if (!password) return null;
  const strength = passwordStrength(password, minLength);
  const filled = STRENGTHS.indexOf(strength); // short 0 … strong 4 bars
  return (
    <div style={{ display: "grid", gap: space(1) }} data-testid="password-strength" data-strength={strength}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: space(1) }} aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <span key={i} style={{ height: 4, borderRadius: 2, background: i <= filled ? COLOUR[strength] : K.line }} />
        ))}
      </div>
      <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }} aria-live="polite">
        {t(lang, "strength.label")}: <span style={{ color: COLOUR[strength], fontWeight: 600 }}>{t(lang, `strength.${strength}` as MessageKey)}</span>
      </p>
    </div>
  );
}
