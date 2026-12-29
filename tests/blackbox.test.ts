import { expect, it } from "vitest";
import { runLabel } from "../src/core/intake.ts";
import { runOptionsSchema } from "../src/core/options.ts";
import { validateOptions } from "../src/core/pipeline.ts";

const opts = (over: Record<string, unknown>) => runOptionsSchema.parse({ mode: "blackbox", source: "https://castteli.com.br", ...over });

it("blackbox: exige um endereço web válido", async () => {
  await expect(validateOptions(opts({ source: "/pasta/local" }))).rejects.toThrow(/endereço do site/i);
  await expect(validateOptions(opts({ source: "ftp://x.com" }))).rejects.toThrow(/http/i);
});

it("blackbox: endereço externo exige autorização e vira a aplicação no ar", async () => {
  await expect(validateOptions(opts({ authorized: false }))).rejects.toThrow(/permissão/i);
  const ok = await validateOptions(opts({ authorized: true }));
  expect(ok.url).toBe("https://castteli.com.br");
  expect(ok.mode).toBe("blackbox");
});

it("blackbox: site local não exige autorização", async () => {
  const ok = await validateOptions(opts({ source: "http://127.0.0.1:3000", authorized: false }));
  expect(ok.url).toBe("http://127.0.0.1:3000");
});

it("runLabel usa o host no blackbox e o nome do projeto fora dele", () => {
  expect(runLabel("https://www.castteli.com.br/pagina", "blackbox")).toBe("castteli.com.br");
  expect(runLabel("/home/eu/projetos/loja", "standard")).toBe("loja");
  expect(runLabel("https://github.com/eu/loja.git", "standard")).toBe("loja");
});
