import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { secretValues } from "../src/core/access.ts";
import { type RunOptions, runOptionsSchema } from "../src/core/options.ts";
import { type RunHandlers, SHUTDOWN } from "../src/core/pipeline.ts";
import { Store } from "../src/core/store.ts";
import type { FolderListing } from "../src/core/types.ts";
import { createApp, RunQueue } from "../src/server/index.ts";

let dir: string;
let store: Store;
const queue = { add: vi.fn(() => "novo"), cancel: vi.fn(() => true) };
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "qahub-"));
  store = new Store(dir);
  queue.add.mockClear();
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});
const TOKEN = "test-token";
const local = { host: "127.0.0.1:4400", authorization: `Bearer ${TOKEN}` };
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { ...local, "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

it("bloqueia outros sites, DNS rebinding e formulários", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  // Sem sessão nem token: qualquer rota protegida é negada (barra DNS rebinding, pois o cookie é por host).
  expect((await app.request("/api/runs", { headers: { host: "mal.example" } })).status).toBe(401);
  expect((await app.request("/api/runs", post({ source: dir }, { origin: "https://mal.example" }))).status).toBe(403);
  expect((await app.request("/api/runs", post({ source: dir }, { "content-type": "text/plain" }))).status).toBe(415);
  expect(queue.add).not.toHaveBeenCalled();
  expect((await app.request("/api/runs", post({ source: dir }, { origin: "http://127.0.0.1:4400" }))).status).toBe(202);
});

it("exige autenticação: sem sessão nem token nega, com token mestre libera", async () => {
  const app = createApp(store, queue, { token: "abc" });
  expect((await app.request("/api/runs", { headers: { host: "qa.local" } })).status).toBe(401);
  expect((await app.request("/api/runs", { headers: { host: "qa.local", authorization: "Bearer abc" } })).status).toBe(200);
});

it("exige autorização para endereço que não é local", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  expect((await app.request("/api/runs", post({ source: dir, url: "https://exemplo.com" }))).status).toBe(400);
  expect((await app.request("/api/runs", post({ source: dir, url: "http://127.0.0.1.exemplo.com" }))).status).toBe(400);
  expect((await app.request("/api/runs", post({ source: dir, url: "https://exemplo.com", authorized: true }))).status).toBe(202);
});

it("serve artefatos sem deixar sair da pasta", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  store.createRun("r1", "p", runOptionsSchema.parse({ source: dir }));
  const artifacts = path.join(dir, "runs", "r1", "artifacts");
  await mkdir(artifacts, { recursive: true });
  await writeFile(path.join(artifacts, "report.html"), "<script>1</script>");
  await symlink(path.join(dir, "qahub.db"), path.join(artifacts, "link"));
  const ok = await app.request("/api/runs/r1/files/report.html", { headers: local });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-security-policy")).toContain("sandbox");
  for (const p of ["..%2f..%2f..%2fqahub.db", "link"]) expect((await app.request(`/api/runs/r1/files/${p}`, { headers: local })).status).toBe(404);
});

it("a fila roda uma por vez e cancela a que espera", async () => {
  const started: string[] = [];
  let release = () => {};
  const execute = vi.fn(async (_s: Store, id: string, _o: RunOptions) => {
    started.push(id);
    await new Promise<void>((r) => {
      release = r;
    });
    throw new Error("falha simulada");
  });
  const q = new RunQueue(store, execute);
  const o = runOptionsSchema.parse({ source: dir });
  const [a, b, c] = [q.add(o), q.add(o), q.add(o)];
  expect(started).toEqual([a]);
  expect(q.cancel(b)).toBe(true);
  release();
  await vi.waitFor(() => expect(started).toEqual([a, c]));
  expect(store.getRun(b)?.status).toBe("canceled");
  release();
});

it("lista pastas para escolha, sem arquivos nem pastas ocultas", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  for (const d of ["loja/.git", "fotos", ".oculta", "node_modules"]) await mkdir(path.join(dir, "raiz", d), { recursive: true });
  await writeFile(path.join(dir, "raiz", "nota.txt"), "x");
  const list = (p: string, headers: Record<string, string> = local) => app.request(`/api/folders?path=${encodeURIComponent(p)}`, { headers });
  const body = (await (await list(path.join(dir, "raiz"))).json()) as FolderListing;
  expect(body.folders.map((f) => [f.name, f.project])).toEqual([
    ["fotos", false],
    ["loja", true],
  ]);
  expect((await list(path.join(dir, "raiz", "nota.txt"))).status).toBe(400);
  expect((await list(path.join(dir, "nada"))).status).toBe(400);
  expect((await list(dir, { host: "mal.example" })).status).toBe(401);
});

