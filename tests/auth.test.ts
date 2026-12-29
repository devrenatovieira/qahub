import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/index.ts";

describe("UserStore", () => {
  let dir: string;
  let store: Store;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "qahub-usr-"));
    store = new Store(dir);
  });
  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("cria, verifica senha e abre sessão", () => {
    expect(store.users.count()).toBe(0);
    const u = store.users.create("Renato", "segredo123", "admin");
    expect(u.username).toBe("renato");
    expect(store.users.verify("renato", "segredo123")?.id).toBe(u.id);
    expect(store.users.verify("renato", "errada")).toBeNull();
    const token = store.users.openSession(u.id);
    expect(store.users.userForToken(token)?.id).toBe(u.id);
    store.users.closeSession(token);
    expect(store.users.userForToken(token)).toBeNull();
  });

  it("recusa nome duplicado, senha curta e dados inválidos", () => {
    store.users.create("ana", "segredo123", "operador");
    expect(() => store.users.create("ana", "outrasenha", "leitor")).toThrow();
    expect(() => store.users.create("bob", "curta", "leitor")).toThrow();
    expect(() => store.users.create("x", "segredo123", "leitor")).toThrow();
  });

  it("não exclui o único administrador, mas exclui quando há outro", () => {
    const admin = store.users.create("chefe", "segredo123", "admin");
    expect(store.users.countByRole("admin")).toBe(1);
    expect(() => store.users.remove(admin.id)).toThrow();
    store.users.create("chefe2", "segredo123", "admin");
    expect(store.users.countByRole("admin")).toBe(2);
    store.users.remove(admin.id);
    expect(store.users.list().map((u) => u.username)).toEqual(["chefe2"]);
  });
});

describe("autenticação e usuários (HTTP)", () => {
  let dir: string;
  let store: Store;
  const queue = { add: () => "x", cancel: () => true };
  const base = { host: "127.0.0.1:4400", origin: "http://127.0.0.1:4400", "content-type": "application/json" };
  const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "qahub-auth-"));
    store = new Store(dir);
  });
  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("fluxo completo: setup, login, papéis e exclusão", async () => {
    const app = createApp(store, queue, { setupCode: "codigo-setup" });

    // Antes de qualquer usuário: precisa de setup.
    let res = await app.request("/api/auth/status");
    expect(((await res.json()) as { needsSetup: boolean }).needsSetup).toBe(true);

    // Rota protegida sem sessão → 401.
    expect((await app.request("/api/runs")).status).toBe(401);

    // Setup com código errado → 403.
    res = await app.request("/api/setup", { method: "POST", headers: base, body: JSON.stringify({ code: "x", username: "renato", password: "segredo123" }) });
    expect(res.status).toBe(403);

    // Setup correto cria o admin e abre sessão.
    res = await app.request("/api/setup", {
      method: "POST",
      headers: base,
      body: JSON.stringify({ code: "codigo-setup", username: "renato", password: "segredo123" }),
    });
    expect(res.status).toBe(200);
    const adminCookie = cookieOf(res);
    expect(adminCookie).toContain("qahub_session=");

    // Com a sessão do admin, /api/runs responde e /api/users lista.
    expect((await app.request("/api/runs", { headers: { cookie: adminCookie } })).status).toBe(200);

    // Admin cria um leitor e um operador.
    res = await app.request("/api/users", {
      method: "POST",
      headers: { ...base, cookie: adminCookie },
      body: JSON.stringify({ username: "leitora", password: "segredo123", role: "leitor" }),
    });
    expect(res.status).toBe(201);
    await app.request("/api/users", {
      method: "POST",
      headers: { ...base, cookie: adminCookie },
      body: JSON.stringify({ username: "op", password: "segredo123", role: "operador" }),
    });

    // Segundo setup é recusado (já há admin).
    res = await app.request("/api/setup", {
      method: "POST",
      headers: base,
      body: JSON.stringify({ code: "codigo-setup", username: "outro", password: "segredo123" }),
    });
    expect(res.status).toBe(409);

    // Leitor faz login, mas não pode criar análise nem gerenciar usuários.
    res = await app.request("/api/auth/login", { method: "POST", headers: base, body: JSON.stringify({ username: "leitora", password: "segredo123" }) });
    const leitorCookie = cookieOf(res);
    expect((await app.request("/api/runs", { method: "POST", headers: { ...base, cookie: leitorCookie }, body: "{}" })).status).toBe(403);
    expect((await app.request("/api/users", { headers: { cookie: leitorCookie } })).status).toBe(403);
    // Mas pode visualizar.
    expect((await app.request("/api/runs", { headers: { cookie: leitorCookie } })).status).toBe(200);

    // Login com senha errada → 401.
    expect(
      (await app.request("/api/auth/login", { method: "POST", headers: base, body: JSON.stringify({ username: "leitora", password: "nope" }) })).status,
    ).toBe(401);

    // Admin exclui a leitora.
    const leitora = store.users.list().find((u) => u.username === "leitora");
    res = await app.request(`/api/users/${leitora?.id}`, { method: "DELETE", headers: { ...base, cookie: adminCookie } });
    expect(res.status).toBe(200);
    expect(store.users.list().some((u) => u.username === "leitora")).toBe(false);
  });

  it("token mestre funciona como admin via Bearer", async () => {
    const app = createApp(store, queue, { token: "mestre-xyz", setupCode: "c" });
    const res = await app.request("/api/users", { headers: { authorization: "Bearer mestre-xyz" } });
    expect(res.status).toBe(200);
    expect((await app.request("/api/runs")).status).toBe(401);
  });
});
