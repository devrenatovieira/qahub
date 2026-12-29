// Entrada na aplicação com o usuário de teste informado pela pessoa.
import { readFileSync } from "node:fs";

export const ACCESS = process.env.ACCESS_FILE ? JSON.parse(readFileSync(process.env.ACCESS_FILE, "utf8")) : null;
export const CAN_SIGN_IN = Boolean((ACCESS?.password && (ACCESS.user || ACCESS.email)) || ACCESS?.create);

const secrets = (ACCESS?.secrets ?? []).flatMap((s) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]).sort((a, b) => b.length - a.length);
/** Uma página pode repetir a senha no endereço ou em uma mensagem; nada disso vai para o relatório. */
export const hide = (text) => secrets.reduce((t, s) => t.replaceAll(s, "•••"), text);

const plain = (s) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Valor que a pessoa definiu para um campo com este nome, se houver. */
export const customFor = (description) => ACCESS?.fields.find((f) => ` ${plain(description)} `.includes(` ${plain(f.name)} `))?.value;

const PASSWORD = 'input[type="password"]:visible';
const TEXT = 'input:visible:not([type="password"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not([type="file"])';
const LOGIN_WORD = /^(entrar|login|log in|sign in|acessar|fazer login|iniciar sess[aã]o|minha conta)$/i;
const USUAL_PATHS = ["/login", "/entrar", "/signin", "/sign-in", "/auth/login", "/admin/login"];
const SIGNUP_WORD = /cadastr|criar conta|nova conta|registr|sign ?up|create account|inscrev/i;
const SIGNUP_PATHS = [
  "/cadastro",
  "/cadastrar",
  "/criar-conta",
  "/registrar",
  "/registro",
  "/signup",
  "/sign-up",
  "/register",
  "/auth/register",
  "/conta/nova",
];
const SIGNUP_SUBMIT = /cadastr|criar|registr|sign ?up|create|continuar|pr[oó]xim|continue|next|enviar|concluir|finalizar/i;

const describe = (el) =>
  el.evaluate(
    (e) => `${e.name} ${e.id} ${e.placeholder ?? ""} ${e.getAttribute("aria-label") ?? ""} ${e.labels?.[0]?.textContent ?? ""} ${e.autocomplete ?? ""}`,
  );

async function wait(page, ms) {
  await page.waitForTimeout(ms);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
}

/**
 * Cria uma conta de teste pela tela de cadastro do app, com as credenciais geradas.
 * Devolve "logged-in" (criou e já entrou), "need-login" (criou, falta logar) ou o motivo da falha.
 */
