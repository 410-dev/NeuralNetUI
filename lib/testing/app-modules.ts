import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

/**
 * Lets a unit test import server modules the way Next.js bundles them: "@/lib/x", "./x" without an extension, and the
 * TypeScript that Node does not strip by itself. Import this first, then load the module with a dynamic import.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const withExtension = (target: string) => ["", ".ts", ".tsx", ".js", "/index.ts"].map(end => target + end).find(file => /\.\w+$/.test(file) && existsSync(file));

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/node_modules/")) return next(specifier, context);
    const from = context.parentURL?.startsWith("file:") ? path.dirname(fileURLToPath(context.parentURL)) : root;
    const local = specifier.startsWith("@/") ? path.join(root, specifier.slice(2)) : /^\.\.?\//.test(specifier) ? path.resolve(from, specifier) : undefined;
    const found = local && withExtension(local);
    if (found) return next(pathToFileURL(found).href, context);
    return next(/^next\/\w+$/.test(specifier) ? `${specifier}.js` : specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && url.endsWith(".json") && !url.includes("/node_modules/")) return { format: "module", source: `export default ${ts.sys.readFile(fileURLToPath(url))}`, shortCircuit: true };
    if (!/\.tsx?$/.test(url) || url.includes("/node_modules/")) return next(url, context);
    const source = ts.sys.readFile(fileURLToPath(url)) ?? "";
    const { outputText } = ts.transpileModule(source, { fileName: fileURLToPath(url), compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, inlineSourceMap: true } });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
