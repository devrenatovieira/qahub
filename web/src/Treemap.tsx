import { useEffect, useMemo, useState } from "react";
import { type Finding, LAYER_LABELS, type Layer, SEVERITY_LABELS, type Severity } from "../../src/core/types.ts";

// Peso por severidade: mesma escala das penalidades do diagnóstico, para que a
// área de cada bloco reflita o quanto aquilo pesa (crítico domina a tela).
const WEIGHT: Record<Severity, number> = { critical: 45, high: 18, medium: 6, low: 1.5, info: 0 };
const SEV_ORDER: Severity[] = ["critical", "high", "medium", "low"];
type Metric = "weight" | "count";

// Tela virtual com proporção 16:10 (o container usa o mesmo aspect-ratio), para
// que o squarify produza blocos próximos de quadrados.
const W = 160;
const H = 100;
const AREA = W * H;

type Rect = { x: number; y: number; w: number; h: number };
type Item = { key: string; value: number };
type Placed = Item & Rect;

/** Treemap squarified (Bruls, Huizing, van Wijk). Áreas proporcionais a value. */
function squarify(items: Item[], rect: Rect): Placed[] {
  const sorted = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value);
  const total = sorted.reduce((s, i) => s + i.value, 0);
  if (total <= 0) return [];
  const scale = (rect.w * rect.h) / total;
  const queue = sorted.map((i) => ({ ...i, area: i.value * scale }));
  const out: Placed[] = [];
  let { x, y, w, h } = rect;
  let row: (Item & { area: number })[] = [];

  const worst = (cells: typeof row, side: number): number => {
    const areas = cells.map((c) => c.area);
    const sum = areas.reduce((a, b) => a + b, 0);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    const s2 = side * side;
    return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min));
  };

  const flush = () => {
    const sum = row.reduce((a, c) => a + c.area, 0);
    if (w >= h) {
      const cw = sum / h;
      let oy = y;
      for (const c of row) {
        const ch = c.area / cw;
        out.push({ key: c.key, value: c.value, x, y: oy, w: cw, h: ch });
        oy += ch;
      }
      x += cw;
      w -= cw;
    } else {
      const ch = sum / w;
      let ox = x;
      for (const c of row) {
        const cw = c.area / ch;
        out.push({ key: c.key, value: c.value, x: ox, y, w: cw, h: ch });
        ox += cw;
      }
      y += ch;
      h -= ch;
    }
  };

  for (const item of queue) {
    if (row.length === 0) {
      row = [item];
      continue;
    }
    const side = Math.min(w, h);
    if (worst([...row, item], side) <= worst(row, side)) {
      row.push(item);
    } else {
      flush();
      row = [item];
    }
  }
  if (row.length) flush();
  return out;
}

type Cell = { key: string; layer: Layer; severity: Severity; count: number } & Rect;
type Label = { layer: Layer } & Pick<Rect, "x" | "y" | "w">;
type Model = { cells: Cell[]; labels: Label[]; totals: Record<Severity, number> };

function build(findings: Finding[], metric: Metric): Model {
  const byLayer = new Map<Layer, Map<Severity, number>>();
  const totals: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) {
    if (f.severity === "info") continue;
    const sevs = byLayer.get(f.layer) ?? new Map<Severity, number>();
    sevs.set(f.severity, (sevs.get(f.severity) ?? 0) + 1);
    byLayer.set(f.layer, sevs);
    totals[f.severity] += 1;
  }
  const val = (sev: Severity, count: number) => (metric === "count" ? count : WEIGHT[sev] * count);
  const layerItems = [...byLayer.entries()]
    .map(([layer, sevs]) => ({ layer, sevs, value: [...sevs].reduce((s, [sev, c]) => s + val(sev, c), 0) }))
    .filter((i) => i.value > 0);
  const layerRects = squarify(
    layerItems.map((i) => ({ key: i.layer, value: i.value })),
    { x: 0, y: 0, w: W, h: H },
  );

  const cells: Cell[] = [];
  const labels: Label[] = [];
  for (const lr of layerRects) {
    const li = layerItems.find((i) => i.layer === lr.key);
    if (!li) continue;
    const sevItems = SEV_ORDER.filter((sev) => (li.sevs.get(sev) ?? 0) > 0).map((sev) => {
      const count = li.sevs.get(sev) ?? 0;
      return { key: `${li.layer}:${sev}`, sev, count, value: val(sev, count) };
    });
    const sevRects = squarify(
      sevItems.map((s) => ({ key: s.key, value: s.value })),
      lr,
    );
    for (const sr of sevRects) {
      const si = sevItems.find((s) => s.key === sr.key);
      if (!si) continue;
      cells.push({ key: sr.key, layer: li.layer, severity: si.sev, count: si.count, x: sr.x, y: sr.y, w: sr.w, h: sr.h });
    }
    if (lr.w * lr.h > AREA * 0.04) labels.push({ layer: li.layer, x: lr.x, y: lr.y, w: lr.w });
  }
  return { cells, labels, totals };
}

