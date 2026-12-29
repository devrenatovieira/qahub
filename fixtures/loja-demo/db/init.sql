CREATE TABLE produtos (id serial PRIMARY KEY, nome text NOT NULL, preco numeric NOT NULL);
-- DEFEITO: chave estrangeira sem índice
CREATE TABLE pedidos (id serial PRIMARY KEY, produto_id int NOT NULL REFERENCES produtos(id));
-- DEFEITO: tabela sem chave primária
CREATE TABLE auditoria (evento text, quando timestamptz);
INSERT INTO produtos (nome, preco) VALUES ('Caneca', 29.9), ('Camiseta', 59.9);