export async function signUp(page, base, onStep) {
  const home = new URL(base);
  const go = async (to) => {
    const r = await page.goto(to, { waitUntil: "load", timeout: 20_000 }).catch(() => null);
    await wait(page, 500);
    return r !== null && r.status() < 400;
  };
  const visible = (selector) =>
    page
      .locator(selector)
      .count()
      .then(
        (n) => n > 0,
        () => false,
      );
  const trusted = () => new URL(page.url()).hostname === home.hostname;
  const type = async (el, value) => {
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await el.fill("").catch(() => {});
    await el.pressSequentially(value, { delay: 25, timeout: 15_000 });
  };

  onStep("Procurando a tela de cadastro");
  let found = false;
  if (ACCESS.signupPath) {
    const wanted = new URL(ACCESS.signupPath, base);
    if (!(await go(new URL(wanted.pathname + wanted.search + wanted.hash, base).href))) return "A página de cadastro informada não abriu";
    found = await visible(PASSWORD);
  }
  if (!found) {
    await go(base);
    const link = page.locator("a:visible, button:visible").filter({ hasText: SIGNUP_WORD }).first();
    if (await link.count()) {
      await link.click({ timeout: 3_000 }).catch(() => {});
      await wait(page, 800);
      found = await visible(PASSWORD);
    }
  }
  for (const p of SIGNUP_PATHS) {
    if (found) break;
    found = (await go(new URL(p, base).href)) && (await visible(PASSWORD));
  }
  if (!found) return "Não encontrei a tela de cadastro. Informe a página de cadastro";
  if (!trusted()) return `O cadastro acontece em outro endereço (${new URL(page.url()).hostname}), então nada foi digitado`;

  const form = page.locator(PASSWORD).first().locator("xpath=ancestor::form[1]");
  const scope = (await form.count()) ? form : page.locator("body");

  onStep("Preenchendo o cadastro de teste");
  let filledEmail = false;
  let filledUser = false;
  for (const el of await scope.locator(TEXT).all()) {
    const text = await describe(el);
    const custom = customFor(text);
    if (custom) {
      await type(el, custom);
      continue;
    }
    const kind = (await el.getAttribute("type").catch(() => "")) || "";
    if ((kind === "email" || /e-?mail/i.test(text)) && !filledEmail) {
      await type(el, ACCESS.email);
      filledEmail = true;
    } else if (/user|usu[aá]rio|login|apelido/i.test(text) && !filledUser) {
      await type(el, ACCESS.user);
      filledUser = true;
    } else if (/nome|name/i.test(text)) {
      await type(el, ACCESS.name || "Usuario de Teste QA");
    } else if (kind === "tel" || /telefone|celular|phone|whats/i.test(text)) {
      await type(el, "11999990000");
    } else if (await el.evaluate((e) => e.required).catch(() => false)) {
      await type(el, ACCESS.name || "Teste QA");
    }
  }
  if (!filledEmail && !filledUser) {
    const first = scope.locator(TEXT).first();
    if (await first.count()) await type(first, ACCESS.email || ACCESS.user);
  }
  // Senha e confirmação de senha recebem o mesmo valor.
  for (const pw of await scope.locator(PASSWORD).all()) await type(pw, ACCESS.password);
  // Marca caixas obrigatórias (termos de uso, privacidade).
  for (const cb of await scope.locator('input[type="checkbox"]:visible').all()) {
    const need = await cb
      .evaluate((e) => e.required || /term|aceit|concord|privac|agree|consent|maior/i.test(`${e.name} ${e.id} ${e.labels?.[0]?.textContent ?? ""}`))
      .catch(() => false);
    if (need) await cb.check({ timeout: 2_000 }).catch(() => {});
  }

  onStep("Criando a conta de teste");
  const button = scope.locator('button[type="submit"]:visible, input[type="submit"]:visible').first();
  const named = scope.locator("button:visible").filter({ hasText: SIGNUP_SUBMIT }).first();
  if (await button.count()) await button.click({ timeout: 5_000 }).catch(() => {});
  else if (await named.count()) await named.click({ timeout: 5_000 }).catch(() => {});
  else
    await page
      .locator(PASSWORD)
      .last()
      .press("Enter")
      .catch(() => {});
  await wait(page, 1_400);

  const alert = page.locator('[role="alert"]:visible, .error:visible, .invalid-feedback:visible, .text-danger:visible').first();
  if (await alert.count()) {
    const t = ((await alert.textContent().catch(() => "")) || "").trim();
    if (t) return `O cadastro não foi aceito: ${t.slice(0, 140)}`;
  }
  return (await visible(PASSWORD)) ? "need-login" : "logged-in";
}

