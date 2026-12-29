// Testa a aplicação como um analista faria à mão: monta um roteiro por página, executa cada caso com o cursor
// visível e anota o que aconteceu.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { broadcast, OUT, openTunnels, view } from "./common.mjs";
import { attachControl } from "./control.mjs";
import { ACCESS, CAN_SIGN_IN, customFor, hide, signIn } from "./signin.mjs";

const { BASE_URL, HEADERS = "{}", LOCALE = "pt-BR" } = process.env;
const MAX_CASES = Number(process.env.MAX_CASES ?? 60);
const MAX_PAGES = Number(process.env.MAX_PAGES ?? 15);
const DEADLINE = Date.now() + Number(process.env.BUDGET_MS ?? 240_000);
/** Só a cópia isolada pode receber gravações; em um endereço informado pela pessoa, os dados são de verdade. */
const ISOLATED = process.env.ISOLATED === "true";
const DESTRUCTIVE = /(delete|remove|destroy|exclui|apaga|cancela|unsubscribe|descadastr)/i;
const LOGOUT = /(log ?out|sign ?out|^sair\b|encerrar sess|desconectar)/i;

await openTunnels();
await mkdir(`${OUT}/cases`, { recursive: true });
const origin = new URL(BASE_URL).origin;
const pathOf = (u) => {
  const { pathname, search } = new URL(u);
  return pathname + search;
};
const clean = (u) => {
  const x = new URL(u);
  x.hash = "";
  return x.href;
};

const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: LOCALE,
  ignoreHTTPSErrors: true,
  // As requisições de um service worker não passariam pelo bloqueio de gravações.
  serviceWorkers: "block",
});

/* ---------- Dentro da página ---------- */

