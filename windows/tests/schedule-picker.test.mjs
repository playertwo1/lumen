// Tests for createClockPopover: exact 6-degree minute hand, compact off-5-minute dot,
// geometric non-overlap clearance, localized aria-labels, and exact HH:MM apply/save.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
document.documentElement = { lang: "en", dataset: {} };

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { createClockPopover } = await import("../src/hub/schedule-picker.ts");

const DIAL_SIZE = 212;
const DIAL_CENTER = DIAL_SIZE / 2;
const DIAL_RADIUS = 80;
const DIAL_INNER_RADIUS = 58;
const BUTTON_RADIUS = 16;
const INNER_TIP_RADIUS = 4;

function readHandGeometry(pop) {
  const hand = pop
    .find("line")
    .find((el) => el.getAttribute("class") === "tasks-clock-hand");
  const tip = pop
    .find("circle")
    .find((el) => el.getAttribute("class") === "tasks-clock-tip-dot");
  assert.ok(hand, "expected .tasks-clock-hand line");
  assert.ok(tip, "expected .tasks-clock-tip-dot circle");
  const x2 = Number(hand.getAttribute("x2"));
  const y2 = Number(hand.getAttribute("y2"));
  const cx = Number(tip.getAttribute("cx"));
  const cy = Number(tip.getAttribute("cy"));
  const r = Number(tip.getAttribute("r"));
  assert.equal(cx, x2, "tip dot cx should match hand x2");
  assert.equal(cy, y2, "tip dot cy should match hand y2");
  const dx = x2 - DIAL_CENTER;
  const dy = y2 - DIAL_CENTER;
  const radius = Math.hypot(dx, dy);
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { x2, y2, cx, cy, r, radius, angleDeg };
}

