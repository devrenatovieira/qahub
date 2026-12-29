# QA Hub

Recebe um projeto de software, entende a arquitetura, sobe o ambiente em isolamento, testa cada camada com ferramentas open source e entrega um diagnóstico único.

## Começar

Requisitos: Linux, Node 24+ e Docker com Compose. (O pnpm é opcional: o setup usa o que houver — pnpm, corepack ou npm.)

Tudo roda na sua máquina: o servidor (backend), o painel (frontend) e o banco (SQLite) ficam locais; os dados vão para `~/.local/share/qahub`. Nada é enviado para fora. As ferramentas de análise rodam em containers Docker na própria máquina.

**Preparação em um comando** — depois de clonar, rode:

```bash
node setup.mjs
```

Ele confere a máquina, instala as dependências, compila o painel, constrói as imagens de análise e sobe o painel em http://127.0.0.1:4400. Na primeira vez, mostra um código no terminal para você criar o primeiro administrador.

Opções: `node setup.mjs --no-start` (prepara sem subir), `--skip-images` (não mexe nas imagens Docker), `--pull-engines` (baixa agora todas as imagens das ferramentas, vários GB), `--help`.

Nas próximas vezes, basta `pnpm start` (ou `npm start`) para subir de novo. Se preferir fazer à mão:

```bash
pnpm install
pnpm build            # compila o painel
pnpm qahub doctor     # confere a máquina
pnpm start            # painel em http://127.0.0.1:4400
```

Ou pelo terminal:

```bash
pnpm qahub analyze ~/projetos/loja                 # análise completa
pnpm qahub analyze ~/projetos/loja --mode static   # só o código, sem iniciar a aplicação
pnpm qahub analyze ~/projetos/loja --mode deep     # inclui ataques simulados
pnpm qahub analyze https://github.com/org/repo.git
pnpm qahub --help
```

A primeira execução baixa alguns GB de imagens Docker. As seguintes usam o cache.

## O que é avaliado

| Camada                        | Motor                                                    |
| ----------------------------- | -------------------------------------------------------- |
| Arquitetura                   | próprio                                                  |
| Qualidade do código e testes  | comandos do próprio projeto (tipos, lint, testes, build) |
| Segurança do código           | Semgrep, mais as regras em `rules/`                      |
| Dependências e infraestrutura | Trivy, Hadolint                                          |
| Segredos                      | Gitleaks, em arquivos e no histórico                     |
| Interface e acessibilidade    | Playwright, axe-core e testador funcional próprio        |
| API                           | Schemathesis, a partir do OpenAPI publicado              |
| Desempenho                    | k6                                                       |
| Banco de dados                | próprio (PostgreSQL e MySQL iniciados pelo compose)      |
| Segurança em execução         | OWASP ZAP                                                |

Uma camada sem resultado aparece como **não avaliada** e nunca conta como aprovada. Um problema crítico limita a nota a 49; um alto, a 79.

## Como a aplicação é iniciada

Nesta ordem, até uma funcionar: `--url` informado, compose do projeto, Dockerfiles, comando de início detectado.

## Acompanhar e retomar

Durante a análise, o painel mostra um mapa do processo: o projeto, cada ferramenta, a aplicação no ar e as camadas, ligados por linhas que se movem onde há trabalho. Ao lado ficam o que cada ferramenta faz agora, com medidores lidos da saída dela, e o terminal. Clicar em uma ferramenta ou camada pronta abre os problemas, os testes e as recomendações.

### Teste funcional automático

Depois das medições, um robô testa a interface como um analista faria à mão. Em cada página ele monta um roteiro, clica nos botões e links, envia os formulários vazios, com valores inválidos e com dados de exemplo, e testa o que os menus e janelas revelam. O painel mostra o navegador ao vivo, com o cursor visível, e o roteiro sendo marcado: passou, falhou ou conferir. "Conferir" é o que só uma pessoa consegue decidir.

Ele não conhece as regras do negócio: aponta erros, botões sem ação, validações que faltam e falhas do servidor, mas não sabe se um cálculo está certo.

Os dados só são gravados na cópia isolada. Quando a análise usa um endereço que já está no ar, todo envio que gravaria algo é barrado e links de excluir não são clicados.
Para testar as telas internas, preencha os dados de teste (usuário, e-mail, senha e outros campos) ao escolher o projeto no painel, ou use `login` no `qahub.yaml`. O navegador procura a tela de entrada, entra e mantém a sessão; os campos extras preenchem os formulários que tiverem aquele nome. Os valores ficam em `access/`, na pasta de dados, em arquivo que só o seu usuário lê: não vão para o histórico, os relatórios nem o terminal. Entrada por outro site (SSO), código por celular e captcha não são suportados.

O login vale para as páginas e o teste funcional. A carga (k6), a API e o ZAP continuam usando `headers`.