/** Devolve null quando entrou, ou o motivo de não ter conseguido. */
export async function signIn(page, base, onStep) {
  const home = new URL(base);
  const go = async (to) => {
    const r = await page.goto(to, { waitUntil: "load", timeout: 20_000 }).catch(() => null);
    await wait(page, 500);
    return r !== null && r.status() < 400;
  };
  const visible = (selector) =>
    page
      .locator(selector)
      .count()
      .then(
        (n) => n > 0,
        () => false,
      );
  // Usuário e senha só são digitados na própria aplicação.
  const trusted = () => new URL(page.url()).hostname === home.hostname;

  // Modo "criar usuário de teste": cadastra a conta antes de testar as telas internas.
  if (ACCESS.create) {
    const result = await signUp(page, base, onStep);
    if (result !== "logged-in" && result !== "need-login") return result;
    if (result === "logged-in") {
      await page.reload({ waitUntil: "load", timeout: 20_000 }).catch(() => {});
      await wait(page, 800);
      if (!(await visible(PASSWORD))) return null;
      // A sessão não sobreviveu ao recarregar: segue para o login com as credenciais geradas.
    }
  }

  onStep("Procurando a tela de entrada");
  let found = false;
  if (ACCESS.path) {
    const wanted = new URL(ACCESS.path, base);
    // Aceita o endereço completo colado do navegador, mas sempre dentro da aplicação testada.
    if (!(await go(new URL(wanted.pathname + wanted.search + wanted.hash, base).href))) return "A página de login informada não abriu";
    found = (await visible(PASSWORD)) || (await visible(TEXT));
  } else {
    await go(base);
    found = await visible(PASSWORD);
    if (!found) {
      const link = page.locator("a:visible, button:visible").filter({ hasText: LOGIN_WORD }).first();
      if (await link.count()) {
        await link.click({ timeout: 3_000 }).catch(() => {});
        await wait(page, 800);
        found = await visible(PASSWORD);
      }
    }
    for (const p of USUAL_PATHS) {
      if (found) break;
      found = (await go(new URL(p, base).href)) && (await visible(PASSWORD));
    }
  }
  if (!found) return "Não encontrei a tela de entrada. Informe a página de login";
  if (!trusted()) return `A entrada acontece em outro endereço (${new URL(page.url()).hostname}), então os dados não foram digitados`;

  const type = async (el, value) => {
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await el.fill("");
    await el.pressSequentially(value, { delay: 30, timeout: 15_000 });
  };
  const submit = async (near) => {
    const form = near.locator("xpath=ancestor::form[1]");
    const scope = (await form.count()) ? form : page.locator("body");
    const button = scope.locator('button[type="submit"]:visible, input[type="submit"]:visible, button:not([type]):visible').first();
    const named = scope
      .locator("button:visible")
      .filter({ hasText: /entrar|login|acessar|sign in|log in|continuar|pr[oó]xim|continue|next/i })
      .first();
    if (await button.count()) await button.click({ timeout: 4_000 });
    else if (await named.count()) await named.click({ timeout: 4_000 });
    else await near.press("Enter");
  };
  const fillTexts = async (scope) => {
    let identified = null;
    for (const el of await scope.locator(TEXT).all()) {
      const text = await describe(el);
      const custom = customFor(text);
      if (custom) await type(el, custom);
      else if (!identified) {
        const mail = /e-?mail/i.test(text) || (await el.getAttribute("type")) === "email";
        await type(el, mail ? ACCESS.email || ACCESS.user : ACCESS.user || ACCESS.email);
        identified = el;
      }
    }
    return identified;
  };

  onStep("Digitando o usuário de teste");
  if (!(await visible(PASSWORD))) {
    // Entrada em duas etapas: primeiro o usuário, depois a senha.
    const user = await fillTexts(page.locator("body"));
    if (!user) return "A tela de entrada não tem campo de usuário";
    await submit(user);
    await page
      .locator(PASSWORD)
      .first()
      .waitFor({ timeout: 8_000 })
      .catch(() => {});
    if (!(await visible(PASSWORD))) return "O campo de senha não apareceu";
    if (!trusted()) return "A senha é pedida em outro endereço, então não foi digitada";
  } else {
    const form = page.locator(PASSWORD).first().locator("xpath=ancestor::form[1]");
    await fillTexts((await form.count()) ? form : page.locator("body"));
  }
  const password = page.locator(PASSWORD).first();
  onStep("Digitando a senha");
  await type(password, ACCESS.password);
  onStep("Entrando na aplicação");
  await submit(password);
  await password.waitFor({ state: "hidden", timeout: 8_000 }).catch(() => {});
  await wait(page, 800);
  if (await visible(PASSWORD)) return "A aplicação não aceitou o usuário e a senha";
  // Cada teste reabre a página; se a sessão não sobrevive a isso, o resto rodaria sem acesso.
  await page.reload({ waitUntil: "load", timeout: 20_000 }).catch(() => {});
  await wait(page, 800);
  if (await visible(PASSWORD)) return "Entrou, mas a aplicação perde a sessão ao recarregar a página";
  return null;
}

/** Leva a sessão para as próximas abas e para o celular simulado. */
export async function shareSession(page, contexts) {
  const from = page.context();
  const origin = new URL(page.url()).origin;
  const cookies = await from.cookies();
  const saved = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
  for (const c of contexts) {
    if (c !== from) await c.addCookies(cookies);
    await c.addInitScript(
      ({ origin, saved }) => {
        if (location.origin !== origin) return;
        for (const [store, values] of [
          [localStorage, saved.local],
          [sessionStorage, saved.session],
        ])
          for (const [k, v] of Object.entries(values)) if (store.getItem(k) === null) store.setItem(k, v);
      },
      { origin, saved },
    );
  }
}
