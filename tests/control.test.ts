import { appendFileSync, mkdtempSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunOptions, runOptionsSchema } from "../src/core/options.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/index.ts";

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const limit = Date.now() + ms;
  while (Date.now() < limit) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("condição não atingida a tempo");
};

describe("controle manual no robô (control.mjs)", () => {
  it("assume, repassa cliques/teclas na escala certa e devolve", async () => {
    const out = mkdtempSync(path.join(tmpdir(), "qahub-ctl-"));
    process.env.OUT = out;
    const file = path.join(out, "control.jsonl");
    const write = (obj: unknown) => appendFileSync(file, `${JSON.stringify(obj)}\n`);

    const calls = { move: [] as number[][], click: [] as unknown[], wheel: [] as number[][], text: [] as string[], press: [] as string[] };
    const page = {
      viewportSize: () => ({ width: 1000, height: 800 }),
      mouse: {
        move: async (x: number, y: number) => void calls.move.push([x, y]),
        click: async (x: number, y: number, opts: unknown) => void calls.click.push([x, y, opts]),
        wheel: async (dx: number, dy: number) => void calls.wheel.push([dx, dy]),
      },
      keyboard: {
        insertText: async (t: string) => void calls.text.push(t),
        press: async (k: string) => void calls.press.push(k),
      },
    };

    // runner/*.mjs é JS puro sem declaração de tipos; o shape é garantido pelo próprio teste.
    // @ts-expect-error módulo sem arquivo de tipos
    const mod = (await import("../runner/control.mjs")) as {
      attachControl: (getPage: () => unknown) => { manual: () => boolean; gate: () => Promise<void>; stop: () => void };
    };
    const ctl = mod.attachControl(() => page);
    try {
      // Antes de assumir, o clique é ignorado.
      write({ t: "click", fx: 0.9, fy: 0.9 });
      write({ t: "take" });
      await waitFor(() => ctl.manual());
      expect(calls.click.length).toBe(0);

      // Coordenadas chegam como fração e viram pixels do viewport.
      write({ t: "click", fx: 0.5, fy: 0.25, button: 0 });
      await waitFor(() => calls.click.length === 1);
      expect((calls.click[0] as [number, number])[0]).toBe(500);
      expect((calls.click[0] as [number, number])[1]).toBe(200);

      write({ t: "text", text: "oi" });
      await waitFor(() => calls.text.includes("oi"));
      write({ t: "key", key: "Enter" });
      await waitFor(() => calls.press.includes("Enter"));

      // gate() segura enquanto no controle e solta ao devolver.
      let released = false;
      const gate = ctl.gate().then(() => {
        released = true;
      });
      await new Promise((r) => setTimeout(r, 150));
      expect(released).toBe(false);
      write({ t: "release" });
      await gate;
      expect(ctl.manual()).toBe(false);

      // Depois de devolver, novos cliques são ignorados.
      write({ t: "click", fx: 0.1, fy: 0.1 });
      await new Promise((r) => setTimeout(r, 250));
      expect(calls.click.length).toBe(1);
    } finally {
      ctl.stop();
      await rm(out, { recursive: true, force: true });
    }
  });
});

describe("endpoint de controle (/api/runs/:id/control)", () => {
  let dir: string;
  let store: Store;
  const queue = { add: () => "x", cancel: () => true };
  const options = (): RunOptions => runOptionsSchema.parse({ source: "/tmp/x", url: "http://127.0.0.1:3000", mode: "standard" });
  const headers = { host: "127.0.0.1:4400", "content-type": "application/json", origin: "http://127.0.0.1:4400", authorization: "Bearer test-token" };
  const post = (body: unknown) => ({ method: "POST", headers, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "qahub-srv-"));
    store = new Store(dir);
  });
  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("grava os eventos no arquivo da pasta ao vivo quando a análise roda", async () => {
    const app = createApp(store, queue, { token: "test-token" });
    store.createRun("r1", "proj", options());
    store.setRunning("r1");
    const res = await app.request("/api/runs/r1/control", post({ folder: "browser", events: [{ t: "take" }, { t: "click", fx: 0.5, fy: 0.5 }] }));
    expect(res.status).toBe(200);
    const saved = await readFile(path.join(dir, "runs", "r1", "artifacts", "browser", "control.jsonl"), "utf8");
    const lines = saved.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? "").t).toBe("take");
  });

  it("recusa pasta inválida e análise que não está rodando", async () => {
    const app = createApp(store, queue, { token: "test-token" });
    store.createRun("r2", "proj", options()); // fica 'queued'
    expect((await app.request("/api/runs/r2/control", post({ folder: "browser", events: [{ t: "take" }] }))).status).toBe(409);
    store.setRunning("r2");
    expect((await app.request("/api/runs/r2/control", post({ folder: "../etc", events: [{ t: "take" }] }))).status).toBe(400);
    expect((await app.request("/api/runs/r2/control", post({ folder: "browser", events: [] }))).status).toBe(400);
  });
});
