// Pure recursive-descent expression evaluator for the Hub Command Palette.
// Supports arithmetic (+, -, *, /, ^, unary minus, parentheses), percentages
// ("15% of 240", "200 + 10%"), and common unit conversions (km/mi, kg/lb, C/F,
// px/rem, MB/GB) without eval or Function.

import { language, t } from "../i18n/runtime";

export type CalculatorCategory = "arithmetic" | "percentage" | "unit";

export interface CalculatorResult {
  category: CalculatorCategory;
  expression: string;
  value: number;
  formattedValue: string;
  copyValue: string;
  equation: string;
  subtitle: string;
}

const MAX_INPUT_LENGTH = 200;
const MAX_PAREN_DEPTH = 32;
const MAX_ABS_VALUE = 1e15;

const formatterCache = new Map<string, Intl.NumberFormat>();

function getNumberFormatter(
  locale: string,
  maxFractionDigits: number,
): Intl.NumberFormat {
  const key = `${locale}:${maxFractionDigits}`;
  let fmt = formatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      maximumFractionDigits: maxFractionDigits,
    });
    formatterCache.set(key, fmt);
  }
  return fmt;
}

function cleanNumber(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n) >= MAX_ABS_VALUE) return null;
  if (n === 0) return 0;
  const rounded = Number(n.toPrecision(12));
  if (!Number.isFinite(rounded)) return null;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatPlainNumber(n: number, maxFractionDigits: number): string {
  const fixed = Number(n.toFixed(maxFractionDigits));
  return Object.is(fixed, -0) ? "0" : String(fixed);
}

function normalizeWhitespace(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

type Token =
  | { type: "number"; value: number }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "^" }
  | { type: "percent" }
  | { type: "lparen" }
  | { type: "rparen" };

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (
      (ch >= "0" && ch <= "9") ||
      ((ch === "." || ch === ",") &&
        i + 1 < input.length &&
        input[i + 1] >= "0" &&
        input[i + 1] <= "9")
    ) {
      let raw = "";
      let dotCount = 0;
      while (i < input.length) {
        const c = input[i];
        if (c >= "0" && c <= "9") {
          raw += c;
          i += 1;
        } else if (c === "." || c === ",") {
          dotCount += 1;
          if (dotCount > 1) return null;
          raw += ".";
          i += 1;
        } else {
          break;
        }
      }
      const num = Number(raw);
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: "number", value: num });
      continue;
    }

    if (ch === "+" || ch === "^") {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "-" || ch === "\u2212") {
      tokens.push({ type: "op", value: "-" });
      i += 1;
      continue;
    }
    if (ch === "*" || ch === "\u00d7") {
      tokens.push({ type: "op", value: "*" });
      i += 1;
      continue;
    }
    if (ch === "/" || ch === "\u00f7") {
      tokens.push({ type: "op", value: "/" });
      i += 1;
      continue;
    }
    if (ch === "%") {
      tokens.push({ type: "percent" });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }

    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

interface ParsedValue {
  value: number;
  isPercent: boolean;
  rawPercent: number;
}

interface ArithmeticEvalResult {
  value: number;
  hasBinaryOp: boolean;
  hasPercentage: boolean;
}

