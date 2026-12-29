FROM mcr.microsoft.com/playwright:v1.66.1-noble
WORKDIR /runner
RUN npm init -y >/dev/null && npm install --no-audit --no-fund playwright@1.66.1 @axe-core/playwright@4.14.1 && chmod -R a+rX /runner
COPY common.mjs crawl.mjs explore.mjs pdf.mjs signin.mjs control.mjs ./
CMD ["node", "crawl.mjs"]
