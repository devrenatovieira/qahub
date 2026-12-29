// Página de documentação do projeto: o que é o QA Hub, como funciona, e o processamento por trás de tudo.
// Conteúdo estático em PT-BR, derivado do código real (pipeline, motores, diagnosis).
import { useEffect, useState } from "react";

// Índice: cada grupo com seus destinos. A mesma lista alimenta a navegação e o realce da seção ativa.
const TOC: { group: string; items: [string, string][] }[] = [
  {
    group: "Uso",
    items: [
      ["doc-oque", "O que é"],
      ["doc-como", "As 7 etapas"],
      ["doc-motores", "Os motores"],
      ["doc-ferramentas", "Ferramentas e tecnologias"],
      ["doc-modos", "Os modos"],
      ["doc-teste", "Usuário de teste"],
      ["doc-acesso", "Acesso"],
    ],
  },
  {
    group: "Por trás das câmeras",
    items: [
      ["doc-mapa", "Mapa completo"],
      ["doc-comandos", "Comandos e regras"],
      ["doc-parametros", "Tudo: comandos e parâmetros"],
      ["doc-nota", "Como vira nota"],
      ["doc-veredito", "Aprovar / reprovar"],
      ["doc-fila", "A fila"],
      ["doc-isolamento", "Cópia e isolamento"],
      ["doc-sandbox", "O sandbox"],
      ["doc-navegador", "No navegador"],
      ["doc-eventos", "Eventos ao vivo"],
      ["doc-segredos", "Segredos"],
      ["doc-modulos", "Módulos"],
    ],
  },
];
const ALL_IDS = TOC.flatMap((g) => g.items.map(([id]) => id));
const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Realça no índice a seção que está sendo lida. */
function useScrollSpy(): string {
  const [active, setActive] = useState(ALL_IDS[0] ?? "");
  useEffect(() => {
    const els = ALL_IDS.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
    if (!els.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id);
      },
      { rootMargin: "-12% 0px -72% 0px" },
    );
    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return active;
}

/** Rola até a seção sem mudar o endereço (assim o roteador não troca de tela). */
function scrollToSection(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
}

const STAGES = [
  ["Copiar o projeto", "O código é copiado para um espaço isolado. Na análise por upload o .zip é extraído; em site em produção não há cópia, o alvo é a URL."],
  ["Entender a arquitetura", "O Hub detecta a linguagem, o framework e como o projeto sobe (package.json, Dockerfile, etc.) para decidir quais motores rodar."],
  ["Examinar o código", "Ferramentas de análise estática varrem o código em busca de falhas, segredos vazados e dependências vulneráveis."],
  ["Rodar os testes dele", "Se o projeto tem testes automatizados, eles rodam e o resultado entra no diagnóstico."],
  ["Subir a aplicação", "Quando dá, a aplicação é posta no ar num container para ser testada de verdade. Em site em produção, usa-se a URL informada."],
  [
    "Testar em execução",
    "O navegador abre a aplicação, navega pelas telas, tira prints e exercita os fluxos. É aqui que o usuário de teste, se pedido, é criado pela tela de cadastro.",
  ],
  ["Montar o diagnóstico", "Tudo que foi apurado vira um relatório com nota, problemas por gravidade e recomendações."],
];

const ENGINES = [
  ["Estrutura", "Lê a organização do projeto e o que o define: arquivos de configuração, scripts e como ele se monta."],
  ["Código", "Análise estática: procura bugs, más práticas, segredos no repositório e bibliotecas com vulnerabilidade conhecida."],
  ["Projeto", "Executa a suíte de testes do próprio projeto e reaproveita o que ela revela."],
  ["Aplicação", "Sobe a aplicação num ambiente controlado e confere se ela realmente inicia e responde."],
  ["Navegador", "Abre a aplicação num navegador real (dentro de um container), percorre as páginas e registra o que vê."],
  ["Testador", "Executa fluxos funcionais como login, cadastro e formulários, como um testador faria à mão."],
  ["Banco", "Quando há banco de dados, verifica estrutura e integridade."],
];

const MODES = [
  ["Pasta do computador / Git", "Aponte uma pasta local ou um endereço Git. O Hub copia o código e roda a análise completa, inclusive subindo a aplicação."],
  ["Upload (.zip)", "Envie o projeto compactado. Útil quando o código não está nesta máquina."],
  ["Site em produção (web)", "Informe uma URL https já no ar. O Hub testa a aplicação como ela está, sem acesso ao código."],
  ["Caixa-preta (black-box)", "Teste um site em produção sem código nenhum, seguindo um checklist de verificações externas."],
];

// Ferramentas de análise que o Hub orquestra (projetos externos consagrados). [nome, site oficial, o que é, como o Hub usa]
const TOOLS_ANALYSIS: [string, string, string, string][] = [
  [
    "Semgrep",
    "https://semgrep.dev",
    "Lê o código como texto e procura padrões de bug e de falha de segurança (análise estática, SAST).",
    "Roda as regras públicas (default, security-audit, OWASP Top Ten) somadas às regras próprias do Hub.",
  ],
  [
    "Trivy",
    "https://trivy.dev",
    "Confere as bibliotecas do projeto contra uma base de vulnerabilidades conhecidas (CVEs) e aponta más configurações.",
    "Varre a cópia do projeto em busca de dependências vulneráveis e arquivos de infra mal configurados.",
  ],
  [
    "Gitleaks",
    "https://gitleaks.io",
    "Vasculha o código e o histórico do git atrás de segredos vazados: senhas, chaves e tokens.",
    "Olha os arquivos e, quando é um repositório git, também o histórico de commits.",
  ],
  [
    "Hadolint",
    "https://github.com/hadolint/hadolint",
    "Revisor de Dockerfiles: aponta más práticas que deixam a imagem maior, lenta ou insegura.",
    "Entra quando o projeto tem Dockerfile; usa o ShellCheck por baixo para os comandos de shell.",
  ],
  [
    "Playwright",
    "https://playwright.dev",
    "Controla um navegador Chromium de verdade para abrir e navegar pela aplicação como uma pessoa faria.",
    "É o motor por trás do navegador: percorre as telas, tira prints, grava o vídeo ao vivo e exercita os fluxos.",
  ],
  [
    "axe-core (Deque)",
    "https://github.com/dequelabs/axe-core",
    "Motor de verificação de acessibilidade: aponta o que atrapalha quem usa leitor de tela ou só o teclado.",
    "Roda em cada página aberta pelo navegador, junto da varredura de interface.",
  ],
  [
    "Schemathesis",
    "https://schemathesis.readthedocs.io",
    "Lê a especificação OpenAPI de uma API e gera entradas inesperadas para descobrir o que a quebra.",
    "Entra quando o projeto expõe um contrato OpenAPI; testa a API no ar com sequências de chamadas.",
  ],
  [
    "k6 (Grafana)",
    "https://k6.io",
    "Simula muitos usuários ao mesmo tempo para medir o desempenho da aplicação sob carga.",
    "Dispara um teste de carga contra a aplicação no ar e compara com os limites (p95 < 800 ms, erro ≤ 1%).",
  ],
  [
    "OWASP ZAP",
    "https://www.zaproxy.org",
    "Varredura de segurança dinâmica (DAST): ataca a aplicação no ar procurando brechas, como um scanner de segurança.",
    "Roda contra a URL no ar — passiva por padrão, ativa só com autorização.",
  ],
  [
    "OWASP Top Ten",
    "https://owasp.org/www-project-top-ten/",
    "Não é ferramenta, é a lista de referência dos riscos de segurança web mais comuns.",
    "Várias regras de análise se apoiam nela; é o vocabulário comum das falhas de segurança.",
  ],
];

