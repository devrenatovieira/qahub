import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectProject } from "../src/core/detect.ts";
import { exampleEnv } from "../src/core/env.ts";
import { isGitUrl, isRealEnvFile, projectName, takeSnapshot } from "../src/core/intake.ts";
import { loadProjectConfig } from "../src/core/pipeline.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "qahub-"));
  await mkdir(path.join(dir, "app", "sub"), { recursive: true });
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const put = async (file: string, text: string) => {
  await mkdir(path.dirname(path.join(dir, "app", file)), { recursive: true });
  await writeFile(path.join(dir, "app", file), text);
};

describe("cópia do projeto", () => {
  it("deixa de fora .env reais, dependências e links que saem do projeto", async () => {
    await put("a.js", "1");
    await put(".env", "X=1");
    await put("sub/.env.production", "X=1");
    await put(".env.example", "X=");
    await put("node_modules/x/i.js", "1");
    await writeFile(path.join(dir, "fora.txt"), "privado");
    await symlink("../fora.txt", path.join(dir, "app", "escapa"));
    await symlink("a.js", path.join(dir, "app", "interno"));
    const s = await takeSnapshot(path.join(dir, "app"), path.join(dir, "copia"), false);
    expect((await readdir(s.dir)).sort()).toEqual([".env.example", "a.js", "interno", "sub"]);
    expect(s.excludedEnvFiles.sort()).toEqual([".env", "sub/.env.production"]);
    expect(s.excludedLinks).toEqual(["escapa"]);
    expect(await readFile(path.join(dir, "app", ".env"), "utf8")).toBe("X=1");
  });

  it("inclui .env só quando pedido", async () => {
    await put(".env", "X=1");
    await takeSnapshot(path.join(dir, "app"), path.join(dir, "copia"), true);
    await expect(access(path.join(dir, "copia", ".env"))).resolves.toBeUndefined();
  });

  it("reconhece origens e nomes", () => {
    expect(isGitUrl("https://github.com/a/b.git")).toBe(true);
    expect(isGitUrl("git@gitlab.com:a/b.git")).toBe(true);
    expect(isGitUrl("ext::sh -c id")).toBe(false);
    expect(isGitUrl("--upload-pack=x")).toBe(false);
    expect(projectName("git@gitlab.com:a/loja.git")).toBe("loja");
    expect(isRealEnvFile(".env.local")).toBe(true);
    expect(isRealEnvFile(".env.example")).toBe(false);
  });
});

it("usa os valores de exemplo, com o módulo prevalecendo sobre a raiz", async () => {
  await put(".env.example", "A=raiz\nB=1\nVAZIA=\nPORT=9999\n");
  await put("web/.env.example", "A=modulo\n");
  await put("web/.env", "A=real\n");
  expect(await exampleEnv(path.join(dir, "app"), "web")).toEqual({ A: "modulo", B: "1" });
});

describe("detecção", () => {
  it("separa módulos de um monorepo e herda o lockfile da raiz", async () => {
    await put("pnpm-lock.yaml", "");
    await put("package.json", '{"scripts":{"test":"x"}}');
    await put("web/package.json", '{"dependencies":{"next":"1"},"scripts":{"start":"next start"}}');
    await put("web/a.test.ts", "");
    await put("api/requirements.txt", "fastapi==1\npsycopg2-binary\n");
    const p = await detectProject(path.join(dir, "app"), "/x/loja", false);
    expect(p.services.map((s) => [s.path, s.ecosystem, s.kind, s.packageManager, s.testFiles])).toEqual([
      [".", "node", "library", "pnpm", 0],
      ["api", "python", "api", undefined, 0],
      ["web", "node", "web", "pnpm", 1],
    ]);
    expect(p.databases).toContain("PostgreSQL");
  });

  it("recusa qahub.yaml com chave desconhecida e aplica padrões", async () => {
    expect((await loadProjectConfig(path.join(dir, "app"))).performance.vus).toBe(10);
    await put("qahub.yaml", "url: https://exemplo.com");
    await expect(loadProjectConfig(path.join(dir, "app"))).rejects.toThrow("qahub.yaml inválido");
  });
});
