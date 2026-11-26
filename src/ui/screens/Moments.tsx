import type { Insight } from "../../core/insights";
import { go } from "../actions";

/** Insight cards over "photography" (gradient stand-ins). Text sits on imagery, so it is white. */
export function Moments({ insights, limit = 4, columns }: { insights: Insight[]; limit?: number; columns?: number }) {
  const list = insights.slice(0, limit);
  if (!list.length) return null;
  return (
    <div className="mx-moments" style={columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}>
      {list.map((i) => (
        <button key={i.id} className={`mx-moment ph-${i.scene}`} onClick={() => i.route && go(i.route)} title={i.detail}>
          <span className="mx-moment__tone" data-tone={i.tone}>{i.tone === "good" ? "+" : i.tone === "bad" ? "−" : "·"}</span>
          <span className="mx-moment__text">
            <small>{i.eyebrow}</small>
            {i.title}
            {i.detail && <em>{i.detail}</em>}
          </span>
        </button>
      ))}
    </div>
  );
}
