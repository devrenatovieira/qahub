// Percorre a aplicação em um navegador real e registra o que uma pessoa encontraria.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { broadcast, OUT, openTunnels, view } from "./common.mjs";
import { attachControl } from "./control.mjs";
import { CAN_SIGN_IN, hide, shareSession, signIn } from "./signin.mjs";

const { BASE_URL, MAX_PAGES = "15", HEADERS = "{}", LOCALE = "pt-BR" } = process.env;
await openTunnels();
const origin = new URL(BASE_URL).origin;
const DEADLINE = Date.now() + Number(process.env.BUDGET_MS ?? 300_000);
const NOT_A_PAGE = /\.(pdf|zip|png|jpe?g|gif|svg|webp|ico|css|js|xml|json|txt|mp4|csv|xlsx?|docx?)$/i;
// Seguir estes links encerraria a sessão ou apagaria dados.
const UNSAFE = /(logout|signout|sign-out|sair|delete|remove|excluir|apagar|unsubscribe)/i;

const require = createRequire(import.meta.url);
const locale = await readFile(require.resolve("axe-core/locales/pt_BR.json"), "utf8");
const axeSource = `${await readFile(require.resolve("axe-core/axe.min.js"), "utf8")};axe.configure({ locale: ${locale} });`;

await mkdir(`${OUT}/screens`, { recursive: true });
await mkdir(`${OUT}/marked`, { recursive: true });
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: LOCALE, ignoreHTTPSErrors: true });
const mobile = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  locale: LOCALE,
  ignoreHTTPSErrors: true,
});
// Cabeçalhos de autenticação só vão para a própria aplicação, nunca para terceiros.
const extra = JSON.parse(HEADERS);
if (Object.keys(extra).length) {
  for (const c of [desktop, mobile]) {
    await c.route(
      (u) => u.origin === origin,
      (route) => route.continue({ headers: { ...route.request().headers(), ...extra } }),
    );
  }
}

const normalize = (href) => {
  const u = new URL(href);
  u.hash = "";
  return u.href.length > 1 ? u.href.replace(/\/$/, "") : u.href;
};
const queue = [{ url: normalize(BASE_URL), from: null }];
let signInProblem = null;
if (CAN_SIGN_IN) {
  const page = await desktop.newPage();
  await broadcast(desktop, page).catch(() => {});
  signInProblem = await signIn(page, BASE_URL, (text) => view(page.url(), "desktop", text)).catch((e) => String(e.message).split("\n")[0]);
  if (!signInProblem) {
    await shareSession(page, [desktop, mobile]);
    const landing = normalize(page.url());
    if (new URL(landing).origin === origin && landing !== queue[0].url) queue.push({ url: landing, from: null });
  }
  console.log(signInProblem ? `Não entrou: ${hide(signInProblem)}` : "Entrou com o usuário de teste");
  await page.close();
}
/** Contorna na página os elementos com problema, para a pessoa ver onde eles estão. */
const mark = (targets) => {
  for (const { selector, label } of targets) {
    let element;
    try {
      element = document.querySelector(selector);
    } catch {
      continue;
    }
    if (!element) continue;
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    element.style.setProperty("outline", "3px solid #c2255c", "important");
    element.style.setProperty("outline-offset", "2px", "important");
    const tag = document.createElement("div");
    tag.textContent = label;
    tag.style.cssText = `position:absolute;z-index:2147483647;left:${Math.max(0, box.left + scrollX)}px;top:${Math.max(0, box.top + scrollY - 24)}px;background:#c2255c;color:#fff;font:600 13px/20px sans-serif;padding:0 6px;pointer-events:none;white-space:nowrap`;
    document.body.append(tag);
  }
};

const seen = new Set(queue.map((q) => q.url));
// Controle manual: segura a página atual aberta enquanto o usuário interage, depois devolve.
let current = null;
const control = attachControl(() => current);
const pages = [];

