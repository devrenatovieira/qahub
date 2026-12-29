import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { serve as listen } from "@hono/node-server";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { accessInputSchema } from "../core/access.ts";
import { cleanupRun } from "../core/docker.ts";
import { runLabel } from "../core/intake.ts";
import { type RunOptions, runOptionsSchema } from "../core/options.ts";
import { executeRun, newRunId, SHUTDOWN, validateOptions } from "../core/pipeline.ts";
import type { Store } from "../core/store.ts";
import { isRole, type User } from "../core/users.ts";
import { reportPdf } from "../report/pdf.ts";
import { listFolders } from "./folders.ts";

/** Uma execução por vez: em paralelo, uma distorceria as medidas de desempenho da outra. */
export class RunQueue {
  private readonly waiting: { id: string; options: RunOptions }[] = [];
  private active: { id: string; abort: AbortController } | null = null;
  private readonly store: Store;
  private readonly execute: typeof executeRun;

  constructor(store: Store, execute: typeof executeRun = executeRun) {
    this.store = store;
    this.execute = execute;
  }

  add(options: RunOptions): string {
    const id = newRunId();
    this.store.createRun(id, runLabel(options.source, options.mode), options, "server");
    this.waiting.push({ id, options });
    void this.drain();
    return id;
  }

  resume(runs: { id: string; options: RunOptions }[]): void {
    this.waiting.push(...runs);
    void this.drain();
  }

  cancel(id: string): boolean {
    if (this.active?.id === id) {
      this.active.abort.abort();
      return true;
    }
    const i = this.waiting.findIndex((w) => w.id === id);
    if (i < 0) return false;
    this.waiting.splice(i, 1);
    this.store.fail(id, "canceled", "Execução cancelada");
    return true;
  }

  async stop(): Promise<void> {
    // As que esperam continuam na fila gravada e voltam na próxima vez.
    this.waiting.length = 0;
    this.active?.abort.abort(SHUTDOWN);
    for (let i = 0; this.active && i < 100; i++) await new Promise((r) => setTimeout(r, 200));
  }

  private async drain(): Promise<void> {
    if (this.active) return;
    const next = this.waiting.shift();
    if (!next) return;
    const abort = new AbortController();
    this.active = { id: next.id, abort };
    try {
      await this.execute(this.store, next.id, next.options, { signal: abort.signal });
    } catch {
      // executeRun já registrou a falha no histórico.
    } finally {
      this.active = null;
      void this.drain();
    }
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".md": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".sarif": "application/json",
};

/** Resolve um caminho pedido pela rede sem deixar escapar da pasta permitida. */
export async function resolveInside(root: string, requested: string): Promise<string | null> {
  const base = await realpath(root).catch(() => null);
  const file = await realpath(path.join(root, requested)).catch(() => null);
  if (!base || !file?.startsWith(base + path.sep)) return null;
  return (await stat(file)).isFile() ? file : null;
}

/** Caminho relativo seguro para um arquivo enviado: sem raiz, sem "..", sem bytes de controle. */
export function safeRelPath(name: string): string | null {
  const segments = name.replace(/\\/g, "/").split("/");
  if (segments.some((s) => s === "..")) return null;
  const parts = segments.map((s) => s.trim()).filter((s) => s && s !== ".");
  if (!parts.length || parts.some((s) => s.length > 255 || [...s].some((ch) => ch.charCodeAt(0) < 0x20))) return null;
  const joined = parts.join("/");
  return joined.length > 1024 ? null : joined;
}

const fileResponse = (file: string, headers: Record<string, string> = {}) =>
  new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "x-content-type-options": "nosniff", ...headers },
  });

/** Eventos de controle manual que o painel envia para a página ao vivo. Coordenadas como fração [0,1] da imagem. */
const controlSchema = z.object({
  folder: z.enum(["browser", "functional"]),
  events: z
    .array(
      z.object({
        t: z.enum(["take", "release", "move", "click", "wheel", "text", "key"]),
        fx: z.number().min(0).max(1).optional(),
        fy: z.number().min(0).max(1).optional(),
        button: z.number().int().min(0).max(2).optional(),
        double: z.boolean().optional(),
        deltaY: z.number().min(-5000).max(5000).optional(),
        key: z.string().max(40).optional(),
        text: z.string().max(2000).optional(),
      }),
    )
    .min(1)
    .max(100),
});

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

