import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { evaluateCalculatorExpression } from "../src/hub/command-calculator.ts";
import { setLanguage } from "../src/i18n/i18n.ts";

installFakeDom();

test("Calculator - arithmetic operator precedence, parentheses, unary minus, and right-associative exponentiation", () => {
  setLanguage("en");
  assert.equal(evaluateCalculatorExpression("2 + 3 * 4")?.copyValue, "14");
  assert.equal(evaluateCalculatorExpression("(2 + 3) * 4")?.copyValue, "20");
  assert.equal(evaluateCalculatorExpression("10 - 3 - 2")?.copyValue, "5");
  assert.equal(evaluateCalculatorExpression("20 / 4 / 2")?.copyValue, "2.5");
  assert.equal(evaluateCalculatorExpression("2 ^ 3 ^ 2")?.copyValue, "512");
  assert.equal(evaluateCalculatorExpression("-2 ^ 2")?.copyValue, "-4");
  assert.equal(evaluateCalculatorExpression("(-2) ^ 2")?.copyValue, "4");
  assert.equal(evaluateCalculatorExpression("2 ^ -3")?.copyValue, "0.125");
  assert.equal(evaluateCalculatorExpression("-(5 + 3) * 2")?.copyValue, "-16");
  assert.equal(evaluateCalculatorExpression("6 × 7 ÷ 2")?.copyValue, "21");
  assert.equal(evaluateCalculatorExpression("0.1 + 0.2")?.copyValue, "0.3");
  assert.equal(evaluateCalculatorExpression("1,5 + 2,5")?.copyValue, "4");

  const res = evaluateCalculatorExpression("2 + 3 * 4");
  assert.equal(res?.category, "arithmetic");
  assert.equal(res?.expression, "2 + 3 * 4");
  assert.equal(res?.equation, "2 + 3 * 4 = 14");
});

test("Calculator - percentage expressions (of/de, add/subtract, multiply)", () => {
  setLanguage("en");

  const pctOf = evaluateCalculatorExpression("15% of 240");
  assert.ok(pctOf);
  assert.equal(pctOf.category, "percentage");
  assert.equal(pctOf.value, 36);
  assert.equal(pctOf.formattedValue, "36");
  assert.equal(pctOf.copyValue, "36");
  assert.equal(pctOf.expression, "15% of 240");
  assert.equal(pctOf.subtitle, "Percentage calculation");

  const pctDe = evaluateCalculatorExpression("12.5% de 80");
  assert.equal(pctDe?.copyValue, "10");
  assert.equal(pctDe?.category, "percentage");

  assert.equal(evaluateCalculatorExpression("200 + 10%")?.copyValue, "220");
  assert.equal(evaluateCalculatorExpression("200 - 15%")?.copyValue, "170");
  assert.equal(evaluateCalculatorExpression("240 * 15%")?.copyValue, "36");
});

test("Calculator - unit conversions across length, mass, temperature, CSS, and data", () => {
  setLanguage("en");

  const kmToMi = evaluateCalculatorExpression("10 km to mi");
  assert.ok(kmToMi);
  assert.equal(kmToMi.category, "unit");
  assert.equal(kmToMi.copyValue, "6.2137 mi");
  assert.equal(kmToMi.formattedValue, "6.2137 mi");
  assert.equal(kmToMi.expression, "10 km → mi");

  const miToKm = evaluateCalculatorExpression("5 mi in km");
  assert.equal(miToKm?.copyValue, "8.0467 km");

  const kgToLb = evaluateCalculatorExpression("10 kg para lb");
  assert.equal(kgToLb?.copyValue, "22.0462 lb");

  const lbToKg = evaluateCalculatorExpression("22 lb to kg");
  assert.equal(lbToKg?.copyValue, "9.979 kg");

  const cToF = evaluateCalculatorExpression("100 C to F");
  assert.equal(cToF?.copyValue, "212 °F");
  assert.equal(evaluateCalculatorExpression("0°C to °F")?.copyValue, "32 °F");
  assert.equal(evaluateCalculatorExpression("-40 C -> F")?.copyValue, "-40 °F");

  const fToC = evaluateCalculatorExpression("68 F to C");
  assert.equal(fToC?.copyValue, "20 °C");

  const pxToRem = evaluateCalculatorExpression("24 px to rem");
  assert.equal(pxToRem?.copyValue, "1.5 rem");

  const remToPx = evaluateCalculatorExpression("2.5rem to px");
  assert.equal(remToPx?.copyValue, "40 px");

  const mbToGb = evaluateCalculatorExpression("2048 MB to GB");
  assert.equal(mbToGb?.copyValue, "2 GB");

  const gbToMb = evaluateCalculatorExpression("1.5 GB in MB");
  assert.equal(gbToMb?.copyValue, "1536 MB");
});

test("Calculator - respects active UI language for Intl.NumberFormat while keeping plain copyValue", () => {
  try {
    setLanguage("pt-BR");
    const ptRes = evaluateCalculatorExpression("1000 * 3 + 0.5");
    assert.ok(ptRes);
    assert.equal(ptRes.formattedValue, "3.000,5");
    assert.equal(ptRes.copyValue, "3000.5");
    assert.equal(ptRes.subtitle, "Cálculo");

    const ptPct = evaluateCalculatorExpression("15% of 240");
    assert.equal(ptPct?.subtitle, "Cálculo de porcentagem");

    const ptUnit = evaluateCalculatorExpression("24 px to rem");
    assert.equal(ptUnit?.formattedValue, "1,5 rem");
    assert.equal(ptUnit?.copyValue, "1.5 rem");
    assert.equal(ptUnit?.subtitle, "Conversão de unidade");

    setLanguage("en");
    const enRes = evaluateCalculatorExpression("1000 * 3 + 0.5");
    assert.ok(enRes);
    assert.equal(enRes.formattedValue, "3,000.5");
    assert.equal(enRes.copyValue, "3000.5");
  } finally {
    setLanguage("en");
  }
});

test("Calculator - rejects plain single numbers, division by zero, overflow, deep nesting, and malformed inputs", () => {
  setLanguage("en");

  // Plain numbers must NOT trigger calculator so numbered tasks/notes remain searchable.
  for (const plain of ["42", "2026", "-5", "+10", "3.14", "(42)", "0"]) {
    assert.equal(
      evaluateCalculatorExpression(plain),
      null,
      `plain number "${plain}" must return null`,
    );
  }

  // Division by zero, overflow, NaN
  assert.equal(evaluateCalculatorExpression("10 / 0"), null);
  assert.equal(evaluateCalculatorExpression("10 / (5 - 5)"), null);
  assert.equal(evaluateCalculatorExpression("10 ^ 1000"), null);
  assert.equal(evaluateCalculatorExpression("(-1) ^ 0.5"), null);

  // Deep parenthesis nesting (> 32)
  const deep = `${"(".repeat(40)}1 + 1${")".repeat(40)}`;
  assert.equal(evaluateCalculatorExpression(deep), null);

  // Malformed or ambiguous text
  for (const invalid of [
    "",
    "   ",
    "2 +",
    "* 5",
    "(2 + 3",
    "2 + 3)",
    "2 + +",
    "Review Q4 roadmap draft",
    "10 km to kg",
    "10 km to km",
    "abc + def",
    "1..2 + 3",
  ]) {
    assert.equal(
      evaluateCalculatorExpression(invalid),
      null,
      `invalid input "${invalid}" must return null`,
    );
  }
});
