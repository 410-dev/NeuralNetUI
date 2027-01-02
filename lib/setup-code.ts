import { randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AuthError, setupRequired } from "./auth";
import { dataDir } from "./database";

/**
 * Whoever creates the first account owns the server, and a new installation may already be reachable from the internet.
 * So the first account needs a code that only someone with access to the server can read: it is printed to the log and
 * kept in the data folder until it is used. NEURAL_CHAT_SETUP_CODE sets one instead, for automatic installations.
 */
const FILE = "setup-code.txt", LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const codeFile = () => path.join(/* turbopackIgnore: true */ dataDir, FILE);
const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

function setupCode() {
  const preset = process.env.NEURAL_CHAT_SETUP_CODE?.trim();
  if (preset) return preset;
  const read = () => readFileSync(/* turbopackIgnore: true */ codeFile(), "utf8").trim();
  try { const code = read(); if (plain(code).length >= 8) return code; rmSync(codeFile()); } catch { /* made below */ }
  const code = Array.from({ length: 12 }, (_, index) => `${index && index % 4 === 0 ? "-" : ""}${LETTERS[randomInt(LETTERS.length)]}`).join("");
  try { writeFileSync(/* turbopackIgnore: true */ codeFile(), `${code}\n`, { mode: 0o600, flag: "wx" }); return code; } catch { return read(); }
}

/** At the start of the server, while nobody has an account yet. */
export function announceSetupCode() {
  if (!setupRequired() || process.env.NEURAL_CHAT_SETUP_CODE?.trim()) return;
  console.log(`\n  NeuralNetUI has no account yet. To create the first one, open it in a browser and enter this setup code:\n\n      ${setupCode()}\n\n  (also in ${codeFile()})\n`);
}

export function assertSetupCode(given: unknown) {
  if (!setupRequired()) throw new AuthError("Initial setup is already complete.", 409);
  const expected = Buffer.from(plain(setupCode())), code = Buffer.from(plain(String(given ?? "")));
  if (code.length === expected.length && timingSafeEqual(code, expected)) return;
  throw new AuthError(`설정 코드를 입력해 주세요. 서버 로그와 데이터 폴더의 ${FILE} 파일에 있습니다. / Enter the setup code. It is in the server log and in ${FILE} in the data folder.`, 403, "setup-code");
}
export function forgetSetupCode() { rmSync(/* turbopackIgnore: true */ codeFile(), { force: true }); }