// A plataforma por baixo do próprio QA Hub. [nome, site oficial, o que é, papel no Hub]
const TOOLS_STACK: [string, string, string, string][] = [
  [
    "Node.js",
    "https://nodejs.org",
    "O ambiente que executa JavaScript/TypeScript fora do navegador.",
    "Roda todo o servidor e orquestra as ferramentas (versão 24).",
  ],
  [
    "TypeScript",
    "https://www.typescriptlang.org",
    "JavaScript com tipos: pega erros antes de o código rodar.",
    "É a linguagem de todo o sistema, do servidor ao painel.",
  ],
  ["Hono", "https://hono.dev", "Framework web leve e rápido para servidores.", "Serve a API, a autenticação e o fluxo de eventos ao vivo (SSE)."],
  ["React", "https://react.dev", "Biblioteca para montar interfaces na web.", "Monta o painel que você usa para disparar e acompanhar as análises."],
  ["Vite", "https://vite.dev", "Empacotador e servidor de desenvolvimento para front-end.", "Gera os arquivos do painel que o servidor entrega ao navegador."],
  [
    "SQLite",
    "https://sqlite.org",
    "Banco de dados que vive num único arquivo, sem servidor à parte.",
    "Guarda execuções, eventos, usuários e acessos; embutido no próprio Node (node:sqlite).",
  ],
  [
    "Docker",
    "https://www.docker.com",
    "Põe cada programa num container isolado e descartável.",
    "Roda cada motor longe da sua máquina, com limites de recurso e sem privilégios.",
  ],
  ["Biome", "https://biomejs.dev", "Formatador e revisor de código (lint) rápido.", "Mantém o código do próprio Hub consistente."],
  ["Vitest", "https://vitest.dev", "Framework de testes automatizados.", "Roda a suíte de testes do próprio QA Hub."],
];

// Referência completa dos motores: o que faz, o comando que roda, de onde tira as regras, e a camada avaliada.
const ENGINE_REF: { nome: string; faz: string; comando: string; ref: string; camada: string; quando: string }[] = [
  {
    nome: "Estrutura",
    faz: "Boas práticas de projeto: existe integração contínua? há testes automatizados?",
    comando: "verificações internas (não chama ferramenta externa)",
    ref: "Regras próprias do QA Hub",
    camada: "Arquitetura",
    quando: "Sempre",
  },
  {
    nome: "Semgrep",
    faz: "Análise estática: padrões de bug e de falha de segurança no código.",
    comando: "semgrep scan --config p/default --config p/security-audit --config p/owasp-top-ten --config /rules/qahub.yaml",
    ref: "Regras públicas do Semgrep (default · security-audit · OWASP Top Ten) + regras próprias em rules/qahub.yaml",
    camada: "Código (SAST)",
    quando: "Há código reconhecido",
  },
  {
    nome: "Trivy",
    faz: "Vulnerabilidades conhecidas em dependências e má configuração.",
    comando: "trivy fs --scanners vuln,misconfig --format json .",
    ref: "Base de CVEs/avisos do Trivy + checagens de misconfiguração",
    camada: "Dependências · Infra",
    quando: "Sempre",
  },
  {
    nome: "Gitleaks",
    faz: "Segredos vazados (senhas, chaves, tokens) no código e no histórico do git.",
    comando: "gitleaks dir . / gitleaks git . --redact --report-format json",
    ref: "Conjunto de regras de detecção de segredos do Gitleaks",
    camada: "Segredos",
    quando: "Sempre (histórico só se for git)",
  },
  {
    nome: "Hadolint",
    faz: "Más práticas em Dockerfiles.",
    comando: "hadolint --no-fail --format json -- <Dockerfiles>",
    ref: "Regras do Hadolint + ShellCheck",
    camada: "Infra",
    quando: "Há Dockerfile",
  },
  {
    nome: "Verificações do projeto",
    faz: "Roda os próprios scripts de lint/build/teste do projeto e lê o resultado.",
    comando: "os comandos de teste do projeto (npm/pnpm/yarn test…), com saída em JUnit",
    ref: "A suíte de testes e o toolchain do próprio projeto",
    camada: "Código · Testes",
    quando: "A stack tem comandos conhecidos",
  },
  {
    nome: "Playwright + axe-core",
    faz: "Navega num Chromium real: links quebrados, erros de JS/console, recursos que falham, responsividade mobile, desempenho de carregamento e acessibilidade.",
    comando: "node crawl.mjs (dentro da imagem qahub/browser)",
    ref: "Regras de acessibilidade do axe-core + verificações próprias (LCP, CLS, overflow mobile, console)",
    camada: "Interface · Acessibilidade",
    quando: "A aplicação está no ar",
  },
  {
    nome: "Teste funcional",
    faz: "Explora como um testador: monta um roteiro por página e confere se cada ação causa reação visível.",
    comando: "node explore.mjs (até 80 casos; modo profundo 250)",
    ref: "Roteiro gerado por página; um caso 'passa' quando a ação muda a tela",
    camada: "Interface",
    quando: "A aplicação está no ar",
  },
  {
    nome: "Schemathesis",
    faz: "Testa a API a partir da especificação OpenAPI, gerando entradas inesperadas e sequências de chamadas.",
    comando: "schemathesis run <openapi> --checks all --max-examples 40 (profundo 100) --generation-deterministic",
    ref: "Checks do Schemathesis (schemathesis.readthedocs.io) sobre o contrato OpenAPI",
    camada: "API",
    quando: "Há especificação OpenAPI",
  },
  {
    nome: "k6",
    faz: "Mede o desempenho sob carga.",
    comando: "k6 run load.js (script gerado; 10 usuários virtuais por padrão)",
    ref: "Limites ajustáveis no qahub.yaml. Padrão: p95 < 800 ms e taxa de erro ≤ 1%",
    camada: "Desempenho",
    quando: "A aplicação está no ar",
  },
  {
    nome: "Banco de dados",
    faz: "Integridade do schema: tabelas sem chave primária, chaves estrangeiras sem índice.",
    comando: "consultas SQL ao catálogo do Postgres",
    ref: "Regras de integridade relacional",
    camada: "Banco",
    quando: "Há banco Postgres acessível",
  },
  {
    nome: "OWASP ZAP",
    faz: "Varredura dinâmica de segurança contra a aplicação no ar (passiva ou, com autorização, ativa).",
    comando: "zap-baseline.py / zap-full-scan.py / zap-api-scan.py -t <url>",
    ref: "Regras de varredura do OWASP ZAP",
    camada: "Segurança dinâmica (DAST)",
    quando: "A aplicação está no ar",
  },
  {
    nome: "Pentest com IA (Shannon)",
    faz: "Agente de IA que tenta explorar a aplicação como um atacante. Desligado por padrão.",
    comando: "conversa com um serviço de agente por API (não embute o código do agente)",
    ref: "Decisões guiadas por LLM; exige URL no ar + autorização explícita",
    camada: "Segurança dinâmica (DAST)",
    quando: "Pedido e autorizado",
  },
];

