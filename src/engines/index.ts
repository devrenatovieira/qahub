import { decepticon, shannon } from "./agents/syt.ts";
import { schemathesis } from "./api.ts";
import type { LiveEngine, StaticEngine } from "./engine.ts";
import { functional } from "./functional.ts";
import { browser, database, k6, zap } from "./live.ts";
import { projectChecks } from "./project-checks.ts";
import { gitleaks, hadolint, semgrep, structure, trivy } from "./static.ts";

export const STATIC_ENGINES: StaticEngine[] = [structure, semgrep, trivy, gitleaks, hadolint, projectChecks];
/** A ordem importa: medir primeiro, gravar dados de teste depois, enviar dados inválidos e simular ataques por último. */
export const LIVE_ENGINES: LiveEngine[] = [browser, k6, database, functional, schemathesis, zap];
/** Motores de agente de IA, desligados por padrão: só rodam quando o usuário marca a pista e o serviço está configurado. */
export const AGENT_ENGINES: LiveEngine[] = [shannon, decepticon];
export const ALL_ENGINES = [...STATIC_ENGINES, ...LIVE_ENGINES, ...AGENT_ENGINES];
