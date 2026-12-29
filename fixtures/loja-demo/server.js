// Aplicação com defeitos propositais. Serve de gabarito para os testes do QA Hub; não use como exemplo.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");
const { total } = require("./preco.js");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://loja");
  try {
    if (url.pathname === "/openapi.json") return json(res, 200, require("./openapi.json"));
    if (url.pathname === "/api/produtos") {
      // DEFEITO: consulta montada por concatenação
      const q = url.searchParams.get("busca") ?? "";
      const r = await pool.query("SELECT id, nome, preco FROM produtos WHERE nome LIKE '%" + q + "%'");
      return json(res, 200, r.rows);
    }
    const m = /^\/api\/produtos\/([^/]+)$/.exec(url.pathname);
    if (m) {
      // DEFEITO: id não numérico vira erro 500; preco sai como texto, contra o contrato
      const r = await pool.query("SELECT id, nome, preco FROM produtos WHERE id = $1", [m[1]]);
      return r.rows[0] ? json(res, 200, r.rows[0]) : json(res, 404, { erro: "não encontrado" });
    }
    if (url.pathname === "/api/total") return json(res, 200, { total: total([10, 20], 0.1) });
    if (url.pathname === "/api/contato" && req.method === "POST") return json(res, 201, { ok: true });
    // DEFEITO: a rota existe no formulário, mas falha no servidor
    if (url.pathname === "/api/novidades") throw new Error("lista de novidades não configurada");
    const file = { "/": "index.html", "/sobre": "sobre.html", "/contato": "contato.html" }[url.pathname];
    if (file) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return fs.createReadStream(path.join(__dirname, "public", file)).pipe(res);
    }
    json(res, 404, { erro: "rota inexistente" });
  } catch (e) {
    json(res, 500, { erro: e.message });
  }
});
server.listen(process.env.PORT ?? 3000, "0.0.0.0");
