// A janela do painel grande (painel.html). A janela nasce escondida e o Rust a mostra quando o dono
// clica no personagem; ver painel.ts.

import "../hub/hub.css";
import "./painel.css";
import { bootPainel } from "./painel";
import { resolveLanguage, setLanguage, systemLanguages } from "../i18n/i18n";

setLanguage(resolveLanguage("", systemLanguages()));
const root = document.getElementById("painel");
if (root) void bootPainel(root);
