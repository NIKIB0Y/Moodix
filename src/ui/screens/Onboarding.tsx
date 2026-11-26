import { useEffect, useState } from "react";
import { useStore } from "../../store/store";
import { useActions } from "../actions";
import { Orb } from "../kit";
import type { Mood } from "../../core/types";

const CYCLE: Mood[] = ["calm", "balanced", "stressed", "low", "energised"];

/** First run: muted canvas, one orb, one line, two pills. */
export function Onboarding() {
  const { loadDemo } = useStore();
  const actions = useActions();
  const [i, setI] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % CYCLE.length), 2400);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="mx-onboarding">
      <div className="mx-onboarding__stage halo-blur-in">
        <Orb mood={CYCLE[i]} size={150} label="Moodix" />
        <h1 className="halo-display">Know your state<br />before you trade.</h1>
        <p>Moodix reads your Garmin health data, learns your own baselines, and shows how your sleep, HRV and stress line up with your trading results.</p>
      </div>
      <div className="mx-onboarding__actions">
        <button className="halo-btn halo-btn--white halo-btn--block" onClick={actions.pickFiles}>Import Garmin data</button>
        <button className="halo-btn halo-btn--dark halo-btn--block" disabled={busy} onClick={async () => { setBusy(true); await loadDemo(); }}>Explore with demo data</button>
        <span>Everything stays on this computer. Moodix never places trades.</span>
      </div>
    </div>
  );
}
