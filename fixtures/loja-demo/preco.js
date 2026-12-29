exports.total = (itens, desconto) => itens.reduce((a, b) => a + b, 0) * (1 - desconto);