while (queue.length && pages.length < Number(MAX_PAGES) && Date.now() < DEADLINE) {
  const { url, from } = queue.shift();
  console.log(hide(`Abrindo ${url}`));
  const page = await desktop.newPage();
  current = page;
  const record = {
    url,
    from,
    status: 0,
    title: "",
    exceptions: [],
    consoleErrors: [],
    failedRequests: [],
    axe: [],
    metrics: {},
    overflowPx: 0,
    error: null,
    screenshot: null,
    marked: null,
  };
  page.on("pageerror", (e) => record.exceptions.push(String(e.message).slice(0, 500)));
  page.on("console", (m) => {
    // Falhas de rede já são registradas em failedRequests.
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) record.consoleErrors.push(m.text().slice(0, 500));
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && r.url() !== page.url() && r.request().resourceType() !== "document")
      record.failedRequests.push({ url: r.url(), status: r.status() });
  });
  page.on("requestfailed", (r) => {
    const why = r.failure()?.errorText ?? "";
    if (!why.includes("ERR_ABORTED")) record.failedRequests.push({ url: r.url(), status: 0, error: why });
  });
  await page.addInitScript(() => {
    window.__qa = { lcp: 0, cls: 0 };
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__qa.lcp = e.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (!e.hadRecentInput) window.__qa.cls += e.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  await broadcast(desktop, page).catch(() => {});
  view(url, "desktop", "Abrindo a página no computador");
  try {
    const response = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(300);
    record.status = response?.status() ?? 0;
    record.title = await page.title();
    const isHtml = (response?.headers()["content-type"] ?? "").includes("html");
    if (isHtml && new URL(page.url()).origin === origin) {
      record.metrics = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0];
        const bytes = performance.getEntriesByType("resource").reduce((s, r) => s + r.transferSize, n?.transferSize ?? 0);
        return { ttfb: n?.responseStart ?? 0, load: n?.loadEventEnd ?? 0, lcp: window.__qa.lcp, cls: window.__qa.cls, bytes };
      });
      const name = `screens/${String(pages.length + 1).padStart(3, "0")}.jpg`;
      await page.screenshot({ path: `${OUT}/${name}`, type: "jpeg", quality: 70 });
      record.screenshot = name;
      if (record.status < 400) {
        view(url, "desktop", "Rolando até o fim para carregar todo o conteúdo");
        for (let i = 0; i < 12; i++) {
          const more = await page.evaluate(() => {
            const before = scrollY;
            scrollBy({ top: innerHeight * 0.8, behavior: "instant" });
            return scrollY > before;
          });
          if (!more) break;
          await page.waitForTimeout(150);
        }
        await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
        view(url, "desktop", "Verificando a acessibilidade");
        const axe = await new AxeBuilder({ page, axeSource }).analyze();
        record.axe = axe.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          helpUrl: v.helpUrl,
          count: v.nodes.length,
          target: v.nodes[0]?.target.join(" "),
          html: v.nodes[0]?.html.slice(0, 300),
        }));
        if (record.axe.length) {
          const targets = axe.violations.flatMap((v) => v.nodes.slice(0, 5).map((n) => ({ selector: String(n.target[0]), label: v.help.slice(0, 60) })));
          await page.evaluate(mark, targets);
          view(url, "desktop", "Marcando os elementos com problema de acessibilidade");
          await page.waitForTimeout(700);
          const marked = `marked/${String(pages.length + 1).padStart(3, "0")}.jpg`;
          await page.screenshot({ path: `${OUT}/${marked}`, type: "jpeg", quality: 70, fullPage: true }).then(
            () => {
              record.marked = marked;
            },
            () => {},
          );
        }
        const m = await mobile.newPage();
        try {
          await broadcast(mobile, m).catch(() => {});
          view(url, "mobile", "Conferindo se a página cabe na tela do celular");
          await m.goto(url, { waitUntil: "load", timeout: 30_000 });
          record.overflowPx = await m.evaluate(() => {
            const wide = document.scrollingElement?.scrollWidth ?? 0;
            return Math.max(0, wide - Math.min(window.screen.width, document.documentElement.clientWidth));
          });
          record.hasViewport = (await m.locator('meta[name="viewport"]').count()) > 0;
          await m.waitForTimeout(700);
        } finally {
          await m.close();
        }
        for (const href of await page.$$eval("a[href]", (as) => as.map((a) => a.href))) {
          let u;
          try {
            u = new URL(href);
          } catch {
            continue;
          }
          if (u.origin !== origin || NOT_A_PAGE.test(u.pathname) || UNSAFE.test(u.pathname + u.search)) continue;
          const next = normalize(href);
          if (seen.has(next)) continue;
          seen.add(next);
          queue.push({ url: next, from: url });
        }
      }
    }
  } catch (e) {
    record.error = String(e.message).split("\n")[0];
  }
  pages.push(record);
  const problems = record.exceptions.length + record.failedRequests.length + record.axe.length + (record.error || record.status >= 400 ? 1 : 0);
  console.log(
    hide(
      `PAGE ${JSON.stringify({ url, status: record.status, problems, screenshot: record.screenshot, marked: record.marked, checks: { exceptions: record.exceptions.length, requests: record.failedRequests.length, accessibility: record.axe.length, overflowPx: record.overflowPx } })}`,
    ),
  );
  await control.gate();
  await page.close().catch(() => {});
}
control.stop?.();
await browser.close();
await rm(`${OUT}/live.jpg`, { force: true });
await writeFile(`${OUT}/result.json`, hide(JSON.stringify({ pages, notVisited: queue.length, signedIn: CAN_SIGN_IN ? !signInProblem : null, signInProblem })));
console.log(`${pages.length} páginas visitadas, ${queue.length} não visitadas`);
process.exit(0);
