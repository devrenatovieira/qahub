import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AccessStore } from "./access.ts";
import { type RunOptions, runOptionsSchema } from "./options.ts";
import type { PartialReport, RunEvent, RunReport, RunRow } from "./types.ts";
import { UserStore } from "./users.ts";

export function dataDir(): string {
  return path.resolve(process.env.QAHUB_DATA ?? path.join(homedir(), ".local/share/qahub"));
}

const COLUMNS = "id, project, source, mode, status, created_at AS createdAt, finished_at AS finishedAt, score, verdict, error";

/** Se uma análise derruba o painel, repeti-la para sempre o derrubaria para sempre. */
const MAX_ATTEMPTS = 2;

/** O número de um processo morto pode ter sido reaproveitado por outro programa. */
function isQaHub(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("cli.ts");
  } catch {
    return false;
  }
}

export class Store {
  private readonly db: DatabaseSync;
  readonly dir: string;
  readonly access: AccessStore;
  readonly users: UserStore;

  constructor(dir = dataDir()) {
    this.dir = dir;
    this.access = new AccessStore(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dir, "qahub.db"));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, source TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
        pid INTEGER NOT NULL, created_at TEXT NOT NULL, finished_at TEXT, score INTEGER, verdict TEXT, error TEXT,
        options TEXT NOT NULL, report TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS runs_by_source ON runs (source, created_at);
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, event TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_by_run ON events (run_id, seq);
    `);
    const columns = this.db
      .prepare("PRAGMA table_info(runs)")
      .all()
      .map((c) => c.name);
    if (!columns.includes("owner")) this.db.exec("ALTER TABLE runs ADD COLUMN owner TEXT NOT NULL DEFAULT 'cli'");
    if (!columns.includes("attempts")) this.db.exec("ALTER TABLE runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.users = new UserStore(this.db);
  }

  createRun(id: string, project: string, options: RunOptions, owner: "cli" | "server" = "cli"): void {
    this.db
      .prepare("INSERT INTO runs (id, project, source, mode, status, pid, created_at, options, owner) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)")
      .run(id, project, options.source, options.mode, process.pid, new Date().toISOString(), JSON.stringify(options), owner);
  }

  setRunning(id: string): void {
    this.db.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(id);
  }

  complete(report: RunReport): void {
    this.db
      .prepare("UPDATE runs SET status = 'completed', finished_at = ?, score = ?, verdict = ?, report = ? WHERE id = ?")
      .run(report.finishedAt, report.diagnosis.score, report.diagnosis.verdict, JSON.stringify(report), report.runId);
  }

  fail(id: string, status: "failed" | "canceled", error: string): void {
    this.db.prepare("UPDATE runs SET status = ?, error = ?, finished_at = ? WHERE id = ?").run(status, error, new Date().toISOString(), id);
  }

  listRuns(limit = 100): RunRow[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM runs ORDER BY created_at DESC LIMIT ?`).all(limit) as unknown as RunRow[];
  }

  getRun(id: string): RunRow | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM runs WHERE id = ?`).get(id) as unknown as RunRow | undefined;
  }

  getOptions(id: string): RunOptions | undefined {
    const row = this.db.prepare("SELECT options FROM runs WHERE id = ?").get(id);
    return row ? runOptionsSchema.parse(JSON.parse(String(row.options))) : undefined;
  }

  getReport(id: string): RunReport | undefined {
    const row = this.db.prepare("SELECT report FROM runs WHERE id = ?").get(id);
    return typeof row?.report === "string" ? (JSON.parse(row.report) as RunReport) : undefined;
  }

  previousReport(source: string, beforeId: string): RunReport | undefined {
    const row = this.db
      .prepare("SELECT report FROM runs WHERE source = ? AND id <> ? AND status = 'completed' ORDER BY created_at DESC LIMIT 1")
      .get(source, beforeId);
    return typeof row?.report === "string" ? (JSON.parse(row.report) as RunReport) : undefined;
  }

  /** Substituição atômica: o painel pode ler enquanto a análise grava. */
  savePartial(id: string, partial: PartialReport): void {
    const file = path.join(this.dir, "runs", id, "partial.json");
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(partial));
      renameSync(`${file}.tmp`, file);
    } catch {
      // Só o acompanhamento perde detalhes; o relatório final não usa este arquivo.
    }
  }

  getPartial(id: string): PartialReport | undefined {
    try {
      return JSON.parse(readFileSync(path.join(this.dir, "runs", id, "partial.json"), "utf8")) as PartialReport;
    } catch {
      return undefined;
    }
  }

  addEvent(runId: string, event: RunEvent): number {
    return Number(this.db.prepare("INSERT INTO events (run_id, event) VALUES (?, ?)").run(runId, JSON.stringify(event)).lastInsertRowid);
  }

  events(runId: string, after = 0): { seq: number; event: RunEvent }[] {
    return this.db
      .prepare("SELECT seq, event FROM events WHERE run_id = ? AND seq > ? ORDER BY seq")
      .all(runId, after)
      .map((r) => ({ seq: Number(r.seq), event: JSON.parse(String(r.event)) as RunEvent }));
  }

  /** Devolve à fila uma execução interrompida pelo encerramento do painel. */
  suspend(id: string): void {
    this.db.prepare("UPDATE runs SET status = 'queued', error = NULL, finished_at = NULL WHERE id = ?").run(id);
  }

  /**
   * Trata execuções cujo processo não existe mais. As do painel voltam para a fila, na ordem em que foram pedidas;
   * as do terminal são encerradas, porque não há mais ninguém esperando por elas.
   */
  recover(): { ids: string[]; resume: { id: string; options: RunOptions }[] } {
    const rows = this.db.prepare("SELECT id, pid, status, owner, attempts, options FROM runs WHERE status IN ('queued', 'running') ORDER BY created_at").all();
    const dead = rows.filter((r) => !isQaHub(Number(r.pid)));
    const resume: { id: string; options: RunOptions }[] = [];
    for (const r of dead) {
      const id = String(r.id);
      const attempts = Number(r.attempts) + (r.status === "running" ? 1 : 0);
      const options = runOptionsSchema.safeParse(JSON.parse(String(r.options)));
      if (r.owner !== "server" || !options.success) this.fail(id, "failed", "A execução foi interrompida antes de terminar");
      else if (attempts > MAX_ATTEMPTS) this.fail(id, "failed", `A execução foi interrompida ${attempts} vezes e não será repetida`);
      else {
        this.db.prepare("UPDATE runs SET status = 'queued', pid = ?, attempts = ? WHERE id = ?").run(process.pid, attempts, id);
        resume.push({ id, options: options.data });
      }
    }
    return { ids: dead.map((r) => String(r.id)), resume };
  }

  deleteRun(id: string): boolean {
    return this.db.prepare("DELETE FROM runs WHERE id = ? AND status NOT IN ('queued', 'running')").run(id).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
