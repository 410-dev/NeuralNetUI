import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * Lets a unit test import server modules written for the bundler: imports without an extension, and TypeScript that
 * Node's type stripping refuses (parameter properties). Import this before the module under test.
 */
const root = new URL("../../", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    const target = specifier.startsWith("@/") ? root + specifier.slice(2) : specifier;
    try { return next(target, context); }
    catch (error) {
      if (!/^(\.{1,2}\/|file:)/.test(target) || /\.[cm]?[jt]s$/.test(target)) throw error;
      try { return next(`${target}.ts`, context); } catch { return next(`${target}/index.ts`, context); }
    }
  },
  load(url, context, next) {
    if (url.startsWith(root) && url.endsWith(".json")) return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
    if (!url.startsWith(root) || url.includes("/node_modules/") || !url.endsWith(".ts")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { fileName: fileURLToPath(url), compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, inlineSourceMap: true } });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