await context.addInitScript(() => {
  if (window !== window.top) return;
  const overlay = () => {
    let root = document.getElementById("qahub-cursor");
    if (root) return root;
    root = document.createElement("div");
    root.id = "qahub-cursor";
    root.setAttribute("aria-hidden", "true");
    root.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    root.innerHTML =
      '<div style="position:fixed;border:3px solid #2f7fd8;border-radius:6px;box-shadow:0 0 0 4px #2f7fd840;display:none"></div>' +
      '<svg width="30" height="30" viewBox="0 0 24 24" style="position:fixed;left:0;top:0;transition:transform .28s ease-out;filter:drop-shadow(0 1px 2px #0008)"><path d="M4 2l15 11-7 1 4 7-3 1.500-4-7-5 5z" fill="#fff" stroke="#16233c" stroke-width="1.500"/></svg>';
    document.documentElement.append(root);
    return root;
  };
  const place = (x, y) => {
    overlay().lastElementChild.style.transform = `translate(${x}px,${y}px)`;
  };
  window.__qahub = {
    changes: 0,
    point(id) {
      const el = document.querySelector(`[data-qahub="${id}"]`);
      if (!el) return;
      const b = el.getBoundingClientRect();
      const box = overlay().firstElementChild;
      box.style.display = "block";
      box.style.left = `${b.left - 5}px`;
      box.style.top = `${b.top - 5}px`;
      box.style.width = `${b.width + 4}px`;
      box.style.height = `${b.height + 4}px`;
      place(b.left + b.width / 2, b.top + b.height / 2);
    },
    release() {
      overlay().firstElementChild.style.display = "none";
    },
    watch() {
      this.changes = 0;
      this.observer?.disconnect();
      this.observer = new MutationObserver((list) => {
        for (const m of list) {
          if (m.attributeName === "data-qahub" || document.getElementById("qahub-cursor")?.contains(m.target)) continue;
          if ([...m.addedNodes, ...m.removedNodes].some((n) => n.id === "qahub-cursor")) continue;
          this.changes++;
        }
      });
      this.observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    },
    /** Lista o que dá para usar na página e numera cada elemento para o robô encontrá-lo. */
    scan() {
      const text = (s) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      const visible = (el) => {
        const b = el.getBoundingClientRect();
        return b.width > 1 && b.height > 1 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !el.closest("[inert], #qahub-cursor");
      };
      const labelOf = (el) =>
        text(el.getAttribute("aria-label")) ||
        // biome-ignore lint/performance/useDomNodeTextContent: interessa o texto que a pessoa vê
        text(el.labels?.[0]?.innerText) ||
        // biome-ignore lint/performance/useDomNodeTextContent: interessa o texto que a pessoa vê
        text(el.innerText) ||
        text(el.getAttribute("placeholder")) ||
        text(el.title) ||
        text(el.querySelector?.("img[alt]")?.alt) ||
        text(el.getAttribute("name")) ||
        text(el.id);
      let next = 0;
      const number = (el) => {
        el.setAttribute("data-qahub", String(next));
        return next++;
      };
      const isField = (el) => el.matches("textarea, select, input") && !["submit", "button", "reset", "image", "hidden"].includes(el.type);
      const field = (el) => ({
        id: number(el),
        label: labelOf(el),
        name: `${el.name} ${el.id} ${el.autocomplete} ${labelOf(el)}`.toLowerCase(),
        type: el.tagName === "SELECT" ? "select" : el.tagName === "TEXTAREA" ? "textarea" : el.type,
        required: el.required,
        min: el.min || null,
        max: el.max || null,
        maxLength: el.maxLength > 0 ? el.maxLength : null,
        options: el.tagName === "SELECT" ? [...el.options].filter((o) => o.value && !o.disabled).map((o) => o.value) : [],
      });
      const found = [];
      const counts = {};
      const add = (kind, name, extra, detail = "") => {
        const base = `${kind}|${name}|${detail}`;
        counts[base] = (counts[base] ?? 0) + 1;
        found.push({ kind, name, nth: counts[base], key: `${base}|${counts[base]}`, ...extra });
      };
      for (const el of document.querySelectorAll("[data-qahub]")) el.removeAttribute("data-qahub");
      for (const form of document.querySelectorAll("form")) {
        const fields = [...form.elements].filter((e) => isField(e) && visible(e) && !e.disabled && !e.readOnly);
        const submit = [...form.elements].find((e) => e.matches('button:not([type]), [type="submit"], [type="image"]') && visible(e));
        if (!fields.length && !submit) continue;
        const title = labelOf({
          getAttribute: (n) => form.getAttribute(n),
          innerText: form.querySelector("h1,h2,h3,legend")?.textContent,
          title: form.title,
          id: form.id,
        });
        add("form", title || (submit && (labelOf(submit) || text(submit.value))) || "sem título", {
          fields: fields.map(field),
          submit: submit ? number(submit) : null,
          disabled: Boolean(submit?.disabled),
          noValidate: form.noValidate,
        });
      }
      const usable =
        'a[href], button, summary, select, input, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"], [onclick]';
      for (const el of document.querySelectorAll(usable)) {
        if (el.hasAttribute("data-qahub") || !visible(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
        if (isField(el)) {
          if (el.form || el.readOnly || el.type === "file") continue;
          add("field", labelOf(el) || "sem nome", { fields: [field(el)] });
          continue;
        }
        const name = labelOf(el) || text(el.value) || "sem nome";
        const href = el.matches("a[href]") ? el.getAttribute("href") : null;
        if (href && !/^(#|javascript:)/i.test(href)) {
          // Endereços de outros sites, e-mail e telefone não são desta aplicação.
          if (el.origin !== location.origin || el.hasAttribute("download")) continue;
          add("link", name, { id: number(el), href: el.href }, el.pathname + el.search);
        } else add("button", name, { id: number(el) });
      }
      return found;
    },
  };
});

/* ---------- Rede ---------- */

const extra = JSON.parse(HEADERS);
let guarding = false;
let blocked = 0;
await context.route("**/*", (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const writes = !["GET", "HEAD", "OPTIONS"].includes(request.method());
  // Nada de gravar em dados reais nem de enviar dados de teste a serviços de terceiros.
  if (writes && guarding && !(ISOLATED && local)) {
    blocked++;
    return route.abort("blockedbyclient");
  }
  return route.continue(url.origin === origin ? { headers: { ...request.headers(), ...extra } } : {});
});

const page = await context.newPage();
await broadcast(context, page).catch(() => {});
// Controle manual: o usuário pode assumir a página ao vivo para inserir dados à mão (login, captcha) e depois devolver.
const control = attachControl(() => page);

/* ---------- O que aconteceu durante um caso ---------- */

let seen = null;
const fresh = () => ({ errors: [], responses: [], requests: 0, navigations: 0, dialogs: [], popup: null, download: false });
page.on("pageerror", (e) => seen?.errors.push(String(e.message).split("\n")[0].slice(0, 300)));
page.on("request", (r) => {
  if (seen && ["document", "fetch", "xhr"].includes(r.resourceType())) seen.requests++;
});
page.on("response", (r) => {
  if (seen && r.status() >= 400 && ["document", "fetch", "xhr"].includes(r.request().resourceType()))
    seen.responses.push({
      status: r.status(),
      method: r.request().method(),
      path: pathOf(r.url()),
      own: new URL(r.url()).hostname === new URL(origin).hostname,
    });
});
page.on("framenavigated", (f) => {
  if (seen && f === page.mainFrame()) seen.navigations++;
});
page.on("dialog", (d) => {
  seen?.dialogs.push(d.message().slice(0, 120));
  (ISOLATED ? d.accept() : d.dismiss()).catch(() => {});
});
page.on("download", (d) => {
  if (seen) seen.download = true;
  d.cancel().catch(() => {});
});
page.on("popup", async (p) => {
  if (seen) seen.popup = p.url();
  await p.close().catch(() => {});
});

const settle = async (ms = 450) => {
  await page.waitForTimeout(ms);
  await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
};
async function open(url) {
  const response = await page.goto(url, { waitUntil: "load", timeout: 20_000 });
  await settle(200);
  return response?.status() ?? 0;
}
const scan = () => page.evaluate(() => window.__qahub.scan());
const at = (id) => page.locator(`[data-qahub="${id}"]`);

async function point(id) {
  await at(id).scrollIntoViewIfNeeded({ timeout: 2_000 });
  await page.evaluate((i) => window.__qahub.point(i), id);
  await page.waitForTimeout(330);
}
async function click(id) {
  await point(id);
  await at(id).click({ timeout: 3_000 });
  await page.evaluate(() => window.__qahub?.release()).catch(() => {});
}

/* ---------- Dados de teste ---------- */

const today = new Date().toISOString().slice(0, 10);
const INVALID = { email: "isto-nao-e-email", url: "isto-nao-e-endereco" };
function valueFor(f) {
  const custom = f.type === "password" ? undefined : customFor(f.name);
  if (custom) return custom;
  if (f.type === "email" || /e-?mail/.test(f.name)) return ACCESS?.email || "teste.qahub@example.com";
  if (f.type === "password") return "Senha-De-Teste-1";
  if (f.type === "number" || f.type === "range") return f.min ?? f.max ?? "1";
  if (f.type === "date") return f.min ?? today;
  if (f.type === "datetime-local") return `${today}T10:00`;
  if (f.type === "month") return today.slice(0, 7);
  if (f.type === "time") return "10:00";
  if (f.type === "color") return "#336699";
  if (f.type === "url") return "https://example.com";
  if (f.type === "tel" || /(telefone|celular|phone|whats)/.test(f.name)) return "11999990000";
  if (/\bcep\b|zip/.test(f.name)) return "01001000";
  if (/\bcpf\b/.test(f.name)) return "52998224725";
  if (/(quantidade|qtd|idade|valor|pre[cç]o|amount|age)/.test(f.name)) return "1";
  if (/(nome|name)/.test(f.name)) return "Teste QA Hub";
  return f.type === "textarea" ? "Mensagem enviada pelo teste automático do QA Hub." : "Teste QA Hub";
}
async function fill(f, value) {
  const el = at(f.id);
  await point(f.id);
  if (f.type === "select") {
    const wanted = customFor(f.name);
    const chosen = wanted && (await el.selectOption({ label: wanted }, { timeout: 1_000 }).catch(() => null));
    if (!chosen && f.options[0]) await el.selectOption(f.options.at(-1), { timeout: 2_000 });
  } else if (f.type === "checkbox" || f.type === "radio") await el.check({ timeout: 2_000 }).catch(() => el.click({ timeout: 2_000 }));
  else if (["date", "datetime-local", "month", "week", "time", "color", "range"].includes(f.type)) await el.fill(value, { timeout: 2_000 });
  else if (f.type !== "file") {
    await el.fill("", { timeout: 2_000 });
    await el.pressSequentially(f.maxLength ? value.slice(0, f.maxLength) : value, { delay: 22, timeout: 6_000 });
  }
}
async function send(form) {
  if (form.submit !== null) return click(form.submit);
  const last = form.fields.at(-1);
  if (last) await at(last.id).press("Enter", { timeout: 2_000 });
}

/* ---------- Roteiro ---------- */

let signedIn = null;
let nextId = 0;
const cases = [];
const known = new Map();
const report = (c) => {
  const { id, page: where, title, expected, status, detail, screenshot } = c;
  console.log(hide(`CASE ${JSON.stringify({ id, page: where, title, expected, status, detail, screenshot })}`));
};
function plan(url, reach, item, type, title, expected) {
  const c = {
    id: ++nextId,
    url,
    page: pathOf(url),
    reach,
    key: item.key,
    type,
    title,
    expected,
    status: "planned",
    detail: null,
    screenshot: null,
    durationMs: 0,
    rule: null,
  };
  cases.push(c);
  report(c);
}
function planFor(url, items, reach) {
  for (const item of items) {
    // Cabeçalho e rodapé se repetem em toda página, e listas repetem os mesmos botões: basta testar uma vez.
    const same = item.kind === "form" ? `form|${item.name}|${item.fields.map((f) => f.name).join()}` : `${item.kind}|${item.name}|${item.href ?? ""}`;
    const times = known.get(same) ?? 0;
    if (times >= 1 || nextId >= MAX_CASES * 3) continue;
    known.set(same, times + 1);
    const name = `“${item.name}”`;
    // Um link também pode apagar dados, e o bloqueio de gravações não o alcança.
    if (LOGOUT.test(item.name) || (!ISOLATED && DESTRUCTIVE.test(`${item.name} ${item.href ?? ""}`))) continue;
    if (item.kind === "link") plan(url, reach, item, "link", `Clicar no link ${name}`, "Abre a página de destino sem erro");
    else if (item.kind === "button") plan(url, reach, item, "button", `Clicar em ${name}`, "Reage ao clique sem erro");
    else if (item.kind === "field") plan(url, reach, item, "field", `Usar o campo ${name}`, "Aceita o valor sem erro");
    else {
      const passwords = item.fields.filter((f) => f.type === "password").length;
      if (item.fields.some((f) => f.required)) plan(url, reach, item, "empty", `Enviar o formulário ${name} vazio`, "Avisa que há campos obrigatórios");
      if (item.fields.some((f) => INVALID[f.type]))
        plan(url, reach, item, "invalid", `Enviar ${name} com e-mail ou endereço inválido`, "Recusa o valor inválido");
      const login = passwords === 1 && item.fields.length <= 3;
      // Errar a senha de propósito poderia derrubar a sessão em uso.
      if (login && signedIn) continue;
      if (login) plan(url, reach, item, "wrong-login", `Entrar em ${name} com senha errada`, "Recusa a entrada sem erro no servidor");
      else if (item.fields.length) plan(url, reach, item, "valid", `Preencher e enviar ${name}`, "Aceita dados válidos sem erro");
    }
  }
}

/** Lança um texto explicando a falha, devolve um aviso para conferir à mão, ou nada quando passou. */
class Failure extends Error {
  constructor(message, rule) {
    super(message);
    this.rule = rule;
  }
}
const attention = (detail, rule = null) => ({ detail, rule });

async function perform(c) {
  // Chega ao estado em que o elemento aparece, por exemplo com o menu aberto.
  await open(c.url);
  const loadErrors = new Set(c.loadErrors);
  let items = await scan();
  for (const key of c.reach) {
    const step = items.find((i) => i.key === key);
    if (!step) return attention("Não foi possível chegar de novo a este elemento");
    await click(step.id);
    await settle(300);
    items = await scan();
  }
  const item = items.find((i) => i.key === c.key);
  if (!item) return attention("O elemento não apareceu ao reabrir a página");

  const before = { url: page.url(), scroll: await page.evaluate(() => scrollY) };
  blocked = 0;
  await page.evaluate(() => window.__qahub.watch());
  seen = fresh();
  const step = (text) => view(page.url(), "desktop", text);
  step(c.title);
  let validity = true;
  try {
    if (c.type === "link" || c.type === "button") {
      await click(item.id);
    } else if (c.type === "field") {
      const [f] = item.fields;
      await fill(f, valueFor(f));
    } else {
      if (item.disabled && c.type === "empty") return;
      for (const f of item.fields) {
        if (c.type === "empty") break;
        const wrong = c.type === "invalid" ? INVALID[f.type] : undefined;
        step(`${c.title}: ${f.label || f.type}`);
        await fill(f, wrong ?? valueFor(f));
      }
      const target = item.submit ?? item.fields[0]?.id;
      validity = await page.evaluate((id) => {
        const form = document.querySelector(`[data-qahub="${id}"]`)?.form;
        return !form || form.noValidate || form.checkValidity();
      }, target);
      if (item.submit !== null && (await at(item.submit).isDisabled())) {
        return c.type === "valid" ? attention("O botão de enviar continuou desativado com os dados de exemplo") : undefined;
      }
      step(`${c.title}: enviando`);
      await send(item);
    }
  } catch (e) {
    const text = String(e.message);
    if (/intercepts pointer events/.test(text)) throw new Failure("Outro elemento está na frente e impede o clique", "coberto");
    if (/Timeout|not visible|not stable|detached/i.test(text)) return attention("O elemento não aceitou a interação a tempo");
    throw e;
  }
  await settle();

  const moved = page.url() !== before.url || seen.navigations > 0;
  // Vem antes dos erros: a própria proteção pode provocar um na página.
  if (blocked) return attention("O envio foi barrado para não alterar dados reais");
  // Erro que surge ao carregar o destino é da outra página, não deste link.
  const errors = c.type === "link" && moved ? [] : seen.errors.filter((m) => !loadErrors.has(m));
  if (errors.length) throw new Failure(`Erro de JavaScript: ${errors[0]}`, "javascript");
  const crash = seen.responses.find((r) => r.own && r.status >= 500);
  if (crash) throw new Failure(`O servidor respondeu ${crash.status} em ${crash.method} ${crash.path}`, "servidor");
  const refused = seen.responses.find((r) => r.own);
  const changes = await page.evaluate(() => window.__qahub?.changes ?? 0).catch(() => 1);

  if (c.type === "link") {
    if (refused && moved) throw new Failure(`A página de destino respondeu ${refused.status}`, "destino");
    return;
  }
  if (c.type === "empty" || c.type === "invalid") {
    // O navegador barrou, o servidor recusou ou a página mostrou algum aviso sem sair do lugar.
    if (!validity || refused || (!moved && !seen.requests && changes)) return;
    if (seen.requests || moved)
      throw new Failure(c.type === "empty" ? "Enviou o formulário sem os campos obrigatórios" : "Aceitou um valor inválido", "validacao");
    return attention("Não enviou, mas também não mostrou nenhum aviso");
  }
  if (c.type === "wrong-login") {
    const still = await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false);
    if (!still && moved && !refused) return attention("Saiu da tela de entrada com uma senha inventada. Confira se o acesso foi mesmo liberado");
    return;
  }
  if (c.type === "valid" && !validity) return attention("Os dados de exemplo não atendem às regras do formulário");
  if (refused) return attention(`O servidor recusou com ${refused.status} em ${refused.method} ${refused.path}`);
  if (c.type === "field") return;
  const scrolled = await page.evaluate(() => scrollY).catch(() => 0);
  const reacted = moved || changes || seen.requests || seen.dialogs.length || seen.popup || seen.download || scrolled !== before.scroll;
  if (!reacted) return attention("Nada mudou na tela", "sem-reacao");
}

async function run(c) {
  const start = Date.now();
  c.status = "running";
  report(c);
  try {
    const warning = await perform(c);
    c.status = warning ? "attention" : "passed";
    c.detail = warning?.detail ?? (seen?.dialogs[0] ? `Mostrou a mensagem: ${seen.dialogs[0]}` : null);
    c.rule = warning?.rule ?? null;
  } catch (e) {
    if (e instanceof Failure) {
      c.status = "failed";
      c.detail = e.message;
      c.rule = e.rule;
    } else {
      // Falha do robô, não da aplicação.
      c.status = "attention";
      c.detail = `O teste não terminou: ${String(e.message).split("\n")[0].slice(0, 160)}`;
    }
  }
  seen = null;
  const file = `cases/${String(c.id).padStart(3, "0")}.jpg`;
  await page.screenshot({ path: `${OUT}/${file}`, type: "jpeg", quality: 65, timeout: 5_000 }).then(
    () => {
      c.screenshot = file;
    },
    () => {},
  );
  c.durationMs = Date.now() - start;
  report(c);
  // O que o clique revelou, como um menu ou uma janela, também entra no roteiro.
  if (c.type === "button" && c.status === "passed" && c.reach.length < 2 && clean(page.url()) === c.url) {
    const now = await scan().catch(() => []);
    const already = new Set(c.siblings);
    const revealed = now.filter((i) => !already.has(i.key));
    const from = cases.length;
    planFor(c.url, revealed, [...c.reach, c.key]);
    for (const added of cases.slice(from)) Object.assign(added, { siblings: now.map((i) => i.key), loadErrors: c.loadErrors });
    // Testa logo o que acabou de aparecer, enquanto faz sentido para quem acompanha.
    pending.unshift(...cases.slice(from));
  }
  if (origin === new URL(page.url()).origin) enqueue(clean(page.url()));
}

/* ---------- Execução ---------- */

const queue = [];
const visited = new Set();
function enqueue(url) {
  const key = url.replace(/\/$/, "");
  if (visited.has(key) || visited.size >= MAX_PAGES) return;
  visited.add(key);
  queue.push(url);
}
let pending = [];
let signInProblem = null;
if (CAN_SIGN_IN) {
  await control.gate();
  const start = Date.now();
  const c = {
    id: ++nextId,
    url: new URL(BASE_URL).href,
    page: "Entrada",
    type: "sign-in",
    title: "Entrar com o usuário informado",
    expected: "Libera o acesso e mantém a sessão",
    status: "running",
    detail: null,
    screenshot: null,
    durationMs: 0,
    rule: null,
  };
  cases.push(c);
  report(c);
  signInProblem = await signIn(page, BASE_URL, (text) => view(page.url(), "desktop", text)).catch((e) => String(e.message).split("\n")[0].slice(0, 160));
  signedIn = !signInProblem;
  c.status = signedIn ? "passed" : "attention";
  c.detail = signInProblem;
  c.durationMs = Date.now() - start;
  c.screenshot = await page.screenshot({ path: `${OUT}/cases/001.jpg`, type: "jpeg", quality: 65, timeout: 5_000 }).then(
    () => "cases/001.jpg",
    () => null,
  );
  report(c);
  if (signedIn && new URL(page.url()).origin === origin) enqueue(clean(page.url()));
}
guarding = true;
for (const url of [BASE_URL, ...JSON.parse(process.env.PAGES ?? "[]")]) enqueue(clean(url));

let executed = 0;
const canContinue = () => executed < MAX_CASES && Date.now() < DEADLINE;
while (queue.length && canContinue()) {
  await control.gate();
  const url = queue.shift();
  view(url, "desktop", "Montando o roteiro desta página");
  let loadErrors = [];
  try {
    seen = fresh();
    const status = await open(url);
    await page.waitForTimeout(400);
    loadErrors = seen.errors;
    seen = null;
    // Páginas que nem abrem já são apontadas pela navegação.
    if (status >= 400) continue;
    const items = await scan();
    const from = cases.length;
    planFor(url, items, []);
    pending = cases.slice(from);
    for (const c of pending) Object.assign(c, { siblings: items.map((i) => i.key), loadErrors });
  } catch {
    seen = null;
    continue;
  }
  while (pending.length && canContinue()) {
    await control.gate();
    executed++;
    await run(pending.shift());
  }
}
for (const c of cases.filter((x) => x.status === "planned")) {
  c.status = "skipped";
  c.detail = "Não coube no tempo desta análise";
  report(c);
}
control.stop();
await browser.close();
await rm(`${OUT}/live.jpg`, { force: true });
await writeFile(
  `${OUT}/result.json`,
  hide(
    JSON.stringify({
      signedIn,
      signInProblem,
      cases: cases.map(({ id, page: where, url, title, expected, type, status, detail, screenshot, durationMs, rule }) => ({
        id,
        page: where,
        url,
        title,
        expected,
        type,
        status,
        detail,
        screenshot,
        durationMs,
        rule,
      })),
    }),
  ),
);
const count = (s) => cases.filter((c) => c.status === s).length;
console.log(`${count("passed")} passaram, ${count("failed")} falharam, ${count("attention")} para conferir, ${count("skipped")} não executados`);
process.exit(0);
