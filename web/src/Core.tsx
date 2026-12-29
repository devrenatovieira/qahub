import { LAYER_LABELS, type Layer, type LayerScore, type Severity } from "../../src/core/types.ts";
import { problems, worst } from "./process.ts";

/** A espessura do estrato segue o peso da camada na nota. */
const THICKNESS: Record<Layer, number> = {
  architecture: 1,
  code: 1,
  tests: 2,
  sast: 2,
  dependencies: 1.5,
  secrets: 2,
  infra: 1,
  database: 1,
  api: 2,
  ui: 1.5,
  accessibility: 1,
  performance: 1.5,
  dast: 1.5,
};
/** Do que a pessoa vê até o que sustenta tudo, como em um corte do terreno. */
export const ORDER: Layer[] = [
  "ui",
  "accessibility",
  "performance",
  "api",
  "dast",
  "database",
  "code",
  "tests",
  "sast",
  "secrets",
  "dependencies",
  "infra",
  "architecture",
];

const note = (n: number) => (n === 0 ? "sem problemas" : n === 1 ? "1 problema" : `${n} problemas`);

export function Core({
  layers,
  busy,
  live,
  settled,
  selected,
  onSelect,
  ready,
}: {
  layers: LayerScore[];
  busy?: Set<Layer>;
  /** Problemas já encontrados durante a execução, antes de existir nota. */
  live?: Map<Layer, Record<Severity, number>>;
  /** Camadas em que nenhuma ferramenta ainda vai rodar. */
  settled?: Set<Layer>;
  selected?: Layer | null;
  onSelect?: (l: Layer | null) => void;
  /** Durante a análise, só as camadas que já têm resultado abrem. */
  ready?: Set<Layer>;
}) {
  return (
    <ol className="core" aria-label="Camadas do projeto, da interface até a base">
      {ORDER.map((layer) => {
        const l = layers.find((x) => x.layer === layer);
        const working = busy?.has(layer);
        const counts = l ? (l.score === null ? undefined : l.counts) : live?.get(layer);
        const state = working ? "busy" : counts ? worst(counts) : "none";
        const text = working ? "analisando" : counts ? note(problems(counts)) : l || settled?.has(layer) ? "não avaliada" : "aguardando";
        return (
          <li key={layer} data-node={`l:${layer}`} style={{ flexGrow: THICKNESS[layer] }}>
            <button
              type="button"
              aria-pressed={selected === layer}
              disabled={!onSelect || (ready && !ready.has(layer))}
              onClick={() => onSelect?.(selected === layer ? null : layer)}
            >
              <span className={`stratum ${state}`} aria-hidden="true" />
              <span className="core-name">{LAYER_LABELS[layer]}</span>
              <span className="core-score">{l?.score ?? ""}</span>
              <span className="core-note">
                {text}
                {l?.state === "partial" ? ", parcial" : ""}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
