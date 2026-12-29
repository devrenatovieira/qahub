import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";

/** Definidas pelo QA Hub; um exemplo não pode mudar onde a aplicação escuta nem como o container funciona. */
const RESERVED = new Set(["PATH", "HOME", "PORT", "HOST", "HOSTNAME", "NODE_ENV", "NODE_OPTIONS", "CI"]);
const EXAMPLES = [".env.example", ".env.sample", ".env.template", ".env.dist"];

/** Valores documentados pelo projeto nos arquivos de exemplo. Os do módulo prevalecem sobre os da raiz. */
export async function exampleEnv(root: string, servicePath: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const dir of new Set([root, path.join(root, servicePath)])) {
    for (const name of EXAMPLES) {
      const text = await readFile(path.join(dir, name), "utf8").catch(() => null);
      if (text === null) continue;
      for (const [key, value] of Object.entries(parseEnv(text))) if (value && !RESERVED.has(key)) found[key] = value;
      break;
    }
  }
  return found;
}
