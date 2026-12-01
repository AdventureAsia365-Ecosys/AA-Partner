// AA-1199: next/font/google only runs inside the Next.js compiler (it downloads the faces at build time). Under vitest
// (vitest.config.ts alias) every font loader returns the shape a layout reads: a variable class name and a style.
type FontOptions = { variable?: string };

function loader(family: string) {
  return (opts: FontOptions = {}) => ({
    className: `font-${family.toLowerCase()}`,
    variable: opts.variable ? `var-${opts.variable.replace(/^--/, "")}` : "",
    style: { fontFamily: family },
  });
}

export const Poppins = loader("Poppins");
export const Fahkwang = loader("Fahkwang");
export const JetBrains_Mono = loader("JetBrains Mono");