it("retoma as análises do painel depois de reiniciar, na mesma ordem", () => {
  const o = runOptionsSchema.parse({ source: dir });
  for (const [id, owner] of [
    ["a", "server"],
    ["b", "server"],
    ["t", "cli"],
  ] as const)
    store.createRun(id, "p", o, owner);
  store.setRunning("a");
  // Processo que com certeza não é o painel.
  const db = new DatabaseSync(path.join(dir, "qahub.db"));
  const kill = () => db.exec("UPDATE runs SET pid = 1, status = CASE WHEN id = 'a' THEN 'running' ELSE status END WHERE status IN ('queued', 'running')");
  kill();
  expect(store.recover().resume.map((r) => r.id)).toEqual(["a", "b"]);
  expect(store.getRun("t")?.status).toBe("failed");
  kill();
  expect(store.recover().resume.map((r) => r.id)).toEqual(["a", "b"]);
  kill();
  expect(store.recover().resume.map((r) => r.id)).toEqual(["b"]);
  expect(store.getRun("a")?.error).toContain("3 vezes");
  db.close();
});

it("encerrar o painel não cancela o que está na fila", async () => {
  const execute = vi.fn(async (s: Store, id: string, _o: RunOptions, h: RunHandlers = {}) => {
    await new Promise<void>((r) => h.signal?.addEventListener("abort", () => r()));
    if (h.signal?.reason === SHUTDOWN) s.suspend(id);
    throw new Error("parou");
  });
  const q = new RunQueue(store, execute);
  const o = runOptionsSchema.parse({ source: dir });
  const ids = [q.add(o), q.add(o)];
  await q.stop();
  expect(execute).toHaveBeenCalledTimes(1);
  expect(ids.map((id) => store.getRun(id)?.status)).toEqual(["queued", "queued"]);
});

it("exclui só análises terminadas, com seus arquivos", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  store.createRun("r1", "p", runOptionsSchema.parse({ source: dir }));
  await mkdir(path.join(dir, "runs", "r1"), { recursive: true });
  const remove = (headers = {}) => app.request("/api/runs/r1", { method: "DELETE", headers: { ...local, ...headers } });
  expect((await remove()).status).toBe(409);
  store.fail("r1", "canceled", "x");
  store.addEvent("r1", { at: "", kind: "log", message: "x" });
  expect((await remove({ origin: "https://mal.example" })).status).toBe(403);
  expect((await remove()).status).toBe(200);
  expect(store.getRun("r1")).toBeUndefined();
  expect(store.events("r1")).toEqual([]);
});

it("reprocessa com as mesmas opções e mantém a análise original", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  const project = path.join(dir, "projeto");
  await mkdir(project);
  const options = runOptionsSchema.parse({ source: project, mode: "deep", url: "https://exemplo.com", authorized: true });
  store.createRun("r1", "p", options);
  const rerun = (id = "r1") => app.request(`/api/runs/${id}/rerun`, post({}));
  expect((await rerun("nada")).status).toBe(404);
  // Reprocessar é permitido mesmo com a original ainda ativa: a nova entra em paralelo e a original é mantida.
  const parallel = await rerun();
  expect(parallel.status).toBe(202);
  expect(await parallel.json()).toEqual({ id: "novo" });
  expect(store.getRun("r1")?.status).not.toBe("canceled");
  // Continua funcionando depois que a original termina, sempre com as mesmas opções.
  store.fail("r1", "canceled", "x");
  expect((await rerun()).status).toBe(202);
  expect(queue.add).toHaveBeenCalledWith(options);
  expect(store.getRun("r1")?.status).toBe("canceled");
  await rm(project, { recursive: true });
  // Sem a pasta do projeto, as opções não validam mais.
  expect((await rerun()).status).toBe(400);
});

it("guarda os dados de acesso fora do histórico e nunca devolve segredos", async () => {
  const app = createApp(store, queue, { token: TOKEN });
  const access = {
    user: "ana",
    password: "valor-de-exemplo-1",
    fields: [
      { name: "CPF", value: "52998224725" },
      { name: "Token", value: "valor-de-exemplo-2" },
    ],
  };
  const send = (a: unknown) => app.request("/api/runs", post({ source: dir, access: a }));
  const read = async () => (await app.request(`/api/access?source=${encodeURIComponent(`${dir}/`)}`, { headers: local })).json();
  expect((await send(access)).status).toBe(202);
  expect(JSON.stringify(queue.add.mock.calls)).not.toContain("valor-de-exemplo");
  const shown = await read();
  expect(shown).toMatchObject({
    user: "ana",
    hasPassword: true,
    fields: [
      { name: "CPF", value: "52998224725" },
      { name: "Token", saved: true },
    ],
  });
  expect(JSON.stringify(shown)).not.toContain("valor-de-exemplo");
  const [file] = await readdir(path.join(dir, "access"));
  expect((await stat(path.join(dir, "access", file ?? ""))).mode & 0o777).toBe(0o600);

  // Em branco mantém o que estava salvo; vazio de propósito apaga.
  await send({ user: "bia", fields: [{ name: "Token" }] });
  expect(store.access.load(dir)).toMatchObject({ user: "bia", password: "valor-de-exemplo-1", fields: [{ name: "Token", value: "valor-de-exemplo-2" }] });
  expect(secretValues(store.access.load(dir))).toEqual(["valor-de-exemplo-1", "valor-de-exemplo-2"]);
  expect((await send({ fields: [{ name: "", value: "x" }] })).status).toBe(400);
  expect((await app.request(`/api/access?source=${encodeURIComponent(dir)}`, { method: "DELETE", headers: local })).status).toBe(200);
  expect(await read()).toBeNull();
});
