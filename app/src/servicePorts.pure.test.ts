import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  describePortCheck,
  didAutoPortMove,
  formatPortLabel,
  movedPortNotice,
  validatePortInput,
  type HubPorts,
} from "./servicePorts.pure.ts";

describe("servicePorts.pure", () => {
  it("detects when automatic port moved to a fallback", () => {
    assert.equal(didAutoPortMove({ automatic: [7130, 7131], using: 7130, off: false }), false);
    assert.equal(didAutoPortMove({ automatic: [7130, 7131], using: 7131, off: false }), true);
    assert.equal(didAutoPortMove({ chosen: 8443, automatic: [7130, 7131], using: 8443, off: false }), false);
    assert.equal(didAutoPortMove({ automatic: [7132, 7133], using: undefined, off: true }), false);
  });

  it("formats a quiet moved-port notice only when a fallback port is active", () => {
    const normal: HubPorts = {
      hub: { automatic: [7130, 7131], using: 7130, off: false },
      bridge: { automatic: [7132, 7133], using: 7132, off: false },
      old: [],
      old_answering: [],
    };
    assert.equal(movedPortNotice(normal), null);

    const moved: HubPorts = {
      hub: { automatic: [7130, 7131], using: 7131, off: false },
      bridge: { automatic: [7132, 7133], using: 7132, off: false },
      old: [],
      old_answering: [],
    };
    const msg = movedPortNotice(moved);
    assert.ok(msg && msg.includes("7131") && msg.includes("7130"));
  });

  it("validates Hub and bridge port inputs", () => {
    assert.deepEqual(validatePortInput("auto"), { ok: true, value: "auto" });
    assert.deepEqual(validatePortInput(""), { ok: true, value: "auto" });
    assert.deepEqual(validatePortInput("8443"), { ok: true, value: 8443 });
    assert.equal(validatePortInput("off", { allowOff: false }).ok, false);
    assert.equal(validatePortInput("0", { allowOff: false }).ok, false);
    assert.deepEqual(validatePortInput("off", { allowOff: true }), { ok: true, value: "off" });
    assert.equal(validatePortInput("70000").ok, false);
    assert.equal(validatePortInput("abc").ok, false);
    assert.equal(validatePortInput("7132", { otherPort: 7132 }).ok, false);
  });

  it("formats port labels and check descriptions", () => {
    assert.equal(formatPortLabel({ automatic: [7132], off: true }), "Off");
    assert.equal(formatPortLabel({ chosen: 9000, automatic: [7130], using: 9000, off: false }), "Port 9000 (chosen)");
    assert.equal(formatPortLabel({ automatic: [7130], using: 7130, off: false }), "Port 7130 (automatic)");
    assert.equal(describePortCheck(8443, { free: true }), "Port 8443 is free.");
    assert.equal(describePortCheck(8443, { free: false, trouble: "in_use" }), "Port 8443 is already in use.");
  });
});