function angularDiffDeg(a, b) {
  let diff = ((((a - b) % 360) + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return Math.abs(diff);
}

beforeEach(() => {
  setLanguage("pt-BR");
});

test("minute hand points to exact minute * 6 - 90 degrees across all 60 minutes with compact inner dot off 5-minute marks", () => {
  const applied = [];
  const pop = createClockPopover({
    mode: "time",
    initialTime: "09:00",
    onApplyTime: (hhmm) => applied.push(hhmm),
    onClose: () => {},
  });

  // Switch to minute step via minute readout button
  const [, minuteReadout] = pop.find(".tasks-clock-digit");
  minuteReadout.fire("click");

  const fineBtns = pop.querySelector(".tasks-clock-fine").find("button");
  const decBtn = fineBtns[0];
  const incBtn = fineBtns[1];
  assert.equal(decBtn.textContent, "-1 min");
  assert.equal(incBtn.textContent, "+1 min");

  for (let m = 0; m < 60; m++) {
    const geom = readHandGeometry(pop);
    const expectedAngleDeg = m * 6 - 90;
    const isOffFive = m % 5 !== 0;
    const expectedRadius = isOffFive ? DIAL_INNER_RADIUS : DIAL_RADIUS;
    const expectedTipR = isOffFive ? INNER_TIP_RADIUS : BUTTON_RADIUS;

    assert.ok(
      angularDiffDeg(geom.angleDeg, expectedAngleDeg) < 0.25,
      `minute ${m}: expected angle ${expectedAngleDeg}deg, got ${geom.angleDeg.toFixed(2)}deg`,
    );
    assert.ok(
      Math.abs(geom.radius - expectedRadius) < 0.25,
      `minute ${m}: expected hand radius ${expectedRadius}px, got ${geom.radius.toFixed(2)}px`,
    );
    assert.equal(
      geom.r,
      expectedTipR,
      `minute ${m}: expected tip dot r=${expectedTipR}, got ${geom.r}`,
    );

    const activeBtns = pop
      .find(".tasks-clock-num")
      .filter((el) => el.classList.contains("on"));
    if (isOffFive) {
      assert.equal(
        activeBtns.length,
        0,
        `minute ${m}: no 5-minute button should be active`,
      );
      // Verify >= 2px radial and Euclidean clearance from every 32px dial button
      assert.ok(
        geom.radius + geom.r <= DIAL_RADIUS - BUTTON_RADIUS - 2 + 0.2,
        `minute ${m}: compact dot outer reach ${geom.radius + geom.r} must stay >= 2px clear of ${DIAL_RADIUS - BUTTON_RADIUS}px inner button edge`,
      );
      for (let i = 0; i < 12; i++) {
        const slotRad = ((i * 30 - 90) * Math.PI) / 180;
        const bx = DIAL_CENTER + Math.cos(slotRad) * DIAL_RADIUS;
        const by = DIAL_CENTER + Math.sin(slotRad) * DIAL_RADIUS;
        const dist = Math.hypot(geom.cx - bx, geom.cy - by);
        assert.ok(
          dist - (geom.r + BUTTON_RADIUS) >= 2,
          `minute ${m}: dot at (${geom.cx}, ${geom.cy}) too close to slot ${i * 5} (${dist.toFixed(2)}px center-to-center)`,
        );
      }
    } else {
      assert.equal(
        activeBtns.length,
        1,
        `minute ${m}: expected exactly one active button`,
      );
      assert.equal(activeBtns[0].getAttribute("data-minute"), String(m));
    }

    if (m < 59) {
      incBtn.fire("click");
    }
  }

  // Verify -1 min steps backward cleanly (59 -> 58 -> ... -> 0 -> 59)
  decBtn.fire("click");
  const at58 = readHandGeometry(pop);
  assert.ok(angularDiffDeg(at58.angleDeg, 58 * 6 - 90) < 0.25);
  assert.equal(at58.r, INNER_TIP_RADIUS);

  // Clicking a 5-minute dial button snaps back to full radius + 16px tip dot
  const m15 = pop.querySelector('[data-minute="15"]');
  assert.ok(m15);
  m15.fire("click");
  const at15 = readHandGeometry(pop);
  assert.ok(angularDiffDeg(at15.angleDeg, 15 * 6 - 90) < 0.25);
  assert.ok(Math.abs(at15.radius - DIAL_RADIUS) < 0.25);
  assert.equal(at15.r, BUTTON_RADIUS);
  assert.equal(applied.at(-1), "09:15");
});

test("hour mode uses (hour % 12) * 30 - 90 degrees, full 80px radius, and 16px tip dot", () => {
  const pop = createClockPopover({
    mode: "time",
    initialTime: "09:07",
    onApplyTime: () => {},
    onClose: () => {},
  });

  // Starts in hour mode at 09:07 -> hand must still be full 80px radius at 9 * 30 - 90 = 180deg
  const geom9 = readHandGeometry(pop);
  assert.ok(angularDiffDeg(geom9.angleDeg, 180) < 0.25);
  assert.ok(Math.abs(geom9.radius - DIAL_RADIUS) < 0.25);
  assert.equal(geom9.r, BUTTON_RADIUS);
  const activeHour = pop
    .find(".tasks-clock-num")
    .filter((el) => el.classList.contains("on"));
  assert.equal(activeHour.length, 1);
  assert.equal(activeHour[0].getAttribute("data-hour"), "9");

  // Switch to PM (21:07) -> angle is (21 % 12) * 30 - 90 = 180deg, active button is 21
  const pmBtn = pop
    .querySelector(".tasks-clock-period")
    .find(".tasks-chip")
    .find((b) => b.textContent === "12h–23h");
  pmBtn.fire("click");
  const geom21 = readHandGeometry(pop);
  assert.ok(angularDiffDeg(geom21.angleDeg, 180) < 0.25);
  assert.equal(geom21.r, BUTTON_RADIUS);
  assert.equal(
    pop.querySelector(".tasks-clock-num.on")?.getAttribute("data-hour"),
    "21",
  );
});

test("dial buttons and fine-adjustment controls expose localized singular/plural aria-labels", () => {
  // Portuguese (pt-BR)
  setLanguage("pt-BR");
  const popPt = createClockPopover({
    mode: "time",
    initialTime: "09:00",
    onClose: () => {},
  });
  assert.equal(
    popPt.querySelector('[data-hour="1"]')?.getAttribute("aria-label"),
    "1 hora",
  );
  assert.equal(
    popPt.querySelector('[data-hour="2"]')?.getAttribute("aria-label"),
    "2 horas",
  );
  const finePt = popPt.querySelector(".tasks-clock-fine").find("button");
  assert.equal(finePt[0].getAttribute("aria-label"), "Diminuir 1 minuto");
  assert.equal(finePt[1].getAttribute("aria-label"), "Aumentar 1 minuto");

  // Switch to minute step
  popPt.find(".tasks-clock-digit")[1].fire("click");
  assert.equal(
    popPt.querySelector('[data-minute="5"]')?.getAttribute("aria-label"),
    "5 minutos",
  );
  assert.equal(
    popPt.querySelector('[data-minute="0"]')?.getAttribute("aria-label"),
    "0 minuto",
  );

  // English (en)
  setLanguage("en");
  const popEn = createClockPopover({
    mode: "time",
    initialTime: "09:00",
    onClose: () => {},
  });
  assert.equal(
    popEn.querySelector('[data-hour="0"]')?.getAttribute("aria-label"),
    "0 hours",
  );
  assert.equal(
    popEn.querySelector('[data-hour="1"]')?.getAttribute("aria-label"),
    "1 hour",
  );
  assert.equal(
    popEn.querySelector('[data-hour="9"]')?.getAttribute("aria-label"),
    "9 hours",
  );
  const fineEn = popEn.querySelector(".tasks-clock-fine").find("button");
  assert.equal(fineEn[0].getAttribute("aria-label"), "Decrease 1 minute");
  assert.equal(fineEn[1].getAttribute("aria-label"), "Increase 1 minute");

  popEn.find(".tasks-clock-digit")[1].fire("click");
  assert.equal(
    popEn.querySelector('[data-minute="0"]')?.getAttribute("aria-label"),
    "0 minutes",
  );
  assert.equal(
    popEn.querySelector('[data-minute="5"]')?.getAttribute("aria-label"),
    "5 minutes",
  );
});

test("time selection and preset creation apply and save exact off-5-minute HH:MM values", async () => {
  let appliedTime = null;
  let closed = false;
  const timePop = createClockPopover({
    mode: "time",
    initialTime: "09:05",
    onApplyTime: (hhmm) => {
      appliedTime = hhmm;
    },
    onClose: () => {
      closed = true;
    },
  });
  const incBtn = timePop.querySelector(".tasks-clock-fine").find("button")[1];
  incBtn.fire("click");
  incBtn.fire("click");
  assert.equal(appliedTime, "09:07");
  const applyBtn = timePop
    .find("button")
    .find((b) => b.textContent === "Definir 09:07");
  assert.ok(applyBtn);
  applyBtn.fire("click");
  assert.equal(appliedTime, "09:07");
  assert.equal(closed, true);

  let savedPresetMinutes = null;
  let presetClosed = false;
  const presetPop = createClockPopover({
    mode: "preset",
    initialTime: "09:05",
    presets: [540],
    onSavePreset: async (mins) => {
      savedPresetMinutes = mins;
    },
    onClose: () => {
      presetClosed = true;
    },
  });
  const incPresetBtn = presetPop
    .querySelector(".tasks-clock-fine")
    .find("button")[1];
  incPresetBtn.fire("click");
  incPresetBtn.fire("click");
  const saveBtn = presetPop
    .find("button")
    .find((b) => b.textContent === "Salvar predefinido 09:07");
  assert.ok(saveBtn);
  saveBtn.fire("click");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(savedPresetMinutes, 9 * 60 + 7);
  assert.equal(presetClosed, true);
});
