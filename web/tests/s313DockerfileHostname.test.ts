// Lesson S249 (AA-935 #15), guard S313: Fargate sets HOSTNAME to the task's hostname at run time, overriding the
// Dockerfile ENV, and the Next standalone server binds to HOSTNAME, so it listens on the private IP only and the
// 127.0.0.1 health check fails. The start command must force HOSTNAME=0.0.0.0 before it loads server.js.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DOCKERFILE = readFileSync(path.resolve(__dirname, "..", "Dockerfile"), "utf8");

/** The image's start command: the last top-level CMD (a HEALTHCHECK's CMD is indented on its continuation line). */
function startCommand(dockerfile: string): string[] | null {
  const lines = dockerfile.split("\n").filter((line) => /^CMD\s/.test(line));
  if (lines.length === 0) return null;
  const json = lines[lines.length - 1].replace(/^CMD\s+/, "").trim();
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((part) => typeof part === "string") ? parsed : null;
  } catch {
    return null; // shell form: Fargate's HOSTNAME would win
  }
}

/** True when the command is `node -e "process.env.HOSTNAME='0.0.0.0'; ... require('./server.js')"`. */
function forcesAllInterfaces(command: string[] | null): boolean {
  if (!command || command.length !== 3 || command[0] !== "node" || command[1] !== "-e") return false;
  const script = command[2];
  const force = script.search(/process\.env\.HOSTNAME\s*=\s*["']0\.0\.0\.0["']/);
  const load = script.search(/require\(\s*["']\.\/server\.js["']\s*\)/);
  return force >= 0 && load > force;
}

describe("S313 Next standalone start command (lesson S249)", () => {
  it("this app's Dockerfile forces HOSTNAME=0.0.0.0 before it loads server.js", () => {
    expect(forcesAllInterfaces(startCommand(DOCKERFILE))).toBe(true);
  });

  it("refuses the plain node server.js start and a HOSTNAME set after the load", () => {
    expect(forcesAllInterfaces(startCommand('CMD ["node", "server.js"]\n'))).toBe(false);
    expect(forcesAllInterfaces(startCommand("CMD node server.js\n"))).toBe(false);
    const late = `CMD ["node", "-e", "require('./server.js'); process.env.HOSTNAME='0.0.0.0'"]\n`;
    expect(forcesAllInterfaces(startCommand(late))).toBe(false);
  });

  it("reads the start CMD, not the HEALTHCHECK's", () => {
    const text = [
      "HEALTHCHECK --interval=30s \\",
      `    CMD ["node", "-e", "process.env.HOSTNAME='0.0.0.0'; require('./server.js')"]`,
      'CMD ["node", "server.js"]',
      "",
    ].join("\n");
    expect(forcesAllInterfaces(startCommand(text))).toBe(false);
  });
});