// Referência exaustiva: para cada motor, a imagem exata, o comando completo com todos os parâmetros,
// os limites e TODOS os sinais que ele usa para apontar um problema, com a gravidade resultante.
// Tudo extraído do código real dos motores (src/engines/*, src/core/docker.ts, toolchain.ts, options.ts).
type Deep = { nome: string; img: string; cmd: string[]; limites: [string, string][]; detecta: [string, string][]; nota?: string };
const DEEP: Deep[] = [
  {
    nome: "Semgrep — análise estática (SAST)",
    img: "semgrep/semgrep:1.190.0",
    cmd: [
      "semgrep scan \\",
      "  --config p/default --config p/security-audit \\",
      "  --config p/owasp-top-ten --config /rules/qahub.yaml \\",
      "  --metrics=off --no-git-ignore --json --quiet --jobs 4 /src",
    ],
    limites: [
      ["Tempo máximo", "15 minutos"],
      ["Memória", "3 GB"],
      ["Paralelismo", "4 jobs"],
      ["Rede", "bridge (baixa os pacotes de regras do registro público)"],
      ["Variáveis", "SEMGREP_SEND_METRICS=off · SEMGREP_ENABLE_VERSION_CHECK=0 · HOME=/tmp"],
      ["Conjuntos de regras", "p/default · p/security-audit · p/owasp-top-ten (registro Semgrep) + /rules/qahub.yaml (próprias)"],
    ],
    detecta: [
      ["Regra de severidade CRITICAL", "Crítico"],
      ["Regra ERROR ou HIGH", "Alto"],
      ["Regra WARNING ou MEDIUM", "Médio"],
      ["Demais severidades", "Baixo"],
      ["Regra de confiança BAIXA que daria Alto", "rebaixada para Médio (corta falso positivo)"],
      [
        "Regra própria qahub-sql-concatenado (JS/TS e Python): SQL montado por concatenação, template ou .format com SELECT/INSERT/UPDATE/DELETE",
        "Alto (injeção de SQL)",
      ],
      ["check_id começando com dockerfile. / terraform. / yaml.", "vai para a camada Infra; o resto para Código (SAST)"],
    ],
    nota: "Falha de verdade só se o código de saída for maior que 1. As referências de cada achado saem do metadata da própria regra.",
  },
  {
    nome: "Trivy — dependências e infraestrutura",
    img: "aquasec/trivy:0.76.2",
    cmd: ["trivy fs --cache-dir /cache --scanners vuln,misconfig \\", "  --list-all-pkgs --format json --quiet --timeout 14m /src"],
    limites: [
      ["Tempo máximo", "15 minutos (limite interno 14 min)"],
      ["Cache", "pasta /cache reaproveitada entre análises"],
      ["Scanners", "vuln (CVEs) + misconfig (má configuração)"],
      ["Base de dados", "avisos/CVEs do próprio Trivy, atualizados no cache"],
    ],
    detecta: [
      [
        "Dependência com vulnerabilidade conhecida (CVE)",
        "a gravidade do aviso: CRITICAL→Crítico · HIGH→Alto · MEDIUM→Médio · LOW→Baixo · UNKNOWN→Informativo (camada Dependências)",
      ],
      ["Arquivo de infra mal configurado (só status FAIL)", "mesma escala, camada Infra"],
    ],
    nota: "Lista também os pacotes sem problema: é o que distingue “tudo certo” de “nada foi analisado”. Traz a versão corrigida quando existe.",
  },
  {
    nome: "Gitleaks — segredos vazados",
    img: "zricethezav/gitleaks:v8.30.1",
    cmd: [
      "# arquivos atuais:",
      "gitleaks dir /src --redact --no-banner --exit-code 0 \\",
      "  --report-format json --report-path /dev/stdout --log-level error",
      "# histórico (só quando é repositório git):",
      "gitleaks git /src --redact --no-banner --exit-code 0 ...",
    ],
    limites: [
      ["Rede", "nenhuma (--network none)"],
      ["Segredos na saída", "sempre redatados (--redact)"],
      ["Passagens", "duas: arquivos atuais e, se for git, o histórico de commits"],
    ],
    detecta: [["Qualquer segredo: senha, chave de API, token, credencial", "sempre Crítico (camada Segredos)"]],
    nota: "Quando acha no histórico, informa o commit. Remediação fixa: revogar a credencial na origem e gerar outra — apagar do código não basta.",
  },
  {
    nome: "Hadolint — Dockerfiles",
    img: "hadolint/hadolint:v2.18.0",
    cmd: ["hadolint --no-fail --format json -- <cada Dockerfile do projeto>"],
    limites: [
      ["Rede", "nenhuma"],
      ["Memória", "512 MB"],
      ["Quando roda", "só se o projeto tiver Dockerfile"],
      ["Por baixo", "usa o ShellCheck nos comandos RUN"],
    ],
    detecta: [
      ["Erro de boa prática (level error)", "Médio"],
      ["Aviso (level warning)", "Baixo"],
      ["Informativo / estilo (info, style)", "Informativo"],
    ],
    nota: "Camada Infra. Regras DLxxxx trazem link para o wiki do Hadolint.",
  },
  {
    nome: "Verificações do próprio projeto — lint, build e testes",
    img: "por stack: node:24-bookworm · python:3.13-bookworm · golang:1.27 · maven:3-temurin-21 · dotnet/sdk:10.0 · rust:1 · composer:2",
    cmd: [
      "# Node (conforme o gerenciador):",
      "npm ci --no-audit --no-fund   |   corepack pnpm install --frozen-lockfile   |   corepack yarn install   |   bun install",
      "→ typecheck → lint → test (com reporter JUnit) → build",
      "# Python: venv + pip install (requirements/pyproject) → compileall → pytest -q",
      "# Go: go mod download → go vet ./... → go build ./... → go test ./...",
      "# Java: gradlew/mvnw/mvn test   ·   .NET: dotnet restore → build → test",
      "# Rust: cargo build → cargo test   ·   PHP: composer install → phpunit",
    ],
    limites: [
      ["Memória", "4 GB"],
      ["CPUs", "6"],
      ["Tempo por passo", "15 minutos"],
      ["Ambiente", "CI=true · usa o .env.example do projeto, nunca os .env reais"],
      ["Testes", "pede saída JUnit ao executor conhecido (vitest, node --test, pytest)"],
    ],
    detecta: [
      ["Teste automatizado que falha", "Alto (camada Testes)"],
      ["Lint que falha", "Médio (camada Código)"],
      ["Typecheck, build ou instalação que falha", "Alto (camada Código)"],
      ["Testes não terminam em 15 min", "Alto"],
    ],
    nota: "Cada achado traz o comando exato para reproduzir. Se a instalação falha, os passos seguintes daquele serviço não rodam.",
  },
  {
    nome: "Playwright + axe-core — navegador real",
    img: "qahub/browser:9  (node crawl.mjs)",
    cmd: ["node crawl.mjs   # Chromium dirigido pelo Playwright, dentro do container"],
    limites: [
      ["Memória", "3 GB"],
      ["Tempo máximo", "8 minutos"],
      ["Páginas visitadas", "maxPages (padrão 15; modo profundo ×3) — ajustável no qahub.yaml"],
      ["Tela do celular", "simula 390 px de largura"],
    ],
    detecta: [
      ["Página não abre", "Alto"],
      ["Resposta 5xx", "Alto"],
      ["Link quebrado (4xx)", "Médio"],
      ["Erro de JavaScript (exceção)", "Alto"],
      ["Erros no console", "Baixo"],
      ["Recurso não carrega", "próprio 5xx→Alto · próprio 4xx→Médio · externo→Baixo"],
      ["Rolagem horizontal no celular (passa >4 px de 390 px)", "Médio"],
      ["Falta a meta viewport", "Médio"],
      ["LCP acima de 2500 ms", "Médio (acima de 4000 ms → Alto) — camada Desempenho"],
      ["CLS acima de 0,1", "Baixo (acima de 0,25 → Médio)"],
      ["Acessibilidade (axe-core)", "critical→Alto · serious→Médio · moderate→Baixo · minor→Informativo (camada Acessibilidade)"],
    ],
  },
  {
    nome: "Teste funcional — explora como um testador",
    img: "qahub/browser:9  (node explore.mjs)",
    cmd: ["node explore.mjs   # monta um roteiro por página e executa cada caso com o cursor visível"],
    limites: [
      ["Memória", "3 GB"],
      ["Orçamento de tempo", "5 minutos (modo profundo 15 min)"],
      ["Casos de teste", "até 80 (modo profundo 250)"],
      ["Páginas", "maxPages (modo profundo ×3)"],
      ["Critério de aprovação", "um caso “passa” quando a ação muda a tela"],
    ],
    detecta: [
      ["Erro de JavaScript na ação", "Alto"],
      ["Erro no servidor ao agir", "Alto"],
      ["Link leva ao destino errado", "Médio"],
      ["Elemento tapado por outro (não clicável)", "Médio"],
      ["Formulário aceita entrada inválida", "Médio"],
      ["Ação sem nenhuma reação visível", "Baixo"],
    ],
    nota: "Itens “para conferir” não viram problema automático: ficam marcados para avaliação de uma pessoa.",
  },
  {
    nome: "Schemathesis — contrato da API (OpenAPI)",
    img: "schemathesis/schemathesis:4.36.5",
    cmd: [
      "run <openapi> --origin <origem> \\",
      "  --report json,junit \\",
      "  --report-json-path /out/report.json --report-junit-path /out/junit.xml \\",
      "  --max-examples 40 --workers 4 --continue-on-failure \\",
      "  --generation-deterministic --request-timeout 10 \\",
      "  [--header <chave>:<valor> …]     # modo profundo: --max-examples 100",
    ],
    limites: [
      ["Tempo máximo", "7 minutos (modo profundo 20 min)"],
      ["Exemplos por operação", "40 (modo profundo 100)"],
      ["Paralelismo", "4 workers · timeout de 10 s por requisição"],
      ["Reprodutibilidade", "--generation-deterministic (as mesmas entradas em toda execução)"],
      ["Quando roda", "só se a aplicação publica uma especificação OpenAPI"],
    ],
    detecta: [
      ["ST101 — erro interno do servidor (500)", "crítico→Alto"],
      ["ST103 — código de resposta fora do contrato", "high→Médio"],
      ["ST108 — resposta não segue o esquema documentado", "medium→Baixo"],
      ["ST204 — método não documentado não é recusado", "low→Informativo"],
      ["Sequências de chamadas (stateful)", "mesma escala de gravidade"],
    ],
    nota: "A gravidade do Schemathesis é rebaixada um nível ao entrar no Hub (crítico→Alto, high→Médio, etc.). Camada API.",
  },
  {
    nome: "k6 — carga e desempenho",
    img: "grafana/k6:2.4.0",
    cmd: ["k6 run --no-color /out/load.js   # script gerado pelo Hub e versionável"],
    limites: [
      ["Usuários virtuais (VUs)", "10 (ajustável no qahub.yaml, até 500)"],
      ["Duração", "20 s (modo profundo ×3) em estágios sobe / segura / desce"],
      ["Limite de latência (p95)", "800 ms"],
      ["Limite de falha", "1% das requisições"],
      ["Carga", "na máquina local — serve para comparar execuções, não para prever produção"],
    ],
    detecta: [
      ["p95 acima do limite", "Médio (acima do dobro do limite → Alto)"],
      ["Taxa de erro acima do limite", "Médio (acima de 5% → Alto)"],
    ],
    nota: "Camada Desempenho. Os limites p95 e taxa de erro são configuráveis em performance no qahub.yaml.",
  },
  {
    nome: "Esquema do banco de dados",
    img: "consulta direta ao banco que subiu (psql / mysql), sem container extra",
    cmd: ['psql … -c "<consulta ao catálogo pg_catalog>"', 'mysql … -e "<consulta ao information_schema>"'],
    limites: [
      ["Tempo", "60 s por consulta"],
      ["Quando roda", "só se um PostgreSQL ou MySQL subiu junto com a aplicação"],
      ["Como", "executa a consulta dentro do container do banco (docker exec)"],
    ],
    detecta: [
      ["Tabela sem chave primária", "Médio"],
      ["Chave estrangeira sem índice", "Baixo"],
    ],
    nota: "Camada Banco. Se o banco subiu sem tabelas, avisa que as migrações do projeto não foram aplicadas.",
  },
  {
    nome: "OWASP ZAP — segurança dinâmica (DAST)",
    img: "zaproxy/zap-stable:2.17.1",
    cmd: [
      "# padrão (passiva — só observa):",
      "zap-baseline.py -t <url> -J report.json -I -m 1 -T 5 -z -Xmx2g",
      "# modo profundo (ativa — envia ataques simulados):",
      "zap-full-scan.py -t <url> -J report.json -I -m 3 -T 15 -z -Xmx2g",
      "# profundo com OpenAPI:",
      "zap-api-scan.py -t <openapi> -f openapi -J report.json -I -T 15 -z -Xmx2g",
    ],
    limites: [
      ["Memória", "3 GB (JVM limitada a 2 GB: -Xmx2g)"],
      ["Tempo máximo", "8 minutos (modo profundo 25 min)"],
      ["Passiva × ativa", "padrão observa as respostas; só o modo profundo ataca"],
      ["Autenticação", "a varredura roda sem os cabeçalhos de autenticação informados"],
    ],
    detecta: [
      ["Alerta de risco alto (riskcode 3)", "Alto"],
      ["Alerta de risco médio (2)", "Médio"],
      ["Alerta de risco baixo (1)", "Baixo"],
      ["Alerta informativo (0)", "Informativo"],
      ["Alertas de confiança 0", "descartados (reduz ruído)"],
    ],
    nota: "Camada Segurança dinâmica (DAST). Um mesmo alerta que se repete em várias páginas vira um problema só, com a lista de ocorrências.",
  },
  {
    nome: "Pentest com IA — Shannon (white-box) e Decepticon (black-box)",
    img: "wrapper syt (uv run … syt run --only <agente>), desligados por padrão",
    cmd: ["uv run --project <orchestrator> syt run <target.yaml> \\", "  --only shannon|decepticon -y --env-file <.env.shared> --runs-dir <out>"],
    limites: [
      ["Ligado?", "não por padrão — exige a pista marcada, URL no ar e autorização explícita"],
      ["Shannon (white-box)", "lê o código-fonte e confirma cada falha explorando o alvo; tempo 1,5 h (profundo 3 h)"],
      ["Decepticon (black-box)", "red team só contra o alvo, sem código; tempo 1 h (profundo 4 h); requer QAHUB_DECEPTICON_ENABLE=1"],
      ["Configuração", "a chave do modelo (NVIDIA NIM) fica no SYSTEM-TESTE, apontado por QAHUB_SYT_HOME"],
    ],
    detecta: [["Vulnerabilidade comprovada pelo agente (via SARIF)", "a gravidade do próprio achado: Crítico→Informativo (camadas DAST/SAST)"]],
    nota: "Cada achado traz a evidência do ataque usada para comprová-lo; confira antes de agir.",
  },
];

