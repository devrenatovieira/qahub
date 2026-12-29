// Casos da regra: semgrep --test rules/
// ruleid: qahub-sql-concatenado-js
db.query("SELECT * FROM t WHERE a = '" + x + "'");
// ruleid: qahub-sql-concatenado-js
db.query(`SELECT * FROM t WHERE a = ${x}`, []);
// ok: qahub-sql-concatenado-js
db.query("SELECT * FROM t WHERE a = $1", [x]);
// ok: qahub-sql-concatenado-js
db.query("SELECT * " + "FROM t");
// ok: qahub-sql-concatenado-js
sql`SELECT * FROM t WHERE a = ${x}`;
// ok: qahub-sql-concatenado-js
app.run("porta " + x);
