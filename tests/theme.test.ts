import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

test("app icon uses the mytube ember mark", () => {
  const icon = readFileSync(resolve(root, "src/app/icon.svg"), "utf8");
  const publicIcon = readFileSync(resolve(root, "public/icon.svg"), "utf8");
  assert.match(icon, /#E24A2B/);
  assert.match(icon, /#FFF8F4/);
  assert.equal(icon, publicIcon);
});

test("space background assets are removed", () => {
  const layout = readFileSync(resolve(root, "src/app/layout.tsx"), "utf8");
  const css = readFileSync(resolve(root, "src/app/globals.css"), "utf8");
  assert.equal(layout.includes("SpaceBackground"), false);
  assert.equal(css.includes("space-star-background"), false);
  assert.match(css, /--accent: #e24a2b/);
  assert.match(css, /--canvas: #0d0b0a/);
});
