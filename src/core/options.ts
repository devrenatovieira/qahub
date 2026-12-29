import { z } from "zod";

export const runOptionsSchema = z.object({
  /** Pasta, endereço git, ou — no modo blackbox — a URL do site em produção. */
  source: z.string().default(""),
  /** blackbox: testa um site em produção só pela URL, sem a fonte. */
  mode: z.enum(["static", "standard", "deep", "blackbox"]).default("standard"),
  /** Aplicação já em execução; quando presente, nenhum ambiente é criado. */
  url: z.url({ protocol: /^https?$/ }).optional(),
  /** Declaração de que há permissão para testar uma URL que não é local. */
  authorized: z.boolean().default(false),
  /** Copia os .env reais para a área de análise. Desligado por segurança. */
  withEnv: z.boolean().default(false),
  only: z.array(z.string()).optional(),
  sarif: z.array(z.string()).default([]),
  /** Pistas de agente de IA a ligar (pentest etc). Desligadas por padrão. */
  agents: z.array(z.enum(["pentest", "decepticon"])).default([]),
});
export type RunOptions = z.infer<typeof runOptionsSchema>;
export type RunOptionsInput = z.input<typeof runOptionsSchema>;

/** qahub.yaml: vem do projeto analisado, portanto é tratado como não confiável. */
export const projectConfigSchema = z.strictObject({
  env: z.record(z.string(), z.coerce.string()).default({}),
  start: z.string().optional(),
  headers: z.record(z.string(), z.string()).default({}),
  /** Usuário de teste para o testador automático passar da tela de entrada. */
  login: z.strictObject({ path: z.string().startsWith("/").default("/"), user: z.string(), password: z.string() }).optional(),
  disable: z.array(z.string()).default([]),
  maxPages: z.number().int().min(1).max(200).default(15),
  performance: z
    .strictObject({
      vus: z.number().int().min(1).max(500).default(10),
      seconds: z.number().int().min(5).max(1800).default(20),
      p95Ms: z.number().positive().default(800),
      errorRate: z.number().min(0).max(1).default(0.01),
    })
    .prefault({}),
});
export type ProjectConfig = z.infer<typeof projectConfigSchema>;