No fim, o relatório reúne visão geral, problemas, recomendações agrupadas por correção, um prompt pronto para enviar a uma IA, telas, testes e o terminal. Os downloads são PDF, HTML, Markdown, SARIF, JUnit, JSON e o prompt para IA, que também vai dentro do PDF, do HTML e do Markdown.

Os textos das ferramentas são traduzidos por um modelo que roda em um container sem rede (Argos, inglês para português do Brasil). O original fica disponível em cada problema. A saída do terminal não é traduzida.

Tudo fica gravado no servidor: fechar ou recarregar a página não interrompe a análise. Se o próprio painel for encerrado, a análise recomeça do início quando ele subir de novo (no máximo duas repetições após quedas). Ela só para se for cancelada.

Cada análise terminada, na lista ou na página dela, tem **Reprocessar** e **Excluir**. Reprocessar cria outra análise com as mesmas opções e mantém a original para comparação. Excluir apaga a análise e seus relatórios, nunca o projeto.

## Configuração opcional

`qahub.yaml` na raiz do projeto analisado:

```yaml
start: npm run start:test # comando de início, se a detecção errar
env: { DATABASE_URL: "postgres://teste" }
headers: { Authorization: "Bearer token-de-teste" }
login: { path: /entrar, user: teste@exemplo.com, password: senha-de-teste } # só um usuário de teste
disable: [zap]
maxPages: 30
performance: { vus: 20, seconds: 30, p95Ms: 500, errorRate: 0.01 }
```

## Isolamento

O projeto analisado é código não confiável:

- Trabalha sobre uma cópia; o original nunca é alterado.
- Arquivos `.env` reais ficam de fora, porque um teste poderia atingir produção. No lugar são usados os valores do `.env.example`. Use `--with-env` para incluir.
- Containers sem capabilities, com limites de memória e processos, em uma rede própria e removidos no fim.
- Composes que pedem acesso à máquina (privileged, socket do Docker, pastas externas, volumes externos) são recusados.
- Um endereço que não é local só é testado com `--authorized`.
- O painel atende só em `127.0.0.1`. Para abrir na rede é obrigatório definir `QAHUB_TOKEN`.

Limites conhecidos: os containers têm acesso à internet, necessário para instalar dependências, e compartilham o kernel da máquina. Para código deliberadamente hostil, use uma máquina virtual.

## Pentest com IA (ARTEX)

Marque **Pentest com IA (ARTEX)** no formulário, junto do tipo de análise, para que um agente procure e comprove vulnerabilidades na aplicação no ar. Fica **desligado por padrão** e, quando ligado, exige o endereço da aplicação em “a aplicação já está no ar” e que você confirme ter permissão para testar o alvo. Cada achado comprovado entra na camada **Segurança em execução**, com a evidência que o ARTEX usou, e segue para o SARIF e o prompt para IA.

O QA Hub não embute o [ARTEX](https://github.com/BaaRai/ARTEX) (AGPL): ele conversa com uma instância **já no ar**, por API. Configure no ambiente do QA Hub (nunca no projeto analisado):

```bash
export QAHUB_ARTEX_URL=http://127.0.0.1:8787    # endereço do seu ARTEX
export QAHUB_ARTEX_TOKEN=<JWT de operador>       # nunca aparece em logs, histórico ou relatórios
export QAHUB_ARTEX_MODEL="nvidia/nemotron-3.5-super-vl-120b-a12b"   # opcional, só informativo
```

Sem essas variáveis, o pentest é pulado com um aviso claro. O ARTEX precisa de um modelo de IA; aponte-o para o seu NVIDIA NIM (`https://integrate.api.nvidia.com/v1`). O agente só testa o alvo informado, com `turbo` e escopo limitado ao host; o token nunca sai para outro destino (sem redirecionamento). 2FA, SSO e captcha não são suportados.

## Integrações

```bash
pnpm qahub export <execução> --to allure --out relatorio
pnpm qahub export <execução> --to supercheck --url https://minha-app --out testes
TCMS_API_URL=... TCMS_USERNAME=... TCMS_PASSWORD=... pnpm qahub export <execução> --to kiwi
pnpm qahub analyze <pasta> --sarif achados.sarif   # inclui achados do Decepticon, CodeQL e outros
```

Cada execução também gera HTML, Markdown, JSON, SARIF, JUnit e `allure-results`. Os dados ficam em `~/.local/share/qahub` (mude com `QAHUB_DATA`).

As ferramentas rodam como processos separados, em containers sem modificação. Semgrep (LGPL) e k6 (AGPL) não são incorporados ao código daqui.

## Desenvolvimento

```bash
pnpm typecheck && pnpm lint && pnpm test
pnpm qahub analyze /caminho/do/seu/projeto   # analisa um projeto local
```

## Autoria e licença

Criado e mantido por **Renato Vieira**.
Copyright © 2026 Renato Vieira. Distribuído sob a licença [MIT](LICENSE) — o aviso de copyright deve ser mantido em cópias e derivados.
