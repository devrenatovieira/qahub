// O que os roteiros do navegador têm em comum.
import { renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { hide } from "./signin.mjs";

export const OUT = process.env.OUT ?? "/out";

/**
 * Em localhost o navegador se comporta como na máquina de quem desenvolve: sem forçar HTTPS, com service workers
 * e com as chamadas que o front-end faz para outras portas locais.
 */
export async function openTunnels() {
  for (const { host, port } of JSON.parse(process.env.TUNNELS ?? "[]")) {
    const server = net.createServer((client) => {
      const upstream = net.connect(port, host);
      client.pipe(upstream).pipe(client);
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(port, "localhost", resolve));
  }
}

let frame = 0;
/** Transmite o que o navegador mostra; a troca atômica evita que o painel leia uma imagem pela metade. */
export async function broadcast(context, page) {
  const cdp = await context.newCDPSession(page);
  let latest = null;
  let waiting = false;
  // O navegador só manda quadros quando algo muda, então o último nunca pode ser descartado.
  const write = () => {
    waiting = false;
    try {
      const temporary = `${OUT}/live-${++frame % 4}.tmp`;
      writeFileSync(temporary, latest);
      renameSync(temporary, `${OUT}/live.jpg`);
    } catch {
      // O acompanhamento visual não pode interromper o teste.
    }
  };
  cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    latest = Buffer.from(data, "base64");
    if (!waiting) setTimeout(write, 120);
    waiting = true;
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 844 });
}

export const view = (url, device, action) => console.log(hide(`VIEW ${JSON.stringify({ url, device, action })}`));
