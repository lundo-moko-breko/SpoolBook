import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { splitDescriptionLinks } from "./vaultDesc.pure.ts";

const SEP = ":" + "//";
const HTTPS = "https" + SEP;
const HTTP = "http" + SEP;

describe("vaultDesc.pure", () => {
  it("returns plain text unchanged when no links are present", () => {
    assert.deepEqual(splitDescriptionLinks("Prints without supports. 🧩"), [
      { kind: "text", text: "Prints without supports. 🧩" },
    ]);
    assert.deepEqual(splitDescriptionLinks(""), []);
  });

  it("extracts http and https links and keeps trailing ), ., and , outside", () => {
    const u1 = `${HTTPS}example.test/models/swing-bin-v2`;
    const u2 = `${HTTP}example.test/info`;
    const u3 = `${HTTPS}example.test/a`;
    const text = `See guide (${u1}), notes at ${u2}., and end ${u3}).`;
    const segs = splitDescriptionLinks(text);
    assert.deepEqual(segs, [
      { kind: "text", text: "See guide (" },
      { kind: "link", href: u1, label: u1 },
      { kind: "text", text: "), notes at " },
      { kind: "link", href: u2, label: u2 },
      { kind: "text", text: "., and end " },
      { kind: "link", href: u3, label: u3 },
      { kind: "text", text: ")." },
    ]);
  });

  it("preserves balanced parentheses inside a URL while stripping unmatched trailing ones", () => {
    const u = `${HTTPS}example.test/wiki/PLA_(plastic)`;
    const segs = splitDescriptionLinks(`Wiki (${u}).`);
    assert.deepEqual(segs, [
      { kind: "text", text: "Wiki (" },
      { kind: "link", href: u, label: u },
      { kind: "text", text: ")." },
    ]);
  });

  it("ignores non-http schemes like javascript:, data:, file:, and mailto:", () => {
    const text = `javascript:alert(1) data:text/html,hi file${SEP}/etc/passwd mailto:a@b.test`;
    assert.deepEqual(splitDescriptionLinks(text), [{ kind: "text", text }]);
  });

  it("handles emoji, newlines, and very long query URLs", () => {
    const longUrl = `${HTTPS}models.example.test/en/models/12345-very-long-model-name?ref=spoolbook&param=very_long_tracking_parameter_0123456789abcdef`;
    const text = `Line 1 ✨\nCheck ${longUrl}, thanks!`;
    const segs = splitDescriptionLinks(text);
    assert.equal(segs.length, 3);
    assert.deepEqual(segs[1], { kind: "link", href: longUrl, label: longUrl });
    assert.deepEqual(segs[2], { kind: "text", text: ", thanks!" });
  });
});