const SESSION_COOKIE = "qahub_session";
/** Usuário virtual do token mestre (CLI/API): sempre admin, não vem do banco. */
const MASTER_USER: User = { id: "token", username: "token", role: "admin", createdAt: "" };

export function createApp(
  store: Store,
  queue: Pick<RunQueue, "add" | "cancel">,
  options: { token?: string; webRoot?: string; setupCode?: string } = {},
): Hono<{ Variables: { user: User } }> {
  const app = new Hono<{ Variables: { user: User } }>();
  const webRoot = options.webRoot ?? path.resolve(import.meta.dirname, "../../web/dist");
  const artifactsOf = (id: string) => path.join(store.dir, "runs", id, "artifacts");
  const cookieOpts = { httpOnly: true, sameSite: "Strict" as const, path: "/", maxAge: 7 * 86400 };

  // Este servidor executa código de projetos: um site aberto no navegador não pode comandá-lo.
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    if (!["GET", "HEAD"].includes(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) return c.json({ error: "Origem não permitida" }, 403);
      if (c.req.method === "POST" && !c.req.header("content-type")?.startsWith("application/json")) {
        // O upload de projeto é multipart; o resto da API é JSON. A checagem de origem acima continua valendo.
        const upload = c.req.path === "/api/uploads" && (c.req.header("content-type") ?? "").startsWith("multipart/form-data");
        if (!upload) return c.json({ error: "Envie JSON" }, 415);
      }
    }
    // Autentica por token mestre (CLI/API) ou por sessão de usuário (painel).
    const authz = c.req.header("authorization") ?? "";
    const basic = authz.match(/^Basic (.+)$/)?.[1];
    const token = basic
      ? Buffer.from(basic, "base64")
          .toString()
          .replace(/^[^:]*:/, "")
      : authz.replace(/^Bearer /, "");
    const user = options.token && token && same(token, options.token) ? MASTER_USER : store.users.userForToken(getCookie(c, SESSION_COOKIE) ?? "");
    if (user) c.set("user", user);

    const p = c.req.path;
    const publicRoute =
      (c.req.method === "GET" && !p.startsWith("/api/")) ||
      p === "/api/auth/status" ||
      (c.req.method === "POST" && (p === "/api/auth/login" || p === "/api/setup"));
    if (!publicRoute && !user) return c.json({ error: "Faça login para usar o QA Hub." }, 401);
    if (user && p.startsWith("/api/users")) {
      if (user.role !== "admin") return c.json({ error: "Apenas administradores gerenciam usuários." }, 403);
    } else if (user && !["GET", "HEAD"].includes(c.req.method) && p.startsWith("/api/") && !p.startsWith("/api/auth/")) {
      if (user.role === "leitor") return c.json({ error: "Seu perfil é somente leitura." }, 403);
    }
    await next();
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
  });

  app.get("/api/folders", async (c) => {
    try {
      return c.json(await listFolders(c.req.query("path")));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Não foi possível abrir a pasta" }, 400);
    }
  });
  app.get("/api/access", (c) => c.json(store.access.describe(c.req.query("source") ?? "")));
  app.delete("/api/access", (c) => {
    store.access.forget(c.req.query("source") ?? "");
    return c.json({ ok: true });
  });
  app.get("/api/runs", (c) => c.json(store.listRuns()));
  app.post("/api/runs", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = runOptionsSchema.safeParse(body);
    const access = z.object({ access: accessInputSchema.optional() }).safeParse(body);
    if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400);
    if (!access.success) return c.json({ error: "Confira os dados de acesso: há um campo sem nome ou longo demais" }, 400);
    try {
      const options = await validateOptions(parsed.data);
      // Guardado à parte: as opções da execução ficam no histórico, e senhas não podem ir junto.
      if (access.data?.access) store.access.save(options.source, access.data.access);
      return c.json({ id: queue.add(options) }, 202);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Pedido inválido" }, 400);
    }
  });
  app.get("/api/runs/:id", (c) => {
    const run = store.getRun(c.req.param("id"));
    return run
      ? c.json({ run, report: store.getReport(run.id) ?? null, partial: store.getPartial(run.id) ?? null })
      : c.json({ error: "Execução não encontrada" }, 404);
  });
  app.delete("/api/runs/:id", async (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Execução não encontrada" }, 404);
    if (!store.deleteRun(run.id)) return c.json({ error: "Cancele a análise antes de excluir" }, 409);
    await rm(path.join(store.dir, "runs", run.id), { recursive: true, force: true });
    return c.json({ ok: true });
  });
  // Cria outra análise com as mesmas opções; a original continua (no histórico, ou ainda rodando) para comparação.
  // Reprocessar é permitido mesmo com a original na fila ou em andamento: a nova entra em paralelo, atrás dela.
  app.post("/api/runs/:id/rerun", async (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Execução não encontrada" }, 404);
    try {
      const saved = store.getOptions(run.id);
      if (!saved) return c.json({ error: "Execução não encontrada" }, 404);
      return c.json({ id: queue.add(await validateOptions(saved)) }, 202);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Não foi possível reprocessar" }, 400);
    }
  });
  app.post("/api/runs/:id/cancel", (c) => (queue.cancel(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Esta execução já terminou" }, 409)));
  // Controle manual da tela ao vivo: o painel envia cliques/teclas; o robô pausa e os repassa à página.
  app.post("/api/runs/:id/control", async (c) => {
    const id = c.req.param("id");
    if (store.getRun(id)?.status !== "running") return c.json({ error: "A análise não está em andamento" }, 409);
    const parsed = controlSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Comando de controle inválido" }, 400);
    const dir = path.join(artifactsOf(id), parsed.data.folder);
    const lines = parsed.data.events.map((e) => JSON.stringify(e)).join("\n");
    try {
      await mkdir(dir, { recursive: true });
      await appendFile(path.join(dir, "control.jsonl"), `${lines}\n`);
      return c.json({ ok: true });
    } catch {
      return c.json({ error: "Não foi possível enviar o controle" }, 500);
    }
  });
  // Upload de um projeto do navegador do cliente: os arquivos viram a origem da análise no servidor.
  app.post("/api/uploads", async (c) => {
    const form = await c.req.formData().catch(() => null);
    if (!form) return c.json({ error: "Envio inválido" }, 400);
    const base = path.join(store.dir, "uploads", randomUUID());
    const MAX_FILES = 8000;
    const MAX_TOTAL = 300 * 1024 * 1024;
    const MAX_ONE = 30 * 1024 * 1024;
    let count = 0;
    let total = 0;
    try {
      await mkdir(base, { recursive: true });
      for (const [field, value] of form) {
        if (!(value instanceof File)) continue;
        const rel = safeRelPath(field || value.name);
        if (!rel) continue;
        if (value.size > MAX_ONE) throw new Error(`Arquivo grande demais no projeto: ${rel}`);
        count++;
        total += value.size;
        if (count > MAX_FILES || total > MAX_TOTAL)
          throw new Error("O projeto é grande demais para enviar. Remova pastas pesadas (node_modules, build) e tente de novo.");
        const dest = path.join(base, rel);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from(await value.arrayBuffer()));
      }
      if (!count) throw new Error("Nenhum arquivo foi enviado.");
      return c.json({ source: base, files: count });
    } catch (e) {
      await rm(base, { recursive: true, force: true });
      return c.json({ error: e instanceof Error ? e.message : "Falha no envio" }, 400);
    }
  });
  app.get("/api/runs/:id/events", (c) => {
    const id = c.req.param("id");
    if (!store.getRun(id)) return c.json({ error: "Execução não encontrada" }, 404);
    return streamSSE(c, async (stream) => {
      let after = Number(c.req.header("last-event-id")) || 0;
      while (!stream.aborted) {
        // Lê o estado antes dos eventos para não perder o último deles.
        const status = store.getRun(id)?.status;
        for (const { seq, event } of store.events(id, after)) {
          after = seq;
          await stream.writeSSE({ id: String(seq), data: JSON.stringify(event) });
        }
        if (status !== "running" && status !== "queued") {
          await stream.writeSSE({ event: "end", data: status ?? "" });
          return;
        }
        await stream.sleep(500);
      }
    });
  });
  app.get("/api/runs/:id/report.pdf", async (c) => {
    const id = c.req.param("id");
    const report = store.getReport(id);
    if (!report) return c.json({ error: "O relatório ainda não existe" }, 404);
    try {
      return fileResponse(await reportPdf(report, artifactsOf(id)), { "content-disposition": `attachment; filename="qahub-${id}.pdf"` });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Não foi possível gerar o PDF" }, 500);
    }
  });
  app.get("/api/runs/:id/files/*", async (c) => {
    const id = c.req.param("id");
    if (!store.getRun(id)) return c.json({ error: "Execução não encontrada" }, 404);
    const prefix = `/api/runs/${id}/files/`;
    const file = await resolveInside(artifactsOf(id), decodeURIComponent(c.req.path.slice(prefix.length)));
    // Artefatos vêm do projeto analisado: nunca executam na origem do painel.
    return file
      ? fileResponse(file, { "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self'" })
      : c.json({ error: "Arquivo não encontrado" }, 404);
  });
  // --- Autenticação e usuários ---
  app.get("/api/auth/status", (c) => c.json({ needsSetup: store.users.count() === 0, user: c.get("user") ?? null }));
  app.post("/api/setup", async (c) => {
    if (store.users.count() > 0) return c.json({ error: "O QA Hub já tem administrador. Faça login." }, 409);
    if (!options.setupCode) return c.json({ error: "Configuração indisponível no momento." }, 400);
    const body = (await c.req.json().catch(() => null)) as { code?: string; username?: string; password?: string } | null;
    if (!body || !same(String(body.code ?? ""), options.setupCode))
      return c.json({ error: "Código de setup inválido. Veja o código no terminal do servidor." }, 403);
    try {
      const admin = store.users.create(String(body.username ?? ""), String(body.password ?? ""), "admin");
      setCookie(c, SESSION_COOKIE, store.users.openSession(admin.id), cookieOpts);
      return c.json({ user: admin });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Falha na configuração" }, 400);
    }
  });
  app.post("/api/auth/login", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { username?: string; password?: string } | null;
    const user = body ? store.users.verify(String(body.username ?? ""), String(body.password ?? "")) : null;
    if (!user) return c.json({ error: "Usuário ou senha incorretos." }, 401);
    setCookie(c, SESSION_COOKIE, store.users.openSession(user.id), cookieOpts);
    return c.json({ user });
  });
  app.post("/api/auth/logout", (c) => {
    const t = getCookie(c, SESSION_COOKIE);
    if (t) store.users.closeSession(t);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });
  app.get("/api/users", (c) => c.json(store.users.list()));
  app.post("/api/users", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { username?: string; password?: string; role?: string } | null;
    if (!body || !isRole(body.role)) return c.json({ error: "Informe usuário, senha e papel (admin, operador ou leitor)." }, 400);
    try {
      return c.json({ user: store.users.create(String(body.username ?? ""), String(body.password ?? ""), body.role) }, 201);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Não foi possível criar o usuário" }, 400);
    }
  });
  app.delete("/api/users/:id", (c) => {
    if (c.req.param("id") === c.get("user").id) return c.json({ error: "Você não pode excluir a própria conta." }, 400);
    try {
      store.users.remove(c.req.param("id"));
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Não foi possível excluir" }, 400);
    }
  });
  app.all("/api/*", (c) => c.json({ error: "Rota inexistente" }, 404));

  app.get("*", async (c) => {
    const file = (await resolveInside(webRoot, c.req.path)) ?? (await resolveInside(webRoot, "index.html"));
    if (!file) return c.text("O painel ainda não foi compilado. Rode: pnpm build", 503);
    return fileResponse(file, {
      "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
  });
  return app;
}

export async function serve(store: Store, options: { port: number; host: string; token?: string }): Promise<void> {
  // Sem nenhum usuário ainda: gera um código de setup, mostrado só no terminal, para criar o primeiro admin.
  const setupCode = store.users.count() === 0 ? randomBytes(6).toString("hex") : undefined;
  const { ids, resume } = store.recover();
  for (const id of ids) await cleanupRun(id).catch(() => {});
  const queue = new RunQueue(store);
  const server = listen({ fetch: createApp(store, queue, { token: options.token, setupCode }).fetch, port: options.port, hostname: options.host });
  await once(server, "listening");
  if (resume.length) console.log(`Retomando análises interrompidas: ${resume.length}`);
  queue.resume(resume);
  console.log(`QA Hub em http://${options.host}:${options.port}`);
  if (setupCode) console.log(`\n  Primeiro acesso — crie o administrador no painel com este código de setup:\n\n      ${setupCode}\n`);
  await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
  console.log("Encerrando...");
  await queue.stop();
  server.close();
  store.close();
  process.exit(0);
}
