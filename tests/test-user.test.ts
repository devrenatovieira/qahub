import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessStore, generateTestUser } from "../src/core/access.ts";

describe("usuário de teste gerado", () => {
  it("gera credenciais fortes e únicas", () => {
    const a = generateTestUser();
    const b = generateTestUser();
    expect(a.email).toMatch(/@/);
    expect(a.user).not.toBe(b.user);
    expect(a.email).not.toBe(b.email);
    expect(a.password.length).toBeGreaterThanOrEqual(10);
    // maiúscula, minúscula, número e símbolo
    expect(/[A-Z]/.test(a.password)).toBe(true);
    expect(/[a-z]/.test(a.password)).toBe(true);
    expect(/[0-9]/.test(a.password)).toBe(true);
    expect(/[^A-Za-z0-9]/.test(a.password)).toBe(true);
  });
});

describe("AccessStore com modo criar", () => {
  let dir: string;
  let store: AccessStore;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "qahub-ac-"));
    store = new AccessStore(dir);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("guarda o modo criar mesmo sem credenciais e devolve na descrição", () => {
    const src = "/proj/x";
    store.save(src, { path: "", user: "", email: "", create: true, signupPath: "/cadastro", fields: [] });
    const loaded = store.load(src);
    expect(loaded?.create).toBe(true);
    expect(loaded?.signupPath).toBe("/cadastro");
    const desc = store.describe(src);
    expect(desc?.create).toBe(true);
    expect(desc?.signupPath).toBe("/cadastro");
  });

  it("sem credenciais e sem modo criar, não guarda nada", () => {
    const src = "/proj/y";
    store.save(src, { path: "", user: "", email: "", create: false, signupPath: "", fields: [] });
    expect(store.load(src)).toBeUndefined();
  });
});
