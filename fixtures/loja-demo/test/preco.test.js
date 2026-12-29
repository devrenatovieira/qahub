const { test } = require("node:test");
const assert = require("node:assert");
const { total } = require("../preco.js");
test("aplica desconto", () => assert.equal(total([10, 20], 0.1), 27));
// DEFEITO: desconto acima de 100% deveria resultar em zero
test("total nunca é negativo", () => assert.ok(total([10], 1.5) >= 0));
