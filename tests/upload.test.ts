import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.ts";
import { createApp, safeRelPath } from "../src/server/index.ts";

it("safeRelPath rejeita travessia e normaliza", () => {
  expect(safeRelPath("src/app.ts")).toBe("src/app.ts");
  expect(safeRelPath("meuapp/sub/a.txt")).toBe("meuapp/sub/a.txt");
  expect(safeRelPath("../etc/passwd")).toBeNull();
  expect(safeRelPath("a/../b")).toBeNull();
  expect(safeRelPath("/abs/x")).toBe("abs/x");
  expect(safeRelPath("")).toBeNull();
  expect(safeRelPath("a/\u0000/b")).toBeNull();
});

describe("endpoint de upload (/api/uploads)", () => {
  let dir: string;
  let store: Store;
  const queue = { add: () => "x", cancel: () => true };
  const headers = { host: "127.0.0.1:4400", origin: "http://127.0.0.1:4400", authorization: "Bearer test-token" };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "qahub-up-"));
    store = new Store(dir);
  });
  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("grava os arquivos preservando a estrutura e devolve a origem", async () => {
    const app = createApp(store, queue, { token: "test-token" });
    const form = new FormData();
    form.append("meuapp/index.js", new File(["console.log(1)"], "index.js"));
    form.append("meuapp/sub/a.txt", new File(["oi"], "a.txt"));
    const res = await app.request("/api/uploads", { method: "POST", headers, body: form });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { source: string; files: number };
    expect(body.files).toBe(2);
    expect(body.source.startsWith(path.join(dir, "uploads"))).toBe(true);
    expect(await readFile(path.join(body.source, "meuapp/index.js"), "utf8")).toBe("console.log(1)");
    expect(await readFile(path.join(body.source, "meuapp/sub/a.txt"), "utf8")).toBe("oi");
  });

  it("recusa envio sem arquivos e descarta nomes inseguros", async () => {
    const app = createApp(store, queue, { token: "test-token" });
    const empty = await app.request("/api/uploads", { method: "POST", headers, body: new FormData() });
    expect(empty.status).toBe(400);

    const form = new FormData();
    form.append("../fora.txt", new File(["x"], "fora.txt"));
    const onlyBad = await app.request("/api/uploads", { method: "POST", headers, body: form });
    // Nome inseguro é ignorado; sem nenhum arquivo válido, o envio é recusado.
    expect(onlyBad.status).toBe(400);
  });

  it("recusa POST não-multipart fora do upload (continua exigindo JSON)", async () => {
    const app = createApp(store, queue, { token: "test-token" });
    const res = await app.request("/api/uploads", { method: "POST", headers: { ...headers, "content-type": "text/plain" }, body: "x" });
    expect(res.status).toBe(415);
  });
});
