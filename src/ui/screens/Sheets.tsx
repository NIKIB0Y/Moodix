import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { useActions } from "../actions";
import { Field, Segmented, Sheet, Slider, Switch } from "../controls";
import { guessTradeMapping, multiplierFor, parseNumber, rowsToTrades, type TradeField, type TradeMapping } from "../../importers/csv";
import type { PendingTradeCSV } from "../../importers";
import { money, plural } from "../../core/format";
import { today } from "../../core/stats";
import type { Side } from "../../core/types";

/* ---------------- Check-in ---------------- */
export function CheckInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { checkins, saveCheckIn } = useStore();
  const a = useAnalytics();
  const actions = useActions();
  const existing = checkins.find((c) => c.date === today());
  const [focus, setFocus] = useState(60);
  const [calm, setCalm] = useState(60);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!open) return;
    setFocus(existing?.focus ?? 60);
    setCalm(existing?.calm ?? 60);
    setNote(existing?.note ?? "");
  }, [open, existing]);
  const save = async () => {
    await saveCheckIn({ date: today(), focus, calm, note: note.trim() || undefined });
    onClose();
    actions.toast("Checked in. Your Moodix index now includes how you feel.");
  };
  return (
    <Sheet open={open} onClose={onClose} title="Check in" onDone={save} doneLabel="Save check-in">
      <div className="mx-form">
        <p className="mx-lead">Your watch knows your body. Only you know your head. This nudges today's index by up to 6 points.</p>
        <Field label={`How focused do you feel? ${focus}`}><Slider label="Focus" value={focus} onChange={setFocus} /></Field>
        <Field label={`How calm do you feel? ${calm}`}><Slider label="Calm" value={calm} onChange={setCalm} /></Field>
        <Field label="Anything on your mind?"><input className="halo-field" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note" maxLength={200} /></Field>
        {a.todayReadiness && <span className="mx-foot">Body only: {Math.round(a.todayReadiness.score)}.</span>}
      </div>
    </Sheet>
  );
}