// Como cada problema tira pontos da camada (diagnosis.ts).
const PENALTIES = [
  ["Crítico", "−45 pontos", "no máximo −100"],
  ["Alto", "−18 pontos", "no máximo −70"],
  ["Médio", "−6 pontos", "no máximo −40"],
  ["Baixo", "−1,5 ponto", "no máximo −15"],
  ["Informativo", "0", ""],
];

// Peso de cada camada na média final (diagnosis.ts WEIGHT).
const WEIGHTS = [
  ["Peso 2 (mais decisivo)", "Testes · Código (SAST) · Segredos · API"],
  ["Peso 1,5", "Dependências · Interface · Desempenho · Segurança dinâmica"],
  ["Peso 1", "Arquitetura · Código · Infra · Banco · Acessibilidade"],
];

// Árvore de decisão do veredito, na ordem exata em que é avaliada.
const VERDICT: [string, string, string][] = [
  ["Tem algum problema CRÍTICO?", "Reprovado", "rejected"],
  ["A cobertura ficou abaixo de 50% (ou não deu para dar nota)?", "Inconclusivo", "inconclusive"],
  ["A nota ficou abaixo de 50?", "Reprovado", "rejected"],
  ["Tem problema ALTO, ou nota abaixo de 80, ou alguma camada sem resultado?", "Requer atenção", "attention"],
  ["Nada acima se aplica", "Aprovado", "approved"],
];