function evaluateArithmetic(
  input: string,
  allowSingleNumber: boolean,
): ArithmeticEvalResult | null {
  const tokens = tokenize(input);
  if (!tokens) return null;

  let pos = 0;
  let depth = 0;
  let hasBinaryOp = false;
  let hasPercentage = false;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token | undefined => {
    const tok = tokens[pos];
    pos += 1;
    return tok;
  };

  function parseExpression(): ParsedValue | null {
    let left = parseTerm();
    if (!left) return null;

    while (true) {
      const tok = peek();
      if (tok?.type !== "op" || (tok.value !== "+" && tok.value !== "-")) break;
      consume();
      hasBinaryOp = true;
      const right = parseTerm();
      if (!right) return null;

      let nextVal: number;
      if (right.isPercent) {
        const delta = left.value * (right.rawPercent / 100);
        nextVal = tok.value === "+" ? left.value + delta : left.value - delta;
      } else {
        nextVal =
          tok.value === "+"
            ? left.value + right.value
            : left.value - right.value;
      }
      if (!Number.isFinite(nextVal)) return null;
      left = { value: nextVal, isPercent: false, rawPercent: nextVal };
    }

    return left;
  }

  function parseTerm(): ParsedValue | null {
    let left = parseUnary();
    if (!left) return null;

    while (true) {
      const tok = peek();
      if (tok?.type !== "op" || (tok.value !== "*" && tok.value !== "/")) break;
      consume();
      hasBinaryOp = true;
      const right = parseUnary();
      if (!right) return null;

      let nextVal: number;
      if (tok.value === "*") {
        nextVal = left.value * right.value;
      } else {
        if (right.value === 0) return null;
        nextVal = left.value / right.value;
      }
      if (!Number.isFinite(nextVal)) return null;
      left = { value: nextVal, isPercent: false, rawPercent: nextVal };
    }

    return left;
  }

  function parseUnary(): ParsedValue | null {
    const tok = peek();
    if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
      consume();
      const operand = parseUnary();
      if (!operand) return null;
      const signed = tok.value === "-" ? -operand.value : operand.value;
      return {
        value: signed,
        isPercent: operand.isPercent,
        rawPercent:
          tok.value === "-" ? -operand.rawPercent : operand.rawPercent,
      };
    }
    return parsePower();
  }

  function parsePower(): ParsedValue | null {
    const base = parsePrimary();
    if (!base) return null;

    const tok = peek();
    if (tok && tok.type === "op" && tok.value === "^") {
      consume();
      hasBinaryOp = true;
      const exponent = parseUnary();
      if (!exponent) return null;
      const result = base.value ** exponent.value;
      if (!Number.isFinite(result)) return null;
      return { value: result, isPercent: false, rawPercent: result };
    }

    return base;
  }

  function parsePrimary(): ParsedValue | null {
    const tok = peek();
    if (!tok) return null;

    let baseVal: number;
    if (tok.type === "number") {
      consume();
      baseVal = tok.value;
    } else if (tok.type === "lparen") {
      depth += 1;
      if (depth > MAX_PAREN_DEPTH) return null;
      consume();
      const inner = parseExpression();
      if (!inner) return null;
      const closing = consume();
      if (closing?.type !== "rparen") return null;
      depth -= 1;
      baseVal = inner.value;
    } else {
      return null;
    }

    if (peek()?.type === "percent") {
      consume();
      hasPercentage = true;
      return {
        value: baseVal / 100,
        isPercent: true,
        rawPercent: baseVal,
      };
    }

    return { value: baseVal, isPercent: false, rawPercent: baseVal };
  }

  const parsed = parseExpression();
  if (!parsed || pos !== tokens.length) return null;

  if (!allowSingleNumber && !hasBinaryOp && !hasPercentage) {
    return null;
  }

  const cleaned = cleanNumber(parsed.value);
  if (cleaned === null) return null;

  return {
    value: cleaned,
    hasBinaryOp,
    hasPercentage,
  };
}

interface UnitDefinition {
  id: string;
  dimension: "length" | "mass" | "temperature" | "css" | "data";
  display: string;
  toBase: (v: number) => number;
  fromBase: (v: number) => number;
}

const KM_TO_MI = 0.621371192237334;
const KG_TO_LB = 2.2046226218487757;
const REM_TO_PX = 16;
const GB_TO_MB = 1024;

const UNITS: Record<string, UnitDefinition> = {
  km: {
    id: "km",
    dimension: "length",
    display: "km",
    toBase: (v) => v,
    fromBase: (v) => v,
  },
  mi: {
    id: "mi",
    dimension: "length",
    display: "mi",
    toBase: (v) => v / KM_TO_MI,
    fromBase: (v) => v * KM_TO_MI,
  },
  kg: {
    id: "kg",
    dimension: "mass",
    display: "kg",
    toBase: (v) => v,
    fromBase: (v) => v,
  },
  lb: {
    id: "lb",
    dimension: "mass",
    display: "lb",
    toBase: (v) => v / KG_TO_LB,
    fromBase: (v) => v * KG_TO_LB,
  },
  c: {
    id: "c",
    dimension: "temperature",
    display: "°C",
    toBase: (v) => v,
    fromBase: (v) => v,
  },
  f: {
    id: "f",
    dimension: "temperature",
    display: "°F",
    toBase: (v) => ((v - 32) * 5) / 9,
    fromBase: (v) => (v * 9) / 5 + 32,
  },
  px: {
    id: "px",
    dimension: "css",
    display: "px",
    toBase: (v) => v,
    fromBase: (v) => v,
  },
  rem: {
    id: "rem",
    dimension: "css",
    display: "rem",
    toBase: (v) => v * REM_TO_PX,
    fromBase: (v) => v / REM_TO_PX,
  },
  mb: {
    id: "mb",
    dimension: "data",
    display: "MB",
    toBase: (v) => v,
    fromBase: (v) => v,
  },
  gb: {
    id: "gb",
    dimension: "data",
    display: "GB",
    toBase: (v) => v * GB_TO_MB,
    fromBase: (v) => v / GB_TO_MB,
  },
};

const UNIT_ALIASES: Record<string, string> = {
  km: "km",
  kilometer: "km",
  kilometers: "km",
  kilometre: "km",
  kilometres: "km",
  quilometro: "km",
  quilometros: "km",
  quilômetro: "km",
  quilômetros: "km",
  mi: "mi",
  mile: "mi",
  miles: "mi",
  milha: "mi",
  milhas: "mi",
  kg: "kg",
  kilogram: "kg",
  kilograms: "kg",
  quilo: "kg",
  quilos: "kg",
  quilograma: "kg",
  quilogramas: "kg",
  lb: "lb",
  lbs: "lb",
  pound: "lb",
  pounds: "lb",
  libra: "lb",
  libras: "lb",
  c: "c",
  "°c": "c",
  celsius: "c",
  f: "f",
  "°f": "f",
  fahrenheit: "f",
  px: "px",
  pixel: "px",
  pixels: "px",
  rem: "rem",
  rems: "rem",
  mb: "mb",
  megabyte: "mb",
  megabytes: "mb",
  gb: "gb",
  gigabyte: "gb",
  gigabytes: "gb",
};

