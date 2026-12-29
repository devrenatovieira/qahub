import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isGitUrl } from "./intake.ts";
import { isSecretField, type SavedAccess } from "./types.ts";

/** Dados que a pessoa informa para o teste passar da tela de entrada e preencher formulários. */
export const accessSchema = z.object({
  path: z.string().trim().max(300).default(""),
  user: z.string().trim().max(200).default(""),
  email: z.string().trim().max(200).default(""),
  password: z.string().max(500).default(""),
  /** Cria um usuário de teste pela tela de cadastro, em vez de usar credenciais informadas. */
  create: z.boolean().default(false),
  signupPath: z.string().trim().max(300).default(""),
  fields: z
    .array(z.object({ name: z.string().trim().min(1).max(60), value: z.string().max(500) }))
    .max(20)
    .default([]),
});
export type Access = z.infer<typeof accessSchema>;

/** Credenciais aleatórias para a conta de teste criada no app analisado. Geradas a cada análise. */
export function generateTestUser(): { name: string; user: string; email: string; password: string } {
  const rand = randomBytes(5).toString("hex");
  // Senha com maiúscula, minúscula, número e símbolo, para passar nas validações comuns.
  const password = `Qa!${randomBytes(9).toString("base64url")}7z`;
  return { name: "Usuario de Teste QA", user: `qa_teste_${rand}`, email: `qa.teste.${rand}@exemplo.test`, password };
}

/** Valores secretos em branco significam "manter o que está salvo": a tela nunca recebe o valor de volta. */
export const accessInputSchema = accessSchema.extend({
  password: z.string().max(500).optional(),
  fields: z
    .array(z.object({ name: z.string().trim().min(1).max(60), value: z.string().max(500).optional() }))
    .max(20)
    .default([]),
});
export type AccessInput = z.infer<typeof accessInputSchema>;

/** Fica fora do banco e dos relatórios, em arquivo que só o usuário do sistema lê. */
export class AccessStore {
  private readonly dir: string;
  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "access");
  }

  private file(source: string): string {
    const key = isGitUrl(source) ? source : path.resolve(source);
    return path.join(this.dir, `${createHash("sha256").update(key).digest("hex")}.json`);
  }

  load(source: string): Access | undefined {
    try {
      return accessSchema.parse(JSON.parse(readFileSync(this.file(source), "utf8")));
    } catch {
      return undefined;
    }
  }

  save(source: string, input: AccessInput): void {
    const old = this.load(source);
    const fields = input.fields.flatMap(({ name, value }) => {
      const kept = value ?? old?.fields.find((f) => f.name === name)?.value;
      return kept ? [{ name, value: kept }] : [];
    });
    const access: Access = { ...input, password: input.password ?? old?.password ?? "", fields };
    if (!access.create && !access.user && !access.email && !access.password && !fields.length) {
      this.forget(source);
      return;
    }
    const file = this.file(source);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, JSON.stringify(access), { mode: 0o600 });
    chmodSync(`${file}.tmp`, 0o600);
    renameSync(`${file}.tmp`, file);
  }

  forget(source: string): void {
    rmSync(this.file(source), { force: true });
  }

  /** O que a tela pode mostrar: segredos viram só a informação de que existem. */
  describe(source: string): SavedAccess | null {
    const a = this.load(source);
    if (!a) return null;
    return {
      path: a.path,
      user: a.user,
      email: a.email,
      hasPassword: a.password !== "",
      create: a.create,
      signupPath: a.signupPath,
      fields: a.fields.map(({ name, value }) => (isSecretField(name) ? { name, saved: true } : { name, value })),
    };
  }
}

const COMMON = new Set(["password", "senha123", "123456", "teste123"]);
/** Valores a ocultar. Senhas muito curtas ou comuns ficam de fora: ocultá-las apagaria palavras normais do relatório. */
export const secretValues = (a: Access | undefined): string[] =>
  a ? [a.password, ...a.fields.filter((f) => isSecretField(f.name)).map((f) => f.value)].filter((v) => v.length >= 6 && !COMMON.has(v)) : [];
