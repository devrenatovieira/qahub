import { describe, expect, it } from "vitest";
import { sanitizeCompose, UnsafeComposeError } from "../src/core/environment.ts";

const ROOT = "/tmp/projeto";
const service = (extra: Record<string, unknown>) => ({ services: { web: { image: "nginx", ...extra } } });
const clean = (doc: unknown) => sanitizeCompose(doc, ROOT, "abc");

describe("compose de terceiros", () => {
  it.each([
    ["privileged", { privileged: true }],
    ["capabilities", { cap_add: ["SYS_ADMIN"] }],
    ["dispositivos", { devices: [{ source: "/dev/sda" }] }],
    ["pid do host", { pid: "host" }],
    ["rede do host", { network_mode: "host" }],
    ["rede de outro container", { network_mode: "container:fh_database" }],
    ["socket do docker", { volumes: [{ type: "bind", source: "/var/run/docker.sock", target: "/s" }] }],
    ["pasta vizinha com prefixo igual", { volumes: [{ type: "bind", source: "/tmp/projeto-secreto", target: "/s" }] }],
    ["subida de diretório", { volumes: [{ type: "bind", source: "/tmp/projeto/../../etc", target: "/s" }] }],
    ["contexto de build externo", { build: { context: "/home" } }],
    ["build com rede do host", { build: { context: ROOT, network: "host" } }],
    ["env_file externo", { env_file: [{ path: "/home/u/.ssh/id_ed25519" }] }],
    ["security_opt", { security_opt: ["seccomp:unconfined"] }],
  ])("recusa %s", (_nome, extra) => {
    expect(() => clean(service(extra))).toThrow(UnsafeComposeError);
  });

  it("recusa volumes externos, driver_opts e segredos fora do projeto", () => {
    expect(() => clean({ ...service({}), volumes: { dados: { external: true } } })).toThrow(UnsafeComposeError);
    expect(() => clean({ ...service({}), volumes: { dados: { driver_opts: { device: "/", o: "bind" } } } })).toThrow(UnsafeComposeError);
    expect(() => clean({ ...service({}), secrets: { s: { file: "/etc/shadow" } } })).toThrow(UnsafeComposeError);
  });

  it("isola um compose comum e lembra as portas", () => {
    const { document, ports } = clean({
      ...service({
        container_name: "loja",
        ports: [{ target: 3000, published: "3000" }],
        networks: { minha: null },
        privileged: false,
        volumes: [
          { type: "bind", source: `${ROOT}/db`, target: "/x" },
          { type: "volume", source: "dados", target: "/y" },
        ],
      }),
      volumes: { dados: { name: "dados-reais" } },
    });
    const web = (document.services as Record<string, Record<string, unknown>>).web;
    expect(web).not.toHaveProperty("ports");
    expect(web).not.toHaveProperty("container_name");
    expect(web).not.toHaveProperty("networks");
    expect(ports).toEqual({ web: [3000] });
    // Sem o nome original, o compose cria um volume novo em vez de abrir o existente.
    expect(document.volumes).toEqual({ dados: { labels: { "qahub.run": "abc" } } });
  });
});