const MODULES = [
  ["web/", "Painel React 19 + Vite, servido como arquivos estáticos. Fala com o servidor por fetch e SSE; rotas por hash."],
  ["src/server/index.ts", "Servidor Hono: API, autenticação (cookie de sessão + token mestre), a fila de execução (RunQueue) e o fluxo de eventos SSE."],
  ["src/core/pipeline.ts", "A esteira: orquestra as sete etapas, escolhe os motores e emite os eventos de comando e saída."],
  ["src/core/intake.ts", "Cópia isolada do projeto (snapshot), clone de git endurecido, exclusão de .env reais e de links perigosos."],
  ["src/core/detect.ts", "Descobre linguagens, frameworks, serviços, bancos e como o projeto sobe."],
  ["src/engines/*.ts", "Um arquivo por motor: cada um sabe quando se aplica, qual comando roda e como ler o resultado."],
  ["src/core/docker.ts", "Monta e roda cada container com os limites de segurança; versões das imagens fixas; limpeza por rótulo."],
  ["src/core/environment.ts", "Sobe a aplicação (compose/Dockerfile) ou confere um endereço já no ar."],
  ["src/core/diagnosis.ts", "Transforma achados em nota, veredito e recomendações (as regras desta página)."],
  ["src/core/store.ts", "SQLite (node:sqlite): execuções, eventos, usuários e acessos salvos."],
  ["runner/*.mjs", "O que roda dentro do container do navegador: explorar, varrer, cadastrar/logar e o controle manual."],
];

const SANDBOX = [
  ["Sem privilégios", "Cada container roda com cap-drop ALL e no-new-privileges: nenhuma capability do kernel, nenhuma escalada."],
  ["Não-root", "Usa o mesmo usuário de quem subiu o Hub, não root, então os arquivos gerados não ficam presos."],
  ["Limites de recurso", "Memória (2 GB), CPUs (4) e processos (2048) limitados; um teste descontrolado não derruba a máquina."],
  ["Rede controlada", "Por padrão a bridge do Docker; o que não precisa de internet roda com --network none."],
  ["Descartável", "Todo container sobe com --rm e some ao terminar. Nada é instalado na máquina."],
  ["Limpeza por rótulo", "Tudo que uma análise cria leva o rótulo qahub.run=<id>; a limpeza só remove o que tem esse rótulo."],
];

const RUNNERS = [
  ["explore.mjs", "Testa como um analista faria à mão: monta um roteiro por página e executa cada caso com o cursor visível."],
  ["crawl.mjs", "Percorre as páginas e roda a verificação de acessibilidade (axe-core)."],
  ["signin.mjs", "Faz login com o usuário informado, ou cria a conta pela tela de cadastro quando pedido."],
  ["control.mjs", "Controle manual ao vivo: quando você assume, pausa o robô e repassa seus cliques e teclas à página."],
  ["common.mjs", "Base comum: abre túneis para o front falar com as portas locais, captura de tela e utilidades."],
];

