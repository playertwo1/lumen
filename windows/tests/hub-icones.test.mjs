// Todo ícone citado no menu do Hub existe: um nome errado deixa o item sem desenho e nada avisa.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HUB_ICONS } from "../src/hub/ui-shared.ts";

test("cada página do menu do Hub tem ícone", () => {
  const shell = readFileSync(
    new URL("../src/hub/shell.ts", import.meta.url),
    "utf8",
  );
  const usados = [...shell.matchAll(/icon: "(\w+)"/g)].map((m) => m[1]);
  assert.ok(usados.length > 20);
  assert.deepEqual(
    usados.filter((nome) => !HUB_ICONS[nome]),
    [],
  );
});
