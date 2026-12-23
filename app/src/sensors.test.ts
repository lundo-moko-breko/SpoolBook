import test from "node:test";
import assert from "node:assert/strict";
import {
  detectBreath,
  parseSensorQr,
  planSensorMove,
  recordBreathSamples,
  rssiDistanceLabel,
  sensorLast4,
  sensorQrPayload,
  sensorRatedC,
  sensorTempWarning,
  sortHeardByRssi,
} from "./sensors.pure.ts";
import type { Place } from "./types.ts";

test("sortHeardByRssi sorts strongest RSSI first and puts missing RSSI last", () => {
  const input = [
    { id: "ble:govee:H5074:BBBB", rssi: -82 },
    { id: "ble:govee:H5074:AAAA", rssi: null },
    { id: "ble:govee:H5074:CCCC", rssi: -55 },
    { id: "ble:govee:H5074:DDDD", rssi: -68 },
  ];
  const sorted = sortHeardByRssi(input);
  assert.deepEqual(
    sorted.map((s) => s.id),
    [
      "ble:govee:H5074:CCCC",
      "ble:govee:H5074:DDDD",
      "ble:govee:H5074:BBBB",
      "ble:govee:H5074:AAAA",
    ],
  );
  assert.equal(rssiDistanceLabel(-55), "near");
  assert.equal(rssiDistanceLabel(-68), "near");
  assert.equal(rssiDistanceLabel(-82), "far");
  assert.equal(rssiDistanceLabel(null), "");
});

test("planSensorMove links a sensor to a place and records moves when moved", () => {
  const places: Place[] = [
    { id: "box-1", name: "Dry Box 1", kind: "drybox" },
    { id: "box-2", name: "Dry Box 2", kind: "drybox" },
  ];
  const sensor = {
    source: "ble" as const,
    id: "ble:govee:H5074:A072",
    name: "H5074 A072",
    model: "Govee H5074",
  };

  // First link from a place
  const added = planSensorMove(places, sensor, "box-1", "2026-12-22T20:00:00Z");
  assert.equal(added.length, 1);
  assert.equal(added[0].action, "linked");
  assert.deepEqual(added[0].place.sensor, {
    source: "ble",
    id: "ble:govee:H5074:A072",
    name: "H5074 A072",
    model: "Govee H5074",
  });
  assert.equal(added[0].place.moves?.length, 1);
  assert.equal(added[0].place.moves?.[0].to, "box-1");
  assert.equal(added[0].place.moves?.[0].from, undefined);

  // Move to another place
  const afterFirst = [added[0].place, places[1]];
  const moved = planSensorMove(afterFirst, sensor, "box-2", "2026-12-22T20:05:00Z", "ryan");
  assert.equal(moved.length, 2);

  const oldBox = moved.find((c) => c.place.id === "box-1")!;
  const newBox = moved.find((c) => c.place.id === "box-2")!;
  assert.equal(oldBox.action, "removed");
  assert.equal(oldBox.place.sensor, undefined);
  assert.equal(oldBox.place.moves?.at(-1)?.from, "box-1");
  assert.equal(oldBox.place.moves?.at(-1)?.to, "box-2");
  assert.equal(oldBox.place.moves?.at(-1)?.by, "ryan");

  assert.equal(newBox.action, "linked");
  assert.equal(newBox.place.sensor?.id, sensor.id);
  assert.equal(newBox.place.moves?.at(-1)?.from, "box-1");
  assert.equal(newBox.place.moves?.at(-1)?.to, "box-2");
});

test("detectBreath flags rapid RH rise (+5 in 30 s) and ignores slow drift", () => {
  const t0 = 1_000_000;
  let history = recordBreathSamples({}, [{ id: "s1", radio_id: "r1", rh: 40 }], t0);
  assert.equal(detectBreath(history.s1, t0), false);

  // +6 points in 15 seconds -> flagged
  history = recordBreathSamples(history, [{ id: "s1", radio_id: "r1", rh: 46 }], t0 + 15_000);
  assert.equal(detectBreath(history.s1, t0 + 15_000), true);
  assert.equal(detectBreath(history.r1, t0 + 15_000), true);

  // Slow drift: +5 points spread over 45 seconds -> not flagged
  let slow = recordBreathSamples({}, [{ id: "s2", radio_id: "r2", rh: 40 }], t0);
  slow = recordBreathSamples(slow, [{ id: "s2", radio_id: "r2", rh: 45 }], t0 + 45_000);
  assert.equal(detectBreath(slow.s2, t0 + 45_000), false);

  // Small bump: +4 points in 10 seconds -> not flagged
  let small = recordBreathSamples({}, [{ id: "s3", radio_id: "r3", rh: 40 }], t0);
  small = recordBreathSamples(small, [{ id: "s3", radio_id: "r3", rh: 44 }], t0 + 10_000);
  assert.equal(detectBreath(small.s3, t0 + 10_000), false);
});

test("sensor QR payload round-trips and sensorLast4 extracts last 4 characters", () => {
  const id1 = "ble:govee:H5074:A072";
  const qr1 = sensorQrPayload(id1);
  assert.equal(qr1, "spoolbook:sensor/ble:govee:H5074:A072");
  assert.equal(parseSensorQr(qr1), id1);
  assert.equal(sensorLast4(id1), "A072");

  const id2 = "ble:mac:A4:C1:38:11:22:33";
  assert.equal(parseSensorQr(sensorQrPayload(id2)), id2);
  assert.equal(sensorLast4(id2), "2233");

  assert.equal(parseSensorQr("spoolbook:spool/123"), null);
  assert.equal(parseSensorQr("spoolbook:sensor/"), null);
  assert.equal(parseSensorQr("spoolbook:sensor/homebridge:123"), null);
  assert.equal(parseSensorQr("spoolbook:sensor/ble:"), null);
  assert.equal(parseSensorQr("spoolbook:sensor/ble:govee H5074"), null);
  assert.equal(parseSensorQr("spoolbook:sensor/not-ble-id"), null);
});

test("sensorRatedC and sensorTempWarning warn at and above rated max for Govee H5074", () => {
  const rated = sensorRatedC("Govee H5074");
  assert.deepEqual(rated, [-20, 60]);
  assert.equal(sensorRatedC("Unknown Sensor"), null);

  // Comfortable dryer temp -> no warning
  assert.equal(sensorTempWarning(rated, { isDryer: true, setTempC: 50, measuredC: 48 }), null);

  // Within 5 °C of max (55..60) -> soft warning
  const soft = sensorTempWarning(rated, { isDryer: true, setTempC: 55, measuredC: 50 });
  assert.equal(soft?.level, "soft");
  assert.match(soft?.message ?? "", /at the sensor limit/i);

  // Set temp above max -> soft warning
  const softOver = sensorTempWarning(rated, { isDryer: true, setTempC: 65, measuredC: 58 });
  assert.equal(softOver?.level, "soft");

  // Measured reading >= max -> strong warning
  const strong = sensorTempWarning(rated, { isDryer: true, setTempC: 65, measuredC: 60 });
  assert.equal(strong?.level, "strong");
  assert.match(strong?.message ?? "", /60/);
});