function Flow() {
  return (
    <ol className="docs-flow" aria-label="As sete etapas de uma análise">
      {STAGES.map(([title, body], i) => (
        <li key={title}>
          <span className="docs-flow-num" aria-hidden="true">
            {i + 1}
          </span>
          <div>
            <b>{title}</b>
            <p>{body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Diagram() {
  return (
    <figure className="docs-diagram" aria-label="Diagrama de como as peças do QA Hub se ligam">
      <div className="dg-row">
        <div className="dg-box dg-ui">
          Painel (React)
          <small>onde você dispara e acompanha</small>
        </div>
        <span className="dg-arrow" aria-hidden="true">
          ⇄
        </span>
        <div className="dg-box dg-server">
          Servidor (Hono)
          <small>HTTP + eventos ao vivo (SSE)</small>
        </div>
      </div>
      <span className="dg-down" aria-hidden="true">
        ↓
      </span>
      <div className="dg-box dg-pipeline">
        Pipeline
        <small>orquestra as sete etapas da análise</small>
      </div>
      <div className="dg-row dg-fan">
        <div className="dg-box dg-engine">
          Motores em containers (Docker)
          <small>código, navegador, testador…</small>
        </div>
        <div className="dg-box dg-db">
          Banco (SQLite)
          <small>execuções, eventos, usuários</small>
        </div>
      </div>
      <span className="dg-down" aria-hidden="true">
        ↓
      </span>
      <div className="dg-box dg-report">
        Relatório
        <small>nota, problemas e recomendações</small>
      </div>
      <figcaption className="muted">
        O painel conversa só com o servidor. O servidor guarda tudo no banco, dispara o pipeline e devolve o progresso ao vivo pela mesma conexão. Os motores
        rodam isolados em containers e nunca tocam a sua máquina diretamente.
      </figcaption>
    </figure>
  );
}

// O mapa visual completo: do disparo ao veredito, com os motores e a origem das regras.
function SystemMap() {
  return (
    <figure className="sysmap" aria-label="Mapa completo do processamento, do disparo ao veredito">
      <div className="sm-lane">
        <span className="sm-tag">1 · Entrada</span>
        <div className="sm-cards">
          <div className="sm-card">
            Painel dispara<small>POST /api/runs</small>
          </div>
          <div className="sm-card">
            Fila (RunQueue)<small>uma análise por vez</small>
          </div>
          <div className="sm-card">
            Snapshot<small>cópia isolada do código</small>
          </div>
          <div className="sm-card">
            Detecção<small>linguagem, serviços, banco</small>
          </div>
        </div>
      </div>
      <span className="sm-flow" aria-hidden="true">
        ↓
      </span>
      <div className="sm-lane sm-lane-engines">
        <span className="sm-tag">2 · Motores (cada um num container Docker)</span>
        <div className="sm-grid">
          <div className="sm-engine">
            <b>Semgrep</b>
            <code>semgrep scan --config p/*</code>
            <small>regras Semgrep + OWASP Top Ten</small>
          </div>
          <div className="sm-engine">
            <b>Trivy</b>
            <code>trivy fs --scanners vuln,misconfig</code>
            <small>base de CVEs</small>
          </div>
          <div className="sm-engine">
            <b>Gitleaks</b>
            <code>gitleaks dir/git --redact</code>
            <small>regras de segredos</small>
          </div>
          <div className="sm-engine">
            <b>Hadolint</b>
            <code>hadolint -- Dockerfile</code>
            <small>regras Hadolint + ShellCheck</small>
          </div>
          <div className="sm-engine">
            <b>Projeto</b>
            <code>npm/pnpm/yarn test → JUnit</code>
            <small>testes do próprio projeto</small>
          </div>
          <div className="sm-engine">
            <b>Playwright + axe</b>
            <code>node crawl.mjs</code>
            <small>axe-core + checagens próprias</small>
          </div>
          <div className="sm-engine">
            <b>Testador</b>
            <code>node explore.mjs</code>
            <small>reação visível por ação</small>
          </div>
          <div className="sm-engine">
            <b>Schemathesis</b>
            <code>schemathesis run --checks all</code>
            <small>contrato OpenAPI</small>
          </div>
          <div className="sm-engine">
            <b>k6</b>
            <code>k6 run load.js</code>
            <small>p95 &lt; 800 ms · erro ≤ 1%</small>
          </div>
          <div className="sm-engine">
            <b>OWASP ZAP</b>
            <code>zap-baseline / full / api</code>
            <small>regras de varredura ZAP</small>
          </div>
        </div>
      </div>
      <span className="sm-flow" aria-hidden="true">
        ↓
      </span>
      <div className="sm-lane">
        <span className="sm-tag">3 · Achados → camadas</span>
        <div className="sm-cards">
          <div className="sm-card">
            Cada achado tem gravidade<small>crítico · alto · médio · baixo</small>
          </div>
          <div className="sm-card">
            Agrupado por camada<small>13 camadas com pesos diferentes</small>
          </div>
          <div className="sm-card">
            Nota por camada<small>100 − penalidades</small>
          </div>
        </div>
      </div>
      <span className="sm-flow" aria-hidden="true">
        ↓
      </span>
      <div className="sm-lane sm-lane-verdict">
        <span className="sm-tag">4 · Veredito</span>
        <div className="sm-verdict">
          <span className="sm-v rejected">Reprovado</span>
          <span className="sm-v attention">Requer atenção</span>
          <span className="sm-v approved">Aprovado</span>
          <span className="sm-v inconclusive">Inconclusivo</span>
        </div>
      </div>
    </figure>
  );
}

// Árvore de decisão do veredito (a mesma ordem do diagnosis.ts).
function VerdictTree() {
  return (
    <ol className="vtree" aria-label="Como o veredito é decidido, passo a passo">
      {VERDICT.map(([pergunta, resultado, cls], i) => (
        <li key={resultado + i}>
          <span className="vtree-q">{i < VERDICT.length - 1 ? pergunta : "Nada acima se aplica"}</span>
          <span className={`vtree-r ${cls}`}>
            {i < VERDICT.length - 1 ? "→ se sim: " : "→ "}
            <b>{resultado}</b>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Cartões de ferramenta: nome com link oficial, o que é, e como o Hub usa. */
function ToolList({ tools }: { tools: [string, string, string, string][] }) {
  return (
    <div className="toolcards">
      {tools.map(([name, url, what, use]) => (
        <article className="toolcard" key={name}>
          <a className="toolcard-name" href={url} target="_blank" rel="noreferrer">
            {name}
            <span className="toolcard-site">site oficial</span>
          </a>
          <p className="toolcard-what">{what}</p>
          <p className="toolcard-use">
            <b>No Hub:</b> {use}
          </p>
        </article>
      ))}
    </div>
  );
}

/** Referência exaustiva por motor: imagem, comando completo, limites e todos os sinais → gravidade. */
function DeepRef() {
  return (
    <div className="deepcards">
      {DEEP.map((d) => (
        <article className="deepcard" key={d.nome}>
          <header className="deepcard-head">
            <h3>{d.nome}</h3>
            <code className="deepcard-img" title="Imagem/ferramenta e versão fixa">
              {d.img}
            </code>
          </header>
          <span className="deepcard-label">Comando exato</span>
          <pre className="deepcard-cmd">
            <code>{d.cmd.join("\n")}</code>
          </pre>
          <span className="deepcard-label">Parâmetros e limites</span>
          <dl className="deepcard-lim">
            {d.limites.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <span className="deepcard-label">O que identifica → gravidade</span>
          <ul className="deepcard-detect">
            {d.detecta.map(([sinal, grav]) => (
              <li key={sinal}>
                <span className="deepcard-signal">{sinal}</span>
                <span className="deepcard-sev">{grav}</span>
              </li>
            ))}
          </ul>
          {d.nota && <p className="muted deepcard-note">{d.nota}</p>}
        </article>
      ))}
    </div>
  );
}

export function Docs() {
  const active = useScrollSpy();
  return (
    <main className="docs">
      <a className="back-link" href="#/">
        ← Voltar para as análises
      </a>
      <nav className="docs-toc" aria-label="Índice">
        {TOC.map((g) => (
          <div className="docs-toc-block" key={g.group}>
            <span className="docs-toc-group">{g.group}</span>
            {g.items.map(([id, label]) => (
              <a
                key={id}
                href={`#${id}`}
                aria-current={active === id ? "true" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  scrollToSection(id);
                }}
              >
                {label}
              </a>
            ))}
          </div>
        ))}
      </nav>

      <article className="docs-body">
        <header className="docs-hero">
          <h1>Documentação do QA Hub</h1>
          <p className="docs-lead">
            O QA Hub é uma central de qualidade: você aponta um projeto (pasta, repositório, .zip ou um site já no ar) e ele faz uma bateria de verificações, do
            código à aplicação rodando num navegador de verdade, e entrega um diagnóstico com nota e recomendações.
          </p>
        </header>

        <section id="doc-oque">
          <h2>O que é</h2>
          <p>
            Em vez de rodar à mão cada ferramenta de análise, teste e inspeção, o QA Hub reúne todas numa única esteira. Ele descobre sozinho que tipo de
            projeto está olhando, escolhe o que faz sentido rodar, executa tudo em ambientes isolados e junta o resultado num relatório só. Você acompanha cada
            passo ao vivo, como se estivesse vendo um terminal trabalhar.
          </p>
        </section>

        <section id="doc-como">
          <h2>Como funciona: as sete etapas</h2>
          <p>
            Toda análise percorre, nesta ordem, as etapas abaixo. Dependendo do modo e do projeto, alguma pode ser pulada (um site em produção, por exemplo, não
            é copiado).
          </p>
          <Flow />
        </section>

        <section id="doc-motores">
          <h2>Os motores</h2>
          <p>
            Cada etapa aciona um ou mais motores. Cada motor cuida de um aspecto e roda isolado, publicando seus comandos e sua saída no terminal da análise. O
            detalhamento técnico de cada um (comando e origem das regras) está em <a href="#doc-comandos">Comandos e regras</a>.
          </p>
          <dl className="docs-list">
            {ENGINES.map(([name, body]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="doc-ferramentas">
          <h2>Ferramentas e tecnologias que usamos</h2>
          <p>
            O QA Hub não reinventa a roda: ele junta ferramentas abertas e consagradas, cada uma especialista num assunto, e coordena todas numa esteira só.
            Abaixo, o que cada uma é, o site oficial para você se aprofundar, e o papel dela aqui dentro.
          </p>
          <h3 className="toolcat">Motores de análise</h3>
          <p className="muted">As ferramentas externas que examinam o seu projeto. Cada uma roda isolada num container e devolve achados.</p>
          <ToolList tools={TOOLS_ANALYSIS} />
          <h3 className="toolcat">A plataforma</h3>
          <p className="muted">A base sobre a qual o próprio QA Hub é construído.</p>
          <ToolList tools={TOOLS_STACK} />
          <p className="muted">
            Os comandos exatos de cada motor e de onde saem as regras estão em <a href="#doc-comandos">Comandos e regras</a>.
          </p>
        </section>

        <section id="doc-modos">
          <h2>Os modos de análise</h2>
          <dl className="docs-list">
            {MODES.map(([name, body]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="doc-teste">
          <h2>Usuário de teste</h2>
          <p>
            Para testar telas que só aparecem logado, você não precisa digitar credenciais. Na etapa de dados do teste, marque{" "}
            <b>criar um usuário de teste automaticamente</b>: o Hub gera um e-mail e uma senha, abre a tela de cadastro do próprio app e cria a conta, depois
            usa ela para percorrer as telas internas. Em análise de código, a conta some junto com a cópia descartável do banco; em site em produção, a conta
            criada fica registrada nos passos da análise para você removê-la depois.
          </p>
        </section>

        <section id="doc-acesso">
          <h2>Acesso e permissões</h2>
          <p>O painel tem contas próprias, criadas a partir do primeiro administrador:</p>
          <dl className="docs-list">
            <div>
              <dt>Admin</dt>
              <dd>Faz tudo, inclusive criar e remover outras contas.</dd>
            </div>
            <div>
              <dt>Operador</dt>
              <dd>Dispara e acompanha análises, mas não mexe em contas.</dd>
            </div>
            <div>
              <dt>Leitor</dt>
              <dd>Só acompanha as análises; não inicia novas.</dd>
            </div>
          </dl>
        </section>

        <hr className="docs-divider" />
        <p className="docs-kicker">Por trás das câmeras</p>
        <p className="docs-intro">
          Quando você clica em analisar, o painel só manda um <code>POST /api/runs</code> com as opções. Todo o trabalho acontece no servidor, longe da tela.
          Daqui em diante está documentado esse processamento invisível: o caminho completo, os comandos reais de cada ferramenta, de onde saem as regras, e
          como tudo vira um veredito de aprovar ou reprovar.
        </p>

        <section id="doc-mapa">
          <h2>Mapa completo do processamento</h2>
          <p>Primeiro a visão de alto nível, quem conversa com quem:</p>
          <Diagram />
          <p>
            E o fluxo detalhado, do disparo ao veredito, em quatro fases. Cada motor roda isolado num container Docker e devolve achados; os achados viram nota;
            a nota vira veredito.
          </p>
          <SystemMap />
        </section>

        <section id="doc-comandos">
          <h2>Comandos e de onde saem as regras</h2>
          <p>
            Cada motor é uma ferramenta consagrada rodando com um comando fixo (versões travadas) contra a cópia do projeto ou a aplicação no ar. É daqui que
            vem a resposta para “qual comando roda” e “de onde tira a referência de cada verificação”.
          </p>
          <div className="docs-tablewrap">
            <table className="docs-table">
              <thead>
                <tr>
                  <th>Motor</th>
                  <th>O que faz</th>
                  <th>Comando</th>
                  <th>De onde tira as regras</th>
                  <th>Camada</th>
                  <th>Quando roda</th>
                </tr>
              </thead>
              <tbody>
                {ENGINE_REF.map((e) => (
                  <tr key={e.nome}>
                    <th scope="row">{e.nome}</th>
                    <td>{e.faz}</td>
                    <td>
                      <code>{e.comando}</code>
                    </td>
                    <td>{e.ref}</td>
                    <td>{e.camada}</td>
                    <td>{e.quando}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">
            Além desses, achados de relatórios SARIF importados entram direto, e um pentest com IA (Shannon) pode ser ligado sob autorização. O que cada motor
            encontra é traduzido para português e consolidado antes de contar para a nota.
          </p>
        </section>

        <section id="doc-parametros">
          <h2>Tudo: comandos exatos e parâmetros de cada motor</h2>
          <p>
            A referência completa, sem resumir. Para cada motor: a imagem com a versão travada, o <b>comando exato</b> com todos os parâmetros como ele roda
            dentro do container, os limites (tempo, memória, rede) e <b>todos os sinais</b> que o motor usa para apontar um problema, com a gravidade que cada
            um vira. Tudo vem do código real dos motores — se mudar lá, muda aqui.
          </p>
          <p className="muted">
            Os valores entre <code>&lt;…&gt;</code> são preenchidos na hora (a URL do alvo, os Dockerfiles encontrados, a especificação OpenAPI). O “modo
            profundo” aumenta os limites, como anotado em cada caso.
          </p>
          <DeepRef />
        </section>

        <section id="doc-nota">
          <h2>Como os achados viram nota</h2>
          <p>
            Todo achado tem uma <b>gravidade</b>. Cada camada começa com 100 pontos e perde pontos conforme o que foi encontrado nela. Para muitos problemas
            pequenos não pesarem como um grave, a perda de cada gravidade tem um teto por camada.
          </p>
          <div className="score-tables">
            <div>
              <h3>Quanto cada problema tira</h3>
              <table className="docs-table">
                <thead>
                  <tr>
                    <th>Gravidade</th>
                    <th>Tira</th>
                    <th>Teto por camada</th>
                  </tr>
                </thead>
                <tbody>
                  {PENALTIES.map(([sev, p, cap]) => (
                    <tr key={sev}>
                      <th scope="row">{sev}</th>
                      <td>{p}</td>
                      <td>{cap}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">Nota da camada = 100 − (soma das penalidades, cada uma limitada ao seu teto).</p>
            </div>
            <div>
              <h3>Peso de cada camada na média</h3>
              <dl className="docs-list">
                {WEIGHTS.map(([peso, camadas]) => (
                  <div key={peso}>
                    <dt>{peso}</dt>
                    <dd>{camadas}</dd>
                  </div>
                ))}
              </dl>
              <p className="muted">A nota geral é a média das camadas avaliadas, ponderada por esses pesos.</p>
            </div>
          </div>
          <p>
            Duas travas impedem que uma média boa esconda um problema sério: se houver <b>qualquer problema crítico</b>, a nota geral não passa de <b>49</b>; se
            houver <b>qualquer problema alto</b>, não passa de <b>79</b>.
          </p>
          <p>
            <b>Cobertura:</b> quanto do que deveria ser avaliado realmente foi. Se um motor que se aplicava não concluiu, aquela camada entra como “sem
            resultado” e derruba a cobertura. Abaixo de 50% de cobertura, o Hub não arrisca um veredito.
          </p>
        </section>

        <section id="doc-veredito">
          <h2>Aprovar ou reprovar: a árvore de decisão</h2>
          <p>Com a nota, as gravidades e a cobertura em mãos, o veredito sai desta sequência de perguntas, nesta ordem exata. A primeira que bate decide.</p>
          <VerdictTree />
          <dl className="docs-list">
            <div>
              <dt>Aprovado</dt>
              <dd>Sem críticos nem altos, nota ≥ 80, cobertura suficiente e nenhuma camada ficou sem resultado.</dd>
            </div>
            <div>
              <dt>Requer atenção</dt>
              <dd>Funciona, mas há problema alto, nota entre 50 e 79, ou alguma camada não pôde ser avaliada.</dd>
            </div>
            <div>
              <dt>Reprovado</dt>
              <dd>Há problema crítico, ou a nota ficou abaixo de 50.</dd>
            </div>
            <div>
              <dt>Inconclusivo</dt>
              <dd>Não deu para avaliar o suficiente (cobertura abaixo de 50% ou sem nota). Não é aprovação nem reprovação; faltou base.</dd>
            </div>
          </dl>
        </section>

        <section id="doc-fila">
          <h2>A fila de execução</h2>
          <p>
            O servidor roda <b>uma análise por vez</b>. Cada pedido entra numa fila (<code>RunQueue</code>): o primeiro vira a execução ativa, os outros
            esperam. Isso evita que duas análises disputem Docker, memória e portas ao mesmo tempo.
          </p>
          <ul className="docs-ul">
            <li>
              <b>Enfileirar:</b> <code>POST /api/runs</code> grava a execução como “na fila” e devolve o id na hora. Você já pode abrir a página dela.
            </li>
            <li>
              <b>Cancelar:</b> se estiver ativa, um <code>AbortController</code> interrompe tudo (containers inclusos); se ainda estiver esperando, sai da fila.
            </li>
            <li>
              <b>Reinício do servidor:</b> ao desligar, a ativa é suspensa e volta para a fila gravada; quando o servidor sobe de novo, recomeça. É por isso que
              fechar a aba ou reiniciar não perde a análise.
            </li>
          </ul>
        </section>

        <section id="doc-isolamento">
          <h2>Cópia e isolamento</h2>
          <p>
            O projeto <b>nunca</b> é analisado no lugar original. Antes de tudo, ele é copiado para uma área de trabalho isolada (<code>snapshot</code>), e é
            essa cópia que os containers enxergam. O original não é alterado nem montado em lugar nenhum. Durante a cópia, por segurança, ficam de fora:
          </p>
          <ul className="docs-ul">
            <li>
              <b>Arquivos .env reais</b> (valores de produção), a menos que você peça; exemplos como <code>.env.example</code> passam.
            </li>
            <li>
              <b>Links simbólicos que apontam para fora do projeto</b>, senão exporiam arquivos da sua máquina ao container.
            </li>
            <li>
              <b>Pastas pesadas e geradas</b> (<code>node_modules</code>, <code>dist</code>, caches…).
            </li>
          </ul>
          <p>
            Quando a origem é um endereço Git, o clone é endurecido: sem executar hooks, sem submódulos, sem protocolos perigosos e sem pedir senha no terminal.
            Em site em produção não há cópia; o alvo é a própria URL.
          </p>
        </section>

        <section id="doc-sandbox">
          <h2>O sandbox: cada ferramenta num container</h2>
          <p>
            Nenhuma ferramenta roda direto na máquina. Cada motor sobe num container Docker próprio, descartável e com versão fixa. As verificações estáticas
            rodam até três ao mesmo tempo; o resto, em sequência.
          </p>
          <dl className="docs-list">
            {SANDBOX.map(([name, body]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="doc-navegador">
          <h2>Dentro do navegador</h2>
          <p>
            O motor de navegador roda um Chromium de verdade (via Playwright) dentro da imagem <code>qahub/browser</code>. Estes scripts dirigem esse navegador:
          </p>
          <dl className="docs-list">
            {RUNNERS.map(([name, body]) => (
              <div key={name}>
                <dt>
                  <code>{name}</code>
                </dt>
                <dd>{body}</dd>
              </div>
            ))}
          </dl>
          <p>É daqui que vêm os prints e o vídeo ao vivo da aba “Ao vivo no navegador”, e é aqui que o usuário de teste é criado pela tela de cadastro.</p>
        </section>

        <section id="doc-eventos">
          <h2>Como tudo chega ao vivo (SSE)</h2>
          <p>
            Cada passo vira um <b>evento</b> gravado no banco: início de etapa, um comando começando, cada lote de saída, um comando terminando com seu código,
            um print novo, um achado. O painel abre uma conexão <b>SSE</b> em <code>GET /api/runs/:id/events</code> e o servidor envia os eventos novos a cada
            meio segundo, numerados em sequência.
          </p>
          <p>
            Como cada evento tem número e fica gravado, a conexão pode cair e voltar <b>sem perder nada</b>: o painel só pede “do número tal em diante”.
            Terminada a análise, o servidor manda um evento de encerramento. É esse fluxo que alimenta o terminal, o mapa do processo e os contadores, todos
            lendo os mesmos eventos.
          </p>
        </section>

        <section id="doc-segredos">
          <h2>Segredos nunca vão para a tela</h2>
          <p>
            Senhas, cabeçalhos de autenticação, variáveis do <code>qahub.yaml</code> e a senha do usuário de teste passam por um <b>redator</b> antes de
            qualquer coisa ir para o terminal, os logs ou o relatório: cada segredo é trocado por <code>•••</code>. O arquivo com as credenciais do teste é
            gravado com permissão restrita (<code>0600</code>) e apagado ao fim da execução.
          </p>
        </section>

        <section id="doc-modulos">
          <h2>Mapa dos módulos</h2>
          <p>Onde cada peça do processamento mora, para quem for mexer no código. A stack é TypeScript rodando direto no Node 24.</p>
          <dl className="docs-list">
            {MODULES.map(([name, body]) => (
              <div key={name}>
                <dt>
                  <code>{name}</code>
                </dt>
                <dd>{body}</dd>
              </div>
            ))}
          </dl>
        </section>
      </article>
    </main>
  );
}
