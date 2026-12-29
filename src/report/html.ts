import { bySeverity } from "../core/findings.ts";
import { LAYER_LABELS, type RunReport, SEVERITY_LABELS } from "../core/types.ts";
import { actionPlan, toPrompt } from "./plan.ts";
import { escapeXml as e, locationOf, VERDICTS } from "./text.ts";

const safeLink = (u: string) => (/^https?:\/\//.test(u) ? `<a href="${e(u)}" rel="noreferrer noopener">${e(u)}</a>` : e(u));

/** Relatório em arquivo único, para enviar por e-mail ou anexar a uma entrega. */
export function toHtml(r: RunReport, { print = false } = {}): string {
  const plan = actionPlan(r.findings);
  // No papel não há como abrir um item recolhido.
  const open = print ? " open" : "";
  const d = r.diagnosis;
  const findings = [...r.findings].sort(bySeverity);
  // No PDF vai no fim, em página própria: é longo e separaria o plano dos achados.
  const prompt = `<section class="prompt"><h2>Prompt para IA</h2><p>Copie e envie para a sua IA de programação, com acesso ao projeto. Um clique no texto seleciona tudo. Ele contém trechos do código: confira se pode compartilhá-los.</p><details${open}><summary>Mostrar o prompt completo</summary><pre>${e(toPrompt(r))}</pre></details></section>`;
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Diagnóstico de ${e(r.project)}</title><style>
:root{color-scheme:light dark;--fg:light-dark(#17233a,#e4eaf4);--bg:light-dark(#fff,#14203a);--mut:light-dark(#55627a,#a5b2c9);--line:light-dark(#d5dce8,#34435f);--critical:light-dark(#a3123f,#ff8aa5);--high:light-dark(#b4430a,#ffa26b);--medium:light-dark(#7d5a00,#e8c04c);--low:light-dark(#2c5fa8,#8fb8f5);--info:var(--mut)}
body{font:16px/1.55 "Source Sans 3",system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:62rem;margin:0 auto;padding:2.5rem 1.25rem}
h1{font-size:2rem;line-height:1.2;margin:0 0 .5rem}h2{font-size:1.3rem;margin:2.5rem 0 .75rem}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:.45rem .6rem .45rem 0;border-bottom:1px solid var(--line);vertical-align:top}
.n{text-align:right;font-variant-numeric:tabular-nums}.mut{color:var(--mut)}details{border-bottom:1px solid var(--line);padding:.55rem 0}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;border-left:3px solid var(--line);padding-left:.8rem}
.critical{color:var(--critical)}.high{color:var(--high)}.medium{color:var(--medium)}.low{color:var(--low)}.info{color:var(--info)}.s{font-weight:650;display:inline-block;min-width:6.2rem}a{color:var(--low);overflow-wrap:anywhere}.wrap{overflow-x:auto}li{margin:.3rem 0}.prompt pre{user-select:all;-webkit-user-select:all}@media print{.prompt{break-before:page}.prompt details{break-inside:auto}.prompt summary{display:none}body{font-size:12px;padding:0}h2{break-after:avoid}details,tr,li{break-inside:avoid}}
</style></head><body>
<h1>${e(r.project)}: ${VERDICTS[d.verdict].toLowerCase()}</h1>
<p>Nota ${d.score ?? "indisponível"} de 100, com ${Math.round(d.coverage * 100)}% das camadas aplicáveis avaliadas. <span class="mut">${e(new Date(r.finishedAt).toLocaleString("pt-BR"))}${r.commit ? `, commit ${e(r.commit.slice(0, 10))}` : ""}</span></p>
<ul>${d.summary.map((s) => `<li>${e(s)}</li>`).join("")}</ul>
<h2>Camadas</h2><div class="wrap"><table><tr><th>Camada</th><th class="n">Nota</th><th class="n">Críticos</th><th class="n">Altos</th><th class="n">Médios</th><th class="n">Baixos</th><th>Observação</th></tr>
${d.layers.map((l) => `<tr><td>${LAYER_LABELS[l.layer]}</td><td class="n">${l.score ?? "não avaliada"}</td><td class="n">${l.counts.critical}</td><td class="n">${l.counts.high}</td><td class="n">${l.counts.medium}</td><td class="n">${l.counts.low}</td><td class="mut">${e(l.reason ?? "")}</td></tr>`).join("")}</table></div>
${plan.length ? `<h2>Plano de correção</h2><ol>${plan.map((a) => `<li><strong>${e(a.title)}</strong> <span class="${a.severity}">${SEVERITY_LABELS[a.severity]}</span>${a.findings.length > 1 ? ` <span class="mut">resolve ${a.findings.length} problemas</span>` : ""}${a.how.map((h) => `<br>${e(h)}`).join("")}</li>`).join("")}</ol>` : ""}
${print ? "" : prompt}
<h2>Achados (${findings.length})</h2>
${findings
  .map(
    (
      f,
    ) => `<details${open}><summary><span class="s ${f.severity}">${SEVERITY_LABELS[f.severity]}</span>${e(f.title)} <span class="mut">${e(locationOf(f))}</span></summary>
${f.description ? `<p>${e(f.description)}</p>` : ""}${f.evidence ? `<pre>${e(f.evidence)}</pre>` : ""}${f.remediation ? `<p><strong>Como corrigir:</strong> ${e(f.remediation)}</p>` : ""}${f.references?.length ? `<p>${f.references.map(safeLink).join("<br>")}</p>` : ""}</details>`,
  )
  .join("")}
${
  r.tests.length
    ? `<h2>Testes (${r.tests.length})</h2><p>${r.tests.filter((t) => t.status === "passed").length} passaram, ${r.tests.filter((t) => t.status === "failed").length} falharam e ${r.tests.filter((t) => t.status === "skipped").length} foram pulados.</p><ul>${r.tests
        .filter((t) => t.status === "failed")
        .map((t) => `<li class="high">${e(t.suite)}: ${e(t.name)}</li>`)
        .join("")}</ul>`
    : ""
}
<h2>Como foi avaliado</h2><ul>${r.engines.map((x) => `<li><strong>${e(x.title)}</strong>: ${{ completed: "concluído", skipped: "não executado", error: "falhou" }[x.status]}${x.reason ? `. ${e(x.reason)}` : ""} <span class="mut">${e(x.notes.join(" "))}</span></li>`).join("")}</ul>
${print ? prompt : ""}
</body></html>`;
}
