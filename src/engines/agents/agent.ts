import { isIP } from "node:net";
import type { LiveContext } from "../engine.ts";

/** Motores de agente de IA (pentest, teste funcional por IA). Ficam desligados até o usuário marcar a pista e configurar o serviço. */
export const AGENT_IDS = ["pentest", "decepticon"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** Endereço e credencial de um serviço de agente já no ar, lidos do ambiente do QA Hub (nunca do projeto analisado). */
export interface AgentService {
  url: string;
  token: string;
  model?: string;
  timeoutMs: number;
  /** Intervalo entre consultas de progresso. */
  pollMs: number;
}

/** Lê a configuração de um agente das variáveis `QAHUB_<NOME>_URL/TOKEN/MODEL`. Devolve null com o motivo quando falta algo. */
export function agentService(name: string): AgentService | { error: string } {
  const prefix = `QAHUB_${name.toUpperCase()}`;
  const url = process.env[`${prefix}_URL`]?.trim();
  const token = process.env[`${prefix}_TOKEN`]?.trim();
  if (!url || !token) return { error: `defina ${prefix}_URL e ${prefix}_TOKEN apontando para um ${name} no ar` };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { error: `${prefix}_URL não é um endereço válido` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { error: `${prefix}_URL precisa ser http ou https` };
  if (parsed.username || parsed.password) return { error: `${prefix}_URL não pode conter usuário ou senha; use ${prefix}_TOKEN` };
  const timeout = Number(process.env[`${prefix}_TIMEOUT_MS`]);
  const poll = Number(process.env[`${prefix}_POLL_MS`]);
  return {
    url: parsed.origin,
    token,
    model: process.env[`${prefix}_MODEL`]?.trim() || undefined,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 20_000,
    pollMs: Number.isFinite(poll) && poll > 0 ? poll : 5_000,
  };
}

export const hasError = (s: AgentService | { error: string }): s is { error: string } => "error" in s;

/** Endereço no ar que o agente externo precisa alcançar: só a aplicação informada pelo usuário, nunca o ambiente efêmero interno. */
export function liveTarget(ctx: LiveContext): string | null {
  if (ctx.env.info.strategy !== "external") return null;
  return ctx.env.info.endpoints.find((e) => e.status < 500)?.url ?? ctx.env.info.endpoints[0]?.url ?? null;
}

export const scopeKind = (host: string): "ip" | "domain" => (isIP(host) ? "ip" : "domain");

/** Cliente HTTP mínimo: Bearer, sem seguir redirecionamento (o token não vaza para outro destino) e com prazo. */
export function agentClient(service: AgentService, signal?: AbortSignal) {
  const call = async (method: string, path: string, body?: unknown, accept = "application/json"): Promise<Response> => {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), service.timeoutMs);
    try {
      return await fetch(new URL(path, service.url), {
        method,
        redirect: "manual",
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${service.token}`,
          accept,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  };
  const json = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const r = await call(method, path, body);
    const text = await r.text();
    if (r.status >= 300) throw new Error(`${method} ${path} respondeu ${r.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
    return text.trim() ? JSON.parse(text) : {};
  };
  const text = async (method: string, path: string, accept: string): Promise<string> => {
    const r = await call(method, path, undefined, accept);
    const body = await r.text();
    if (r.status >= 300) throw new Error(`${method} ${path} respondeu ${r.status}`);
    return body;
  };
  return { json, text };
}