/* ---------------- Log a trade ---------------- */
export function LogTradeSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { addTrades, isDemo } = useStore();
  const actions = useActions();
  const [symbol, setSymbol] = useState("");
  const [side, setSide] = useState<Side>("long");
  const [qty, setQty] = useState("1");
  const [entry, setEntry] = useState("");
  const [exit, setExit] = useState("");
  const [pnl, setPnl] = useState("");
  const [time, setTime] = useState("");
  const [plan, setPlan] = useState(true);
  useEffect(() => {
    if (!open) return;
    const now = new Date();
    setSymbol(""); setSide("long"); setQty("1"); setEntry(""); setExit(""); setPnl(""); setPlan(true);
    setTime(`${today()}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`);
  }, [open]);
  const q = parseNumber(qty), e = parseNumber(entry), x = parseNumber(exit), p = parseNumber(pnl);
  const computed = p ?? (q !== undefined && e !== undefined && x !== undefined ? (x - e) * q * multiplierFor(symbol) * (side === "long" ? 1 : -1) : undefined);
  const valid = symbol.trim() && computed !== undefined && time;
  const save = async () => {
    if (!valid) return;
    await addTrades([{
      id: `manual-${Date.now().toString(36)}`, openedAt: `${time}:00`, symbol: symbol.trim().toUpperCase(), side, qty: Math.abs(q ?? 1),
      entry: e, exit: x, pnl: Math.round(computed! * 100) / 100, followedPlan: plan, source: "manual",
    }]);
    onClose();
    actions.toast(`Logged ${symbol.toUpperCase()} ${money(computed!, { sign: true, cents: true })}.`);
  };
  return (
    <Sheet open={open} onClose={onClose} title="Log a trade" onDone={save} doneLabel="Save trade" doneDisabled={!valid}>
      {isDemo && <DemoNotice />}
      <form className="mx-form mx-form--grid" onSubmit={(ev) => { ev.preventDefault(); save(); }}>
        <Field label="Symbol"><input className="halo-field" value={symbol} onChange={(ev) => setSymbol(ev.target.value)} placeholder="ES, NQ, AAPL…" autoFocus /></Field>
        <Field label="Side"><Segmented label="Side" value={side} onChange={setSide} options={[{ value: "long", label: "Long" }, { value: "short", label: "Short" }]} /></Field>
        <Field label="Quantity"><input className="halo-field" inputMode="decimal" value={qty} onChange={(ev) => setQty(ev.target.value)} /></Field>
        <Field label="Time"><input className="halo-field" type="datetime-local" value={time} onChange={(ev) => setTime(ev.target.value)} /></Field>
        <Field label="Entry price"><input className="halo-field" inputMode="decimal" value={entry} onChange={(ev) => setEntry(ev.target.value)} /></Field>
        <Field label="Exit price"><input className="halo-field" inputMode="decimal" value={exit} onChange={(ev) => setExit(ev.target.value)} /></Field>
        <Field label="Net P&L" hint={p === undefined && computed !== undefined ? `From prices: ${money(computed, { sign: true, cents: true })}${multiplierFor(symbol) > 1 ? ` (×${multiplierFor(symbol)} per point)` : ""}` : "Leave empty to work it out from the prices"}>
          <input className="halo-field" inputMode="decimal" value={pnl} onChange={(ev) => setPnl(ev.target.value)} placeholder={computed !== undefined && p === undefined ? computed.toFixed(2) : ""} />
        </Field>
        <Field label="Followed my plan"><Switch label="Followed my plan" checked={plan} onChange={setPlan} /></Field>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

/* ---------------- CSV column mapping ---------------- */
const FIELDS: { key: TradeField; label: string; required?: boolean }[] = [
  { key: "openedAt", label: "Date / time", required: true },
  { key: "symbol", label: "Symbol" },
  { key: "side", label: "Side" },
  { key: "qty", label: "Quantity" },
  { key: "entry", label: "Entry price" },
  { key: "exit", label: "Exit price" },
  { key: "pnl", label: "P&L" },
  { key: "fees", label: "Fees" },
  { key: "closedAt", label: "Close time" },
];

export function TradeCsvSheet({ file, onClose }: { file?: PendingTradeCSV; onClose: () => void }) {
  const { addTrades, isDemo } = useStore();
  const actions = useActions();
  const [map, setMap] = useState<TradeMapping>({});
  useEffect(() => { if (file) setMap(guessTradeMapping(file.rows[0] ?? [])); }, [file]);
  const header = file?.rows[0] ?? [];
  const result = useMemo(() => (file ? rowsToTrades(file.rows, map) : { trades: [], skipped: [] }), [file, map]);
  const ok = map.openedAt !== undefined && (map.pnl !== undefined || (map.entry !== undefined && map.exit !== undefined)) && result.trades.length > 0;
  const total = result.trades.reduce((s, t) => s + t.pnl, 0);
  const save = async () => {
    const r = await addTrades(result.trades);
    onClose();
    actions.toast(`${plural(r.added, "trade")} imported${r.duplicates ? `, ${r.duplicates} already there` : ""}${result.skipped.length ? `, ${result.skipped.length} rows skipped` : ""}.`);
  };
  return (
    <Sheet open={!!file} onClose={onClose} title={file ? `Import ${file.name}` : "Import"} width={760} onDone={save} doneLabel="Import trades" doneDisabled={!ok}>
      {isDemo && <DemoNotice />}
      <p className="mx-lead">Check which column is which. Moodix needs a date and either a P&L column or entry and exit prices.</p>
      <div className="mx-mapping">
        {FIELDS.map((f) => (
          <Field key={f.key} label={f.label + (f.required ? " *" : "")}>
            <select className="mx-select" value={map[f.key] ?? ""} onChange={(e) => setMap((m) => ({ ...m, [f.key]: e.target.value === "" ? undefined : Number(e.target.value) }))}>
              <option value="">Not in file</option>
              {header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
            </select>
          </Field>
        ))}
      </div>
      <div className="mx-table-wrap mx-table-wrap--short">
        <table className="mx-table">
          <thead><tr><th>Date</th><th>Symbol</th><th>Side</th><th>Qty</th><th>P&L</th></tr></thead>
          <tbody>
            {result.trades.slice(0, 6).map((t) => <tr key={t.id}><th scope="row">{t.openedAt.replace("T", " ").slice(0, 16)}</th><td>{t.symbol}</td><td>{t.side}</td><td>{t.qty}</td><td>{money(t.pnl, { sign: true, cents: true })}</td></tr>)}
          </tbody>
        </table>
      </div>
      <p className="mx-foot">
        {plural(result.trades.length, "trade")} read, net {money(total, { sign: true })}.
        {result.skipped.length ? ` ${plural(result.skipped.length, "row")} skipped (row ${result.skipped.slice(0, 3).map((s) => s.row).join(", ")}${result.skipped.length > 3 ? "…" : ""}: ${result.skipped[0].reason}).` : ""}
      </p>
    </Sheet>
  );
}

function DemoNotice() {
  return (
    <div className="mx-callout mx-callout--notice">
      <b>You're exploring demo data</b>
      <span>Saving your own trades clears the demo trades and demo health data, so the two never mix in the analysis.</span>
    </div>
  );
}
