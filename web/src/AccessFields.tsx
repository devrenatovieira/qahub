import { useEffect, useState } from "react";
import { isSecretField, type SavedAccess } from "../../src/core/types.ts";
import { type AccessInput, forgetAccess, getAccess } from "./api.ts";

interface Row {
  key: number;
  name: string;
  value: string;
  /** Já existe um valor guardado que não volta para a tela. */
  saved: boolean;
}
interface Form {
  path: string;
  user: string;
  email: string;
  password: string;
  hasPassword: boolean;
  create: boolean;
  signupPath: string;
  rows: Row[];
}
const EMPTY: Form = { path: "", user: "", email: "", password: "", hasPassword: false, create: false, signupPath: "", rows: [] };
const SUGGESTIONS = ["Nome", "CPF", "Telefone", "Empresa", "CEP"];
let nextKey = 0;

const fromSaved = (s: SavedAccess): Form => ({
  path: s.path,
  user: s.user,
  email: s.email,
  password: "",
  hasPassword: s.hasPassword,
  create: s.create,
  signupPath: s.signupPath,
  rows: s.fields.map((f) => ({ key: nextKey++, name: f.name, value: f.value ?? "", saved: Boolean(f.saved) })),
});
const toInput = (f: Form): AccessInput => ({
  path: f.path,
  user: f.user,
  email: f.email,
  password: f.password || (f.hasPassword ? undefined : ""),
  create: f.create,
  signupPath: f.signupPath,
  fields: f.rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), value: r.value || (r.saved ? undefined : "") })),
});

/** Dados que o navegador de teste usa para entrar na aplicação e preencher formulários. */
export function AccessFields({ source, running, onChange }: { source: string; running: boolean; onChange: (access: AccessInput | undefined) => void }) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [stored, setStored] = useState(false);
  const [error, setError] = useState("");

  // Cada projeto tem os seus dados: trocar de pasta troca o que está preenchido.
  useEffect(() => {
    let current = true;
    setForm(EMPTY);
    setStored(false);
    setError("");
    onChange(undefined);
    const timer = setTimeout(
      () =>
        getAccess(source).then(
          (saved) => {
            if (!current || !saved) return;
            setForm(fromSaved(saved));
            setStored(true);
          },
          (e: Error) => current && setError(e.message),
        ),
      250,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, onChange]);

  const change = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    onChange(toInput(next));
  };
  const row = (key: number, patch: Partial<Row>) => change({ rows: form.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) });
  const add = (name: string) => change({ rows: [...form.rows, { key: nextKey++, name, value: "", saved: false }] });
  const forget = () =>
    forgetAccess(source).then(
      () => {
        setForm(EMPTY);
        setStored(false);
        onChange(undefined);
      },
      (e: Error) => setError(e.message),
    );
  const missing = !form.create && Boolean(form.user || form.email) !== Boolean(form.password || form.hasPassword);

  return (
    <fieldset className="access">
      <legend>Dados para o teste completo</legend>
      <p className="muted">
        Com um usuário de teste, o navegador entra na aplicação e testa também as telas internas. Deixe em branco se o projeto não tem login.
      </p>
      <label className="access-create">
        <input type="checkbox" checked={form.create} onChange={(e) => change({ create: e.target.checked })} />
        Criar um usuário de teste automaticamente (pela tela de cadastro do app)
      </label>
      {form.create ? (
        <>
          <div className="access-grid">
            <label>
              Página de cadastro (opcional)
              <input
                value={form.signupPath}
                onChange={(e) => change({ signupPath: e.target.value })}
                placeholder="/cadastro"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          <p className="muted">
            O QA Hub gera um e-mail e uma senha de teste, cria a conta na tela de cadastro e usa nos testes. Se o cadastro pedir campos (Nome, CPF…),
            adicione-os abaixo. Em produção, a conta criada aparece nos passos da análise; apague depois.
          </p>
        </>
      ) : (
        <div className="access-grid">
          <label>
            Usuário
            <input value={form.user} onChange={(e) => change({ user: e.target.value })} autoComplete="off" spellCheck={false} />
          </label>
          <label>
            E-mail
            <input value={form.email} onChange={(e) => change({ email: e.target.value })} inputMode="email" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            Senha
            <input
              type="password"
              value={form.password}
              onChange={(e) => change({ password: e.target.value })}
              placeholder={form.hasPassword ? "Salva. Digite para trocar" : ""}
              autoComplete="new-password"
            />
          </label>
          <label>
            Página de login (opcional)
            <input value={form.path} onChange={(e) => change({ path: e.target.value })} placeholder="/login" autoComplete="off" spellCheck={false} />
          </label>
        </div>
      )}
      {form.rows.map((r) => (
        <div className="access-row" key={r.key}>
          <label>
            Campo
            <input value={r.name} onChange={(e) => row(r.key, { name: e.target.value, saved: false })} placeholder="Nome do campo na tela" autoComplete="off" />
          </label>
          <label>
            Valor
            <input
              type={isSecretField(r.name) ? "password" : "text"}
              value={r.value}
              onChange={(e) => row(r.key, { value: e.target.value })}
              placeholder={r.saved ? "Salvo. Digite para trocar" : ""}
              autoComplete="new-password"
            />
          </label>
          <button
            type="button"
            className="quiet"
            aria-label={`Remover o campo ${r.name || "sem nome"}`}
            onClick={() => change({ rows: form.rows.filter((x) => x.key !== r.key) })}
          >
            Remover
          </button>
        </div>
      ))}
      <div className="access-add">
        <span className="muted">Adicionar campo:</span>
        {SUGGESTIONS.filter((s) => !form.rows.some((r) => r.name === s)).map((s) => (
          <button key={s} type="button" className="quiet" onClick={() => add(s)}>
            {s}
          </button>
        ))}
        <button type="button" className="quiet" onClick={() => add("")}>
          Outro
        </button>
      </div>
      {missing && <p className="notice">Para entrar na aplicação, preencha a senha e também o usuário ou o e-mail.</p>}
      {!running && (form.user || form.email) && (
        <p className="notice">
          A análise sobe uma cópia com banco novo. Use um usuário que o projeto cria sozinho ao iniciar. Se ele só existe em uma aplicação já no ar, informe o
          endereço dela abaixo.
        </p>
      )}
      <p className="muted">
        Use dados de teste. Eles ficam só neste computador, em um arquivo separado do histórico, e servem para as próximas análises deste projeto.{" "}
        {stored && (
          <button type="button" className="link" onClick={forget}>
            Apagar dados salvos
          </button>
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
