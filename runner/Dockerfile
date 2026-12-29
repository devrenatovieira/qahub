FROM mcr.microsoft.com/playwright:v1.66.1-noble
WORKDIR /runner
RUN npm init -y >/dev/null && npm install --no-audit --no-fund playwright@1.66.1 @axe-core/playwright@4.14.1 && chmod -R a+rX /runner
COPY common.mjs crawl.mjs explore.mjs pdf.mjs signin.mjs control.mjs ./
# Roda como usuário sem privilégios (a imagem base do Playwright já traz o pwuser, uid 1000).
# Em produção o QA Hub ainda força --user/--cap-drop ALL; isto é defesa em profundidade.
USER pwuser
CMD ["node", "crawl.mjs"]
