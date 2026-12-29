import type { FolderListing, PartialReport, Role, RunEvent, RunMode, RunReport, RunRow, SavedAccess, User } from "../../src/core/types.ts";

export type { FolderListing, Role, RunEvent, RunMode, RunReport, RunRow, User };

/** Sem valor, o servidor mantém o que já está salvo. */
export interface AccessInput {
  path: string;
  user: string;
  email: string;
  password?: string;
  /** Em vez de credenciais informadas, o QA Hub cria um usuário de teste pela tela de cadastro. */
  create: boolean;
  signupPath: string;
  fields: { name: string; value?: string }[];
}

export interface NewRun {
  source: string;
  mode: RunMode;
  url?: string;
  authorized: boolean;
  access?: AccessInput;
  agents?: string[];
  /** Limita quais motores rodam (ids). Vazio/ausente = todos os aplicáveis. */
  only?: string[];
}

/** O painel está fora do ar no momento; vale tentar de novo. */
export class Offline extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new Offline("O servidor do QA Hub não respondeu. Confira se ele está rodando com: qahub serve");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body ? String(body.error) : `Erro ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const listRuns = () => request<RunRow[]>("/api/runs");
export const listFolders = (path = "") => request<FolderListing>(`/api/folders?path=${encodeURIComponent(path)}`);
export const getAccess = (source: string) => request<SavedAccess | null>(`/api/access?source=${encodeURIComponent(source)}`);
export const forgetAccess = (source: string) => request<{ ok: true }>(`/api/access?source=${encodeURIComponent(source)}`, { method: "DELETE" });
export const getRun = (id: string) => request<{ run: RunRow; report: RunReport | null; partial: PartialReport | null }>(`/api/runs/${id}`);
export const createRun = (run: NewRun) => request<{ id: string }>("/api/runs", post(run));
export const rerun = (id: string) => request<{ id: string }>(`/api/runs/${id}/rerun`, post({}));
export const deleteRun = (id: string) => request<{ ok: true }>(`/api/runs/${id}`, { method: "DELETE" });
export const cancelRun = (id: string) => request<{ ok: true }>(`/api/runs/${id}/cancel`, post({}));
export const fileUrl = (id: string, file: string) => `/api/runs/${id}/files/${file}`;

// --- Autenticação e usuários ---
export interface AuthStatus {
  needsSetup: boolean;
  user: User | null;
}
export const authStatus = () => request<AuthStatus>("/api/auth/status");
export const setupAdmin = (code: string, username: string, password: string) => request<{ user: User }>("/api/setup", post({ code, username, password }));
export const login = (username: string, password: string) => request<{ user: User }>("/api/auth/login", post({ username, password }));
export const logout = () => request<{ ok: true }>("/api/auth/logout", post({}));
export const listUsers = () => request<User[]>("/api/users");
export const createUser = (username: string, password: string, role: Role) => request<{ user: User }>("/api/users", post({ username, password, role }));
export const deleteUser = (id: string) => request<{ ok: true }>(`/api/users/${id}`, { method: "DELETE" });

/** Um comando de controle manual da tela ao vivo. Coordenadas como fração [0,1] da imagem. */
export interface ControlEvent {
  t: "take" | "release" | "move" | "click" | "wheel" | "text" | "key";
  fx?: number;
  fy?: number;
  button?: number;
  double?: boolean;
  deltaY?: number;
  key?: string;
  text?: string;
}
export const sendControl = (id: string, folder: string, events: ControlEvent[]) => request<{ ok: true }>(`/api/runs/${id}/control`, post({ folder, events }));

/** Envia os arquivos de um projeto escolhidos no navegador; devolve a pasta no servidor para usar como origem. */
export const uploadProject = (files: File[]) => {
  const form = new FormData();
  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
    form.append(rel || f.name, f);
  }
  return request<{ source: string; files: number }>("/api/uploads", { method: "POST", body: form });
};
