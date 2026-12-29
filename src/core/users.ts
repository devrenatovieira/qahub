import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Role, User } from "./types.ts";

export type { Role, User } from "./types.ts";

export const ROLES = ["admin", "operador", "leitor"] as const;
export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

const SESSION_DAYS = 7;

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const dk = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${dk.toString("hex")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const dk = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return dk.length === expected.length && timingSafeEqual(dk, expected);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: Role;
  createdAt: string;
}

/** Contas de usuário e sessões do painel, guardadas no mesmo banco do histórico. */
export class UserStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `);
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  private static clean(username: string): string {
    return username.trim().toLowerCase();
  }

  /** Cria um usuário. Lança se o nome já existe ou os dados são inválidos. */
  create(username: string, password: string, role: Role): User {
    const name = UserStore.clean(username);
    if (!/^[a-z0-9._-]{3,32}$/.test(name)) throw new Error("Usuário: 3 a 32 caracteres, use letras, números, ponto, hífen ou _.");
    if (password.length < 8) throw new Error("A senha precisa de ao menos 8 caracteres.");
    if (!isRole(role)) throw new Error("Papel inválido.");
    if (this.db.prepare("SELECT 1 FROM users WHERE username = ?").get(name)) throw new Error("Já existe um usuário com esse nome.");
    const user: User = { id: randomUUID(), username: name, role, createdAt: new Date().toISOString() };
    this.db
      .prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(user.id, user.username, hashPassword(password), user.role, user.createdAt);
    return user;
  }

  verify(username: string, password: string): User | null {
    const row = this.db
      .prepare("SELECT id, username, password_hash, role, created_at AS createdAt FROM users WHERE username = ?")
      .get(UserStore.clean(username)) as UserRow | undefined;
    if (!row || !verifyPassword(password, row.password_hash)) return null;
    return { id: row.id, username: row.username, role: row.role, createdAt: row.createdAt };
  }

  get(id: string): User | undefined {
    const row = this.db.prepare("SELECT id, username, role, created_at AS createdAt FROM users WHERE id = ?").get(id) as
      | Omit<UserRow, "password_hash">
      | undefined;
    return row ? { id: row.id, username: row.username, role: row.role, createdAt: row.createdAt } : undefined;
  }

  list(): User[] {
    return this.db.prepare("SELECT id, username, role, created_at AS createdAt FROM users ORDER BY created_at").all() as unknown as User[];
  }

  countByRole(role: Role): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = ?").get(role) as { n: number }).n;
  }

  /** Remove um usuário e encerra as sessões dele. Recusa apagar o último admin. */
  remove(id: string): void {
    const user = this.get(id);
    if (!user) throw new Error("Usuário não encontrado.");
    if (user.role === "admin" && this.countByRole("admin") <= 1) throw new Error("Não dá para excluir o único administrador.");
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
  }

  /** Abre uma sessão e devolve o token (guardamos só o hash dele). */
  openSession(userId: string): string {
    const token = randomBytes(32).toString("hex");
    const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), userId, expires);
    return token;
  }

  userForToken(token: string): User | null {
    if (!token) return null;
    const row = this.db.prepare("SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE token_hash = ?").get(sha256(token)) as
      | { userId: string; expiresAt: string }
      | undefined;
    if (!row) return null;
    if (Date.parse(row.expiresAt) < Date.now()) {
      this.closeSession(token);
      return null;
    }
    return this.get(row.userId) ?? null;
  }

  closeSession(token: string): void {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }
}