function resolveUnit(raw: string): UnitDefinition | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, "");
  const id = UNIT_ALIASES[key];
  return id ? UNITS[id] : null;
}

const UNIT_CONVERSION_RE =
  /^([+-]?(?:\d+(?:[.,]\d+)?|\.\d+)|\([^()]+\))\s*(°\s*[a-zA-Z]+|[a-zA-Z\u00c0-\u024f]+)\s*(?:->|\s+(?:to|in|para|em)\s+)\s*(°\s*[a-zA-Z]+|[a-zA-Z\u00c0-\u024f]+)$/i;

function evaluateUnitConversion(
  input: string,
  locale: string,
): CalculatorResult | null {
  const match = UNIT_CONVERSION_RE.exec(input);
  if (!match) return null;

  const [, rawValue, rawFrom, rawTo] = match;
  const fromUnit = resolveUnit(rawFrom);
  const toUnit = resolveUnit(rawTo);
  if (!fromUnit || !toUnit) return null;
  if (fromUnit.dimension !== toUnit.dimension || fromUnit.id === toUnit.id) {
    return null;
  }

  const evaluated = evaluateArithmetic(rawValue, true);
  if (!evaluated) return null;

  const converted = cleanNumber(
    toUnit.fromBase(fromUnit.toBase(evaluated.value)),
  );
  if (converted === null) return null;

  const formattedNum = getNumberFormatter(locale, 4).format(converted);
  const plainNum = formatPlainNumber(converted, 4);
  const formattedValue = `${formattedNum} ${toUnit.display}`;
  const copyValue = `${plainNum} ${toUnit.display}`;
  const normalizedExpr = `${formatPlainNumber(evaluated.value, 6)} ${fromUnit.display} → ${toUnit.display}`;

  return {
    category: "unit",
    expression: normalizedExpr,
    value: converted,
    formattedValue,
    copyValue,
    equation: `${formatPlainNumber(evaluated.value, 6)} ${fromUnit.display} = ${copyValue}`,
    subtitle: t("Unit conversion"),
  };
}

const PERCENT_OF_RE = /^(.+?)%\s+(of|de)\s+(.+)$/i;

function evaluatePercentOf(
  input: string,
  locale: string,
): CalculatorResult | null {
  const match = PERCENT_OF_RE.exec(input);
  if (!match) return null;

  const [, rawPct, connector, rawBase] = match;
  const pct = evaluateArithmetic(rawPct, true);
  const base = evaluateArithmetic(rawBase, true);
  if (!pct || !base) return null;

  const result = cleanNumber((pct.value / 100) * base.value);
  if (result === null) return null;

  const formattedValue = getNumberFormatter(locale, 6).format(result);
  const copyValue = formatPlainNumber(result, 6);
  const normalizedExpr = `${normalizeWhitespace(rawPct)}% ${connector.toLowerCase()} ${normalizeWhitespace(rawBase)}`;

  return {
    category: "percentage",
    expression: normalizedExpr,
    value: result,
    formattedValue,
    copyValue,
    equation: `${normalizedExpr} = ${copyValue}`,
    subtitle: t("Percentage calculation"),
  };
}

/**
 * Safely evaluates arithmetic, percentage, and unit conversion expressions for
 * the Hub Command Palette. Returns null for plain single numbers, ambiguous
 * text, division by zero, overflow, or malformed expressions.
 */
export function evaluateCalculatorExpression(
  rawInput: string,
  locale?: string,
): CalculatorResult | null {
  const input = normalizeWhitespace(rawInput);
  if (!input || input.length > MAX_INPUT_LENGTH) return null;

  const activeLocale = locale ?? language();

  const unitResult = evaluateUnitConversion(input, activeLocale);
  if (unitResult) return unitResult;

  const percentOfResult = evaluatePercentOf(input, activeLocale);
  if (percentOfResult) return percentOfResult;

  const arithmeticResult = evaluateArithmetic(input, false);
  if (!arithmeticResult) return null;

  const formattedValue = getNumberFormatter(activeLocale, 6).format(
    arithmeticResult.value,
  );
  const copyValue = formatPlainNumber(arithmeticResult.value, 6);
  const category: CalculatorCategory = arithmeticResult.hasPercentage
    ? "percentage"
    : "arithmetic";

  return {
    category,
    expression: input,
    value: arithmeticResult.value,
    formattedValue,
    copyValue,
    equation: `${input} = ${copyValue}`,
    subtitle:
      category === "percentage"
        ? t("Percentage calculation")
        : t("Calculation"),
  };
}