const pct = (v: number, total: number) => `${(v / total) * 100}%`;

function Grid({
  model,
  selected,
  hover,
  setHover,
  onPick,
}: {
  model: Model;
  selected: Layer | null;
  hover: Layer | null;
  setHover: (l: Layer | null) => void;
  onPick: (l: Layer) => void;
}) {
  return (
    <div className="treemap">
      {model.cells.map((c) => (
        <button
          key={c.key}
          type="button"
          className={`tcell sev-${c.severity}`}
          style={{ left: pct(c.x, W), top: pct(c.y, H), width: pct(c.w, W), height: pct(c.h, H), opacity: hover && hover !== c.layer ? 0.3 : 1 }}
          aria-pressed={selected === c.layer}
          title={`${LAYER_LABELS[c.layer]} — ${SEVERITY_LABELS[c.severity]}: ${c.count} ${c.count === 1 ? "problema" : "problemas"}. Clique para abrir.`}
          onMouseEnter={() => setHover(c.layer)}
          onMouseLeave={() => setHover(null)}
          onFocus={() => setHover(c.layer)}
          onBlur={() => setHover(null)}
          onClick={() => onPick(c.layer)}
        >
          {c.w * c.h > AREA * 0.012 ? <span className="tcount">{c.count}</span> : null}
        </button>
      ))}
      {model.labels.map((l) => (
        <span key={l.layer} className="tlabel" style={{ left: pct(l.x, W), top: pct(l.y, H), maxWidth: pct(l.w, W) }}>
          {LAYER_LABELS[l.layer]}
        </span>
      ))}
    </div>
  );
}

function Toggle({ metric, onChange }: { metric: Metric; onChange: (m: Metric) => void }) {
  return (
    <fieldset className="seg">
      <legend className="sr-only">Como medir o tamanho dos blocos</legend>
      <button type="button" aria-pressed={metric === "weight"} onClick={() => onChange("weight")}>
        Por gravidade
      </button>
      <button type="button" aria-pressed={metric === "count"} onClick={() => onChange("count")}>
        Por quantidade
      </button>
    </fieldset>
  );
}

function Legend({ totals }: { totals: Record<Severity, number> }) {
  return (
    <div className="treemap-legend" aria-hidden="true">
      {SEV_ORDER.map((sev) => (
        <span key={sev}>
          <i className={`sev-${sev}`} />
          {SEVERITY_LABELS[sev]} {totals[sev]}
        </span>
      ))}
    </div>
  );
}

export function Treemap({ findings, selected, onSelect }: { findings: Finding[]; selected: Layer | null; onSelect: (l: Layer) => void }) {
  const [metric, setMetric] = useState<Metric>("weight");
  const [full, setFull] = useState(false);
  const [hover, setHover] = useState<Layer | null>(null);
  const model = useMemo(() => build(findings, metric), [findings, metric]);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFull(false);
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [full]);

  if (model.cells.length === 0) return <p className="muted treemap-empty">Nenhum problema para priorizar nesta execução. Nada a mapear.</p>;

  return (
    <div className="treemap-wrap">
      <div className="treemap-controls">
        <Toggle metric={metric} onChange={setMetric} />
        <button type="button" className="quiet treemap-expand" onClick={() => setFull(true)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
            <path d="M9 3H5a2 2 0 0 0-2 2v4M15 3h4a2 2 0 0 1 2 2v4M9 21H5a2 2 0 0 1-2-2v-4M15 21h4a2 2 0 0 0 2-2v-4" />
          </svg>
          Tela cheia
        </button>
      </div>
      <Grid model={model} selected={selected} hover={hover} setHover={setHover} onPick={onSelect} />
      <Legend totals={model.totals} />

      {full && (
        <div className="treemap-fs" role="dialog" aria-modal="true" aria-label="Mapa de severidade em tela cheia">
          <div className="treemap-fs-bar">
            <strong>Mapa de severidade</strong>
            <Toggle metric={metric} onChange={setMetric} />
            <button type="button" className="quiet treemap-close" onClick={() => setFull(false)}>
              Fechar ✕
            </button>
          </div>
          <div className="treemap-fs-stage">
            <Grid
              model={model}
              selected={selected}
              hover={hover}
              setHover={setHover}
              onPick={(l) => {
                setFull(false);
                onSelect(l);
              }}
            />
          </div>
          <Legend totals={model.totals} />
        </div>
      )}
    </div>
  );
}
