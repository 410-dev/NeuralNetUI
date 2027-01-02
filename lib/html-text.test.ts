import assert from "node:assert/strict";
import test from "node:test";
import { htmlToText } from "./mcp-result.ts";
import { cleanHtml } from "./web-tools.ts";

const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Prices &amp; plans | Shop</title>
<style>.a>b{content:"<p>"}</style><script>if (a < b && c > d) document.write("<title>no</title>");</script></head>
<body class="[&>svg]:w-4"><!-- <p>hidden</p> --><svg viewBox="0 0 1 1"><title>Logo</title><path d="M0 0"/></svg>
<nav><a href="/a">Home</a><a href="https://x.example/b">Plans</a></nav>
<h1>Plans</h1><p>From <b>5&nbsp;€</b> a month, if 3 < 5.</p><img alt="a > b" src=x><br/>
<table><tr><td>Basic</td><td>5</td></tr></table><noscript>Turn on JavaScript</noscript><template><p>row</p></template></body></html>`;

test("a page keeps its title and words, without scripts, styles and markup", () => {
  assert.deepEqual(cleanHtml(page, 10_000), { title: "Prices & plans | Shop", text: "Prices & plans | Shop Home Plans Plans From 5 € a month, if 3 < 5. Basic 5", truncated: false });
  assert.equal(cleanHtml("<title>Cut off", 100).title, "");
  assert.deepEqual(cleanHtml("<p>abcdef</p>", 3), { title: "", text: "abc", truncated: true });
});

test("a mail keeps its lines and the addresses of its links", () => {
  const mail = `<html><head><title>T</title></head><body><div>Hi <a href="https://x.example/?a=1&amp;b=2" style="color:red"><span>confirm</span>
 here</a></div><ul><li>One</li><li>Two</li></ul><a href="mailto:a@b.example">a@b.example</a><a href="#top">Top</a><a name="x"></a></body></html>`;
  assert.equal(htmlToText(mail), "Hi confirm here (https://x.example/?a=1&b=2)\nOne\nTwo\na@b.example (mailto:a@b.example)Top");
});

test("hostile pages take no longer than others of their size", () => {
  const size = 1_000_000, filled = (piece: string) => piece.repeat(Math.ceil(size / piece.length));
  const started = performance.now();
  for (const piece of ["<", "<!--", "<script>", "<title>", "<style>", "<svg>", "</", "<a href=\"", "<a href='x", "<a x=\"\" ", "<a ", "&#", "&a", "<a href=x>", "<p a=", " \n"]) {
    cleanHtml(filled(piece), 40_000); htmlToText(filled(piece));
    cleanHtml(`<a ${filled("x=\"\" ")}>`, 40_000);
  }
  assert.ok(performance.now() - started < 40_000, `${performance.now() - started} ms`);
});
