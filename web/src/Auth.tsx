import { createContext, type FormEvent, type ReactNode, useContext, useEffect, useState } from "react";
import type { Role, User } from "./api.ts";
import * as api from "./api.ts";
import { ConfirmModal, Modal } from "./Modal.tsx";

const ROLE_LABEL: Record<Role, string> = { admin: "Administrador", operador: "Operador", leitor: "Leitor" };
const ROLE_HINT: Record<Role, string> = {
  admin: "Faz tudo e gerencia usuários.",
  operador: "Cria e roda análises, vê os resultados.",
  leitor: "Só visualiza as análises.",
};

interface Ctx {
  user: User;
  signOut: () => void;
}
const UserContext = createContext<Ctx | null>(null);
/** Usuário logado (ou null fora do portão de login). */
export const useUser = (): Ctx | null => useContext(UserContext);

function errText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

export function AuthGate({ children }: { children: ReactNode }): ReactNode {
  const [status, setStatus] = useState<api.AuthStatus | "loading" | "error">("loading");
  const load = () => {
    api
      .authStatus()
      .then(setStatus)
      .catch(() => setStatus("error"));
  };
  useEffect(load, []);

  if (status === "loading") return <Screen>{<p className="muted">Carregando…</p>}</Screen>;
  if (status === "error")
    return (
      <Screen>
        <Card title="QA Hub indisponível">
          <p className="error">Não foi possível falar com o servidor. Verifique se ele está rodando e recarregue a página.</p>
        </Card>
      </Screen>
    );
  if (status.needsSetup) return <Setup onDone={load} />;
  if (!status.user) return <Login onDone={load} />;
  const signOut = () => api.logout().finally(load);
  return <UserContext.Provider value={{ user: status.user, signOut }}>{children}</UserContext.Provider>;
}

function Screen({ children }: { children: ReactNode }): ReactNode {
  return <div className="auth-screen">{children}</div>;
}
function Card({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <div className="auth-card">
      <h1>{title}</h1>
      {children}
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }): ReactNode {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api.login(username.trim(), password);
      onDone();
    } catch (e) {
      setErr(errText(e, "Não foi possível entrar."));
      setBusy(false);
    }
  };
  return (
    <Screen>
      <Card title="Entrar no QA Hub">
        <form onSubmit={submit} className="auth-form">
          <label>
            Usuário
            {/* biome-ignore lint/a11y/noAutofocus: primeira ação da tela de login */}
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" required />
          </label>
          <label>
            Senha
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </label>
          {err && <p className="error">{err}</p>}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Entrando…" : "Entrar"}
          </button>
        </form>
      </Card>
    </Screen>
  );
}

function Setup({ onDone }: { onDone: () => void }): ReactNode {
  const [code, setCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api.setupAdmin(code.trim(), username.trim(), password);
      onDone();
    } catch (e) {
      setErr(errText(e, "Não foi possível concluir a configuração."));
      setBusy(false);
    }
  };
  return (
    <Screen>
      <Card title="Primeiro acesso">
        <p className="muted">Crie o administrador do QA Hub. O código de setup aparece no terminal onde o servidor foi iniciado.</p>
        <form onSubmit={submit} className="auth-form">
          <label>
            Código de setup
            {/* biome-ignore lint/a11y/noAutofocus: primeira ação da tela de configuração */}
            <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus required />
          </label>
          <label>
            Usuário do admin
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
          </label>
          <label>
            Senha (mín. 8 caracteres)
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
          </label>
          {err && <p className="error">{err}</p>}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Criando…" : "Criar administrador"}
          </button>
        </form>
      </Card>
    </Screen>
  );
}

/** Nome, papel e ações do usuário logado no cabeçalho. */
export function UserMenu(): ReactNode {
  const ctx = useUser();
  const [panel, setPanel] = useState(false);
  if (!ctx) return null;
  return (
    <div className="user-menu">
      <span className="user-chip">
        {ctx.user.username}
        <small>{ROLE_LABEL[ctx.user.role]}</small>
      </span>
      {ctx.user.role === "admin" && (
        <button type="button" className="ghost" onClick={() => setPanel(true)}>
          Usuários
        </button>
      )}
      <button type="button" className="ghost" onClick={ctx.signOut}>
        Sair
      </button>
      {panel && <UsersPanel me={ctx.user} onClose={() => setPanel(false)} />}
    </div>
  );
}

function UsersPanel({ me, onClose }: { me: User; onClose: () => void }): ReactNode {
  const [users, setUsers] = useState<User[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<User | null>(null);
  const [deleting, setDeleting] = useState(false);
  // formulário de novo usuário
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("operador");
  const [creating, setCreating] = useState(false);

  const load = () => {
    api
      .listUsers()
      .then((list) => setUsers(list ?? []))
      .catch((e) => setErr(errText(e, "Não foi possível carregar os usuários.")));
  };
  useEffect(load, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setCreating(true);
    try {
      await api.createUser(username.trim(), password, role);
      setUsername("");
      setPassword("");
      setRole("operador");
      load();
    } catch (e) {
      setErr(errText(e, "Não foi possível criar o usuário."));
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    setErr(null);
    try {
      await api.deleteUser(toDelete.id);
      setToDelete(null);
      load();
    } catch (e) {
      setErr(errText(e, "Não foi possível excluir."));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal title="Usuários" onClose={onClose}>
      <div className="modal-body users-panel">
        {err && <p className="error">{err}</p>}
        <ul className="user-list">
          {(users ?? []).map((u) => (
            <li key={u.id}>
              <span className="u-name">{u.username}</span>
              <span className="u-role">{ROLE_LABEL[u.role]}</span>
              {u.id === me.id ? (
                <span className="muted">você</span>
              ) : (
                <button type="button" className="link-danger" onClick={() => setToDelete(u)}>
                  Excluir
                </button>
              )}
            </li>
          ))}
          {users && users.length === 0 && <li className="muted">Nenhum usuário ainda.</li>}
        </ul>

        <form onSubmit={create} className="new-user">
          <h3>Novo usuário</h3>
          <div className="new-user-row">
            <label>
              Usuário
              <input value={username} onChange={(e) => setUsername(e.target.value)} required />
            </label>
            <label>
              Senha
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
            </label>
            <label>
              Papel
              <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                <option value="admin">Administrador</option>
                <option value="operador">Operador</option>
                <option value="leitor">Leitor</option>
              </select>
            </label>
          </div>
          <p className="muted">{ROLE_HINT[role]}</p>
          <button type="submit" className="primary" disabled={creating}>
            {creating ? "Criando…" : "Criar usuário"}
          </button>
        </form>
      </div>

      {toDelete && (
        <ConfirmModal
          title="Excluir usuário"
          message={
            <>
              Excluir <b>{toDelete.username}</b>? A conta e as sessões dela serão encerradas. Esta ação não pode ser desfeita.
            </>
          }
          confirmLabel="Excluir"
          danger
          busy={deleting}
          onConfirm={confirmDelete}
          onClose={() => setToDelete(null)}
        />
      )}
    </Modal>
  );
}
