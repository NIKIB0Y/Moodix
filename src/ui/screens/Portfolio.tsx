import { useMemo, useState, type CSSProperties } from "react";
import { useStore } from "../../store/store";
import { bridge, errText } from "../../store/bridge";
import { useActions } from "../actions";
import { ACCOUNT_KINDS } from "../../core/portfolio";
import { RANGES, oldestPoint, rangeBounds, summarizeRange, type RangeKey, type RangeSummary } from "../../core/history";
import { heldDays } from "../../core/positions";
import { addDays, today } from "../../core/stats";
import { money, pct, plural } from "../../core/format";
import { Badge, Empty, Metric, Stat, Widget } from "../kit";
import { GlassButton, Segmented, Switch } from "../controls";
import { AreaLine, type LineMark } from "../charts/charts";
import { Icon, type IconName } from "../icons";
import type { Account, AccountState, Flow, Position, PositionTrip } from "../../core/types";

const ICON: Record<Account["kind"], [IconName, string]> = {
  hyperliquid: ["predict", "#0f9b8e"], dydx: ["bars", "#6966ff"], evm: ["link", "#627eea"], bitcoin: ["bolt", "#f7931a"], solana: ["sparkles", "#9945ff"],
};
const HOUR = 3_600_000;

/** Labels for chart points: with the time of day for short ranges, with the year for long ones. */
function timeLabel(t: number, span: number) {
  const d = new Date(t);
  if (span <= 8 * 24 * HOUR) return d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(span > 300 * 24 * HOUR ? { year: "numeric" } : {}) });
}
const dateOf = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const FLOW_LABEL: Record<Flow["kind"], string> = { deposit: "Deposit", withdrawal: "Withdrawal", "transfer-in": "Transfer in", "transfer-out": "Transfer out" };

export function PortfolioScreen({ onAdd }: { onAdd(): void }) {
  const { accounts, states, sync } = useStore();
  const [range, setRange] = useState<RangeKey>("30d");
  const [custom, setCustom] = useState({ from: addDays(today(), -29), to: today() });
  const [view, setView] = useState<"pnl" | "value">("pnl");
  const now = useMemo(() => Date.now(), [states, range, custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const oldest = useMemo(() => oldestPoint(accounts, states), [accounts, states]);
  const { from, to } = rangeBounds(range, now, custom, oldest);
  const sum = useMemo(() => summarizeRange(accounts, states, from, to), [accounts, states, from, to]);
  const total = accounts.reduce((s, x) => s + (states[x.id]?.value ?? 0), 0);
  const open = accounts.reduce((s, x) => s + (states[x.id]?.unrealized ?? 0), 0);
  const rangeLabel = range === "custom" ? `${dateOf(from)} – ${dateOf(to)}` : range === "all" ? "all-time" : RANGES.find((r) => r.value === range)!.label.toLowerCase();

  if (!accounts.length) {
    return (
      <Empty icon="bars" title="No accounts yet" action={<GlassButton icon="plus" onClick={onAdd}>Add a wallet or DEX account</GlassButton>}>
        Add Hyperliquid or dYdX accounts and wallets on Ethereum, Arbitrum, Base, Optimism, Polygon, Gnosis, BNB Chain, Bitcoin or Solana. Moodix tracks value and P&L on its own, from public addresses only.
      </Empty>
    );
  }

  return (
    <div className="mx-stack">
      <div className="mx-filters mx-filters--wrap">
        <Segmented label="Time range" value={range} onChange={setRange} options={RANGES} className="mx-seg--range6" />
        {range === "custom" && (
          <span className="mx-daterange">
            <input className="halo-field" type="date" aria-label="From" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, from: e.target.value }))} />
            <span>–</span>
            <input className="halo-field" type="date" aria-label="To" value={custom.to} min={custom.from} max={today()} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, to: e.target.value }))} />
          </span>
        )}
        <span className="mx-filters__spacer" />
        <GlassButton small icon="replay" onClick={() => bridge.syncNow()} disabled={sync.running}>{sync.running ? "Syncing…" : "Sync now"}</GlassButton>
        <GlassButton small icon="plus" onClick={onAdd}>Add account</GlassButton>
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget white title="All accounts" badge={<Badge value={sum.pnl}>{money(sum.pnl, { sign: true })} · {rangeLabel}</Badge>}>
          <Metric value={money(total)} unit="total value now" size={34} strong />
          <div className="mx-stats">
            <Stat label={`P&L · ${rangeLabel}`} value={money(sum.pnl, { sign: true })} hint="Value change minus deposits and withdrawals: fees, funding and open positions included" />
            <Stat label="Deposits − withdrawals" value={money(sum.netFlows, { sign: true })} />
            <Stat label="Unrealised now" value={money(open, { sign: true })} hint="Unrealised P&L right now: open perp positions plus spot tokens against what you paid for them" />
          </div>
          <Breakdown sum={sum} />
          <span className="mx-foot">{plural(accounts.length, "account")}{sync.lastRun ? ` · synced ${timeAgo(sync.lastRun)}` : ""}</span>
        </Widget>
        <Widget title={view === "pnl" ? "P&L over time" : "Value over time"} action={<Segmented label="Chart" value={view} onChange={setView} options={[{ value: "pnl", label: "P&L" }, { value: "value", label: "Value" }]} className="mx-seg--small" />}>
          <HistoryChart sum={sum} view={view} accounts={accounts} height={230} label={view === "pnl" ? "P&L across all accounts" : "Value of all accounts"} />
          <span className="mx-foot">{view === "pnl" ? "Running P&L since the start of the range, with fees, funding and open positions. Deposits and withdrawals don't move it." : "Total value. ▲ marks deposits, withdrawals and transfers."}</span>
        </Widget>
      </div>

      <OpenPositions accounts={accounts} states={states} />
      <ClosedPositions accounts={accounts} states={states} from={from} to={to} rangeLabel={rangeLabel} />
      {sum.flows.length > 0 && <FlowsWidget sum={sum} accounts={accounts} rangeLabel={rangeLabel} />}

      {accounts.map((acc) => <AccountCard key={acc.id} account={acc} state={states[acc.id]} from={from} to={to} rangeLabel={rangeLabel} />)}
    </div>
  );
}

/** Where the range's P&L came from. Rows always add up to the total. */
function Breakdown({ sum }: { sum: RangeSummary }) {
  const rows: [string, number, string][] = [
    ["Realised on closes", sum.realized, "Realised P&L booked when you reduced or closed positions in this range (before fees and funding)"],
    ["Funding", sum.funding, "Funding received (+) or paid (−) on perp positions"],
    ["Trading fees", -sum.fees, "Fees paid on every fill (rebates count as negative fees)"],
    ["Open positions & price moves", sum.moves, "Change in unrealised P&L of open positions, plus price moves of spot tokens, vaults and wallets"],
  ];
  return (
    <div className="mx-breakdown">
      <table className="mx-table mx-table--plain mx-table--tight">
        <tbody>
          {rows.map(([label, v, hint]) => (
            <tr key={label} title={hint}><th scope="row">{label}</th><td className={v > 0.005 ? "pos" : v < -0.005 ? "neg" : ""}>{money(v, { sign: true })}</td></tr>
          ))}
          <tr className="mx-table__total"><th scope="row">P&L</th><td>{money(sum.pnl, { sign: true })}</td></tr>
        </tbody>
      </table>
      <p className="mx-foot mx-reconcile">
        {money(sum.startValue)} at the start {sum.netFlows >= 0 ? "+" : "−"} {money(Math.abs(sum.netFlows))} deposits/withdrawals {sum.pnl >= 0 ? "+" : "−"} {money(Math.abs(sum.pnl))} P&L = <b>{money(sum.endValue)}</b>
      </p>
    </div>
  );
}

function HistoryChart({ sum, view, accounts, height, label }: { sum: RangeSummary; view: "pnl" | "value"; accounts: Account[]; height: number; label: string }) {
  const span = sum.to - sum.from;
  const data = sum.rows.map((r) => ({ key: String(r.t), title: timeLabel(r.t, span), v: view === "pnl" ? r.pnl : r.value, display: money(view === "pnl" ? r.pnl : r.value, { sign: view === "pnl" }) }));
  const marks: LineMark[] = view === "value" ? sum.flows.filter((f) => Math.abs(f.usd) >= 1).map((f) => {
    const i = sum.rows.findIndex((r) => r.t >= f.t);
    const acct = accounts.length > 1 ? ` · ${accounts.find((a) => a.id === f.accountId)?.label ?? ""}` : "";
    return { i: i < 0 ? sum.rows.length - 1 : i, label: `${FLOW_LABEL[f.kind]}${acct}`, value: money(f.usd, { sign: true }), tone: f.usd >= 0 ? "pos" : "neg" };
  }) : [];
  return <AreaLine data={data} height={height} axis zero={view === "pnl"} label={label} seriesLabel={view === "pnl" ? "P&L" : "Value"} marks={marks} />;
}

function OpenPositions({ accounts, states }: { accounts: Account[]; states: Record<string, AccountState> }) {
  type Row = { a: Account; t?: PositionTrip; pos?: Position };
  const rows = accounts.flatMap((a): Row[] => {
    const s = states[a.id];
    if (!s) return [];
    if (s.trips) return s.trips.filter((t) => t.closedAt === undefined).map((t) => ({ a, t, pos: s.positions.find((p) => p.coin === t.coin) }));
    return s.positions.map((p) => ({ a, pos: p }));
  });
  if (!rows.length) return null;
  const unreal = rows.reduce((s, r) => s + (r.pos?.unrealized ?? r.t?.unrealized ?? 0), 0);
  return (
    <Widget title="Open positions" badge={<Badge value={unreal}>{money(unreal, { sign: true })} open</Badge>}>
      <div className="mx-table-scroll">
        <table className="mx-table mx-table--plain">
          <thead><tr><th>Market</th><th>Size</th><th>Entry</th><th>Value</th><th>Open P&L</th><th>Funding</th><th>Held</th>{accounts.length > 1 && <th>Account</th>}</tr></thead>
          <tbody>{rows.map(({ a, t, pos }) => {
            const size = pos?.size ?? (t ? (t.side === "long" ? t.maxSize : -t.maxSize) : 0);
            const u = pos?.unrealized ?? t?.unrealized;
            return (
              <tr key={`${a.id}:${pos?.coin ?? t?.coin}`}>
                <th scope="row">{pos?.coin ?? t?.coin} <span className={`mx-side mx-side--${size >= 0 ? "long" : "short"}`}>{size >= 0 ? "Long" : "Short"}</span></th>
                <td>{fmtAmt(Math.abs(size))}</td>
                <td>{pos?.entry !== undefined ? money(pos.entry, { cents: pos.entry < 1000 }) : t?.entry !== undefined ? money(t.entry, { cents: t.entry < 1000 }) : "–"}</td>
                <td>{pos?.value !== undefined ? money(pos.value) : "–"}</td>
                <td className={(u ?? 0) >= 0 ? "pos" : "neg"}>{u !== undefined ? money(u, { sign: true }) : "–"}</td>
                <td className={(t?.funding ?? 0) >= 0 ? "pos" : "neg"} title="Funding received (+) or paid (−) since this position opened">{t ? money(t.funding, { sign: true }) : "–"}</td>
                <td title={t ? `Opened ${dateOf(t.openedAt)}${t.partial ? " (or earlier: older fills aren't available)" : ""}` : undefined}>{t ? `${held(heldDays(t))}${t.partial ? "+" : ""}` : "–"}</td>
                {accounts.length > 1 && <td>{a.label}</td>}
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </Widget>
  );
}

function ClosedPositions({ accounts, states, from, to, rangeLabel }: { accounts: Account[]; states: Record<string, AccountState>; from: number; to: number; rangeLabel: string }) {
  const [all, setAll] = useState(false);
  const trips = accounts.flatMap((a) => (states[a.id]?.trips ?? []).filter((t) => t.closedAt !== undefined && t.closedAt >= from && t.closedAt <= to).map((t) => ({ a, t })))
    .sort((x, y) => y.t.closedAt! - x.t.closedAt!);
  if (!trips.length) return null;
  const pnls = trips.map((x) => x.t.pnl);
  const wins = pnls.filter((p) => p > 0), losses = pnls.filter((p) => p < 0);
  const net = pnls.reduce((s, p) => s + p, 0);
  const gw = wins.reduce((s, p) => s + p, 0), gl = -losses.reduce((s, p) => s + p, 0);
  const avgHold = trips.reduce((s, x) => s + heldDays(x.t), 0) / trips.length;
  const shown = all ? trips : trips.slice(0, 8);
  return (
    <Widget title="Closed positions" badge={<Badge value={net}>{money(net, { sign: true })} · {rangeLabel}</Badge>}>
      <div className="mx-stats">
        <Stat label="Closed" value={trips.length} />
        <Stat label="Won" value={pct(wins.length / trips.length)} />
        <Stat label="Profit factor" value={gl > 0 ? (gw / gl).toFixed(2) : "–"} hint="Gross wins ÷ gross losses" />
        <Stat label="Average result" value={money(net / trips.length, { sign: true })} />
        <Stat label="Average hold" value={held(avgHold)} />
      </div>
      <div className="mx-table-scroll">
        <table className="mx-table mx-table--plain">
          <thead><tr><th>Market</th><th>Opened</th><th>Closed</th><th>Held</th><th>Decisions</th><th>Funding</th><th>Fees</th><th>Result</th>{accounts.length > 1 && <th>Account</th>}</tr></thead>
          <tbody>{shown.map(({ a, t }) => (
            <tr key={t.id}>
              <th scope="row">{t.coin} <span className={`mx-side mx-side--${t.side}`}>{t.side === "long" ? "Long" : "Short"}</span></th>
              <td>{t.partial ? "before " : ""}{dateOf(t.openedAt)}</td>
              <td>{dateOf(t.closedAt!)}</td>
              <td>{held(heldDays(t))}</td>
              <td title={t.decisions.map((d) => d.kind).join(" → ")}>{t.decisions.length}</td>
              <td className={t.funding >= 0 ? "pos" : "neg"}>{money(t.funding, { sign: true })}</td>
              <td>{money(-t.fees, { sign: true })}</td>
              <td className={t.pnl >= 0 ? "pos" : "neg"}><b>{money(t.pnl, { sign: true })}</b></td>
              {accounts.length > 1 && <td>{a.label}</td>}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {trips.length > 8 && <button className="mx-linkbtn" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${trips.length}`}</button>}
      <span className="mx-foot">A position runs from the fill that opened it to the one that closed it. Its result includes every fee and all funding while it was open.</span>
    </Widget>
  );
}

function FlowsWidget({ sum, accounts, rangeLabel }: { sum: RangeSummary; accounts: Account[]; rangeLabel: string }) {
  const [all, setAll] = useState(false);
  const listed = sum.flows.reduce((s, f) => s + f.usd, 0);
  const unlisted = sum.netFlows - listed;
  const shown = all ? sum.flows : sum.flows.slice(0, 8);
  return (
    <Widget title="Deposits & withdrawals" badge={<Badge value={sum.netFlows}>{money(sum.netFlows, { sign: true })} net · {rangeLabel}</Badge>}>
      <div className="mx-table-scroll">
        <table className="mx-table mx-table--plain">
          <thead><tr><th>Date</th><th>Type</th><th>Details</th><th>Amount</th><th>USD</th>{accounts.length > 1 && <th>Account</th>}</tr></thead>
          <tbody>{shown.map((f, i) => (
            <tr key={i}>
              <td>{new Date(f.t).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</td>
              <td>{FLOW_LABEL[f.kind]}</td>
              <td>{f.detail ?? ""}</td>
              <td>{f.amount !== undefined ? `${fmtAmt(f.amount)} ${f.asset ?? ""}` : ""}</td>
              <td className={f.usd >= 0 ? "pos" : "neg"}>{f.usd ? money(f.usd, { sign: true }) : "–"}</td>
              {accounts.length > 1 && <td>{accounts.find((a) => a.id === f.accountId)?.label}</td>}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {sum.flows.length > 8 && <button className="mx-linkbtn" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${sum.flows.length}`}</button>}
      {Math.abs(unlisted) >= Math.max(1, Math.abs(sum.netFlows) * 0.01) && (
        <span className="mx-foot">The account history also counts {money(unlisted, { sign: true })} as money in or out that isn't itemized here (such as airdrops, tokens valued at transfer time, or accounts added during this range). The P&L above already excludes it.</span>
      )}
    </Widget>
  );
}

function AccountCard({ account: a, state: s, from, to, rangeLabel }: { account: Account; state?: AccountState; from: number; to: number; rangeLabel: string }) {
  const { sync, updateAccount, removeAccount } = useStore();
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const kind = ACCOUNT_KINDS.find((k) => k.kind === a.kind)!;
  const [icon, tint] = ICON[a.kind];
  const sum = useMemo(() => (s ? summarizeRange([a], { [a.id]: s }, from, to, 90) : null), [a, s, from, to]);
  const syncing = sync.running && sync.step?.startsWith(a.label);
  return (
    <Widget
      title={<span className="mx-acct__title"><span className="halo-icon" style={{ background: tint, "--size": "26px" } as CSSProperties}><Icon name={icon} /></span>{a.label}<small>{kind.name}{a.demo ? " · demo" : ""}</small></span>}
      badge={s?.error ? <Badge tone="neg" title={s.error}>Sync problem</Badge> : sum ? <Badge value={sum.pnl}>{money(sum.pnl, { sign: true })} · {rangeLabel}</Badge> : null}
      action={<button className="mx-iconlink" aria-expanded={open} aria-label={open ? "Hide details" : "Show details"} onClick={() => setOpen((o) => !o)}><Icon name={open ? "down" : "chevron"} size={16} /></button>}
    >
      <div className="mx-acct">
        <div className="mx-acct__value">
          <Metric value={s?.value !== undefined ? money(s.value) : "–"} unit={s?.unrealized ? `${money(s.unrealized, { sign: true })} open` : "value"} size={26} />
          {s?.split && s.split.length > 1 && <span className="mx-split">{s.split.map((x) => <span key={x.label}>{x.label} <b>{money(x.value)}</b></span>)}</span>}
          <span className="mx-foot mx-mono">{a.addresses.length > 1 ? `${a.addresses.length} addresses` : a.btc ? `${a.addresses[0].slice(0, 4)} ${short(a.addresses[0])}` : short(a.addresses[0])}</span>
          <span className="mx-foot">{syncing ? sync.step : s?.syncedAt ? `Synced ${timeAgo(s.syncedAt)}` : a.demo ? "Demo data" : "Not synced yet"}</span>
        </div>
        <div className="mx-acct__chart">
          {sum && sum.rows.length > 1 ? <HistoryChart sum={sum} view="pnl" accounts={[a]} height={96} label={`${a.label} P&L`} />
            : <span className="mx-foot">No history in this range yet.</span>}
        </div>
      </div>
      {s?.error && <div className="mx-callout mx-callout--warn"><b>Last sync failed</b><span>{s.error}</span></div>}
      {open && (
        <div className="mx-acct__more">
          {s?.vaults?.length ? (
            <table className="mx-table mx-table--plain">
              <thead><tr><th>Vault</th><th>Equity</th><th>Your P&L (all-time)</th><th>Locked until</th></tr></thead>
              <tbody>{s.vaults.map((v) => <tr key={v.address}><th scope="row">{v.name}</th><td>{money(v.equity)}</td><td className={(v.allTimePnl ?? 0) >= 0 ? "pos" : "neg"}>{v.allTimePnl !== undefined ? money(v.allTimePnl, { sign: true }) : "–"}</td><td>{v.lockedUntil ? dateOf(v.lockedUntil) : "–"}</td></tr>)}</tbody>
            </table>
          ) : null}
          {s?.holdings.length ? (
            <table className="mx-table mx-table--plain">
              <thead><tr><th>Asset</th><th>Where</th><th>Amount</th><th>Price</th><th>Value</th></tr></thead>
              <tbody>{s.holdings.slice(0, 25).map((h, i) => <tr key={i}><th scope="row">{h.asset}</th><td>{h.chain ?? ""}</td><td>{fmtAmt(h.amount)}</td><td>{h.price !== undefined ? money(h.price, { cents: h.price < 100 }) : "–"}</td><td>{h.value !== undefined ? money(h.value) : "–"}</td></tr>)}</tbody>
            </table>
          ) : null}
          {s?.notes?.map((n) => <p key={n} className="mx-foot">{n}</p>)}
          {a.addresses.length > 1 && <ul className="mx-addrs">{a.addresses.map((x) => <li key={x} className="mx-mono">{x}</li>)}</ul>}
          <ul className="halo-rows mx-settings">
            <li>
              <span className="grow"><b>Count toward Edge and Rules</b><small>Judge this account's positions against your body state on the days you opened, added to or closed them.</small></span>
              <Switch label="Count toward Edge and Rules" checked={a.inEdge} onChange={(v) => updateAccount(a.id, { inEdge: v })} />
            </li>
          </ul>
          <div className="mx-row-gap mx-row-gap--start">
            {!a.demo && <GlassButton small icon="replay" disabled={sync.running} onClick={() => bridge.syncNow({ accountId: a.id })}>Sync this account</GlassButton>}
            {renaming === null
              ? <GlassButton small icon="pencil" onClick={() => setRenaming(a.label)}>Rename</GlassButton>
              : <form className="mx-rename" onSubmit={(e) => { e.preventDefault(); if (renaming.trim()) void updateAccount(a.id, { label: renaming.trim() }); setRenaming(null); }}>
                  <input className="halo-field" value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={60} autoFocus aria-label="Account name" onKeyDown={(e) => e.key === "Escape" && setRenaming(null)} />
                  <GlassButton small type="submit">Save</GlassButton>
                </form>}
            {!confirm ? <GlassButton small icon="trash" onClick={() => setConfirm(true)}>Remove</GlassButton>
              : <button className="halo-btn halo-btn--pill mx-danger mx-btn-sm" onClick={() => removeAccount(a.id).then(() => actions.toast(`${a.label} removed.`), (e) => actions.toast(errText(e)))}>Remove {a.label} and its history</button>}
          </div>
        </div>
      )}
    </Widget>
  );
}

/** "3 h", "4.5 d", "6 w". */
function held(days: number) {
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} h`;
  if (days < 21) return `${days < 10 ? days.toFixed(1) : Math.round(days)} d`;
  return `${Math.round(days / 7)} w`;
}
const short = (s: string) => (s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);
const fmtAmt = (v: number) => (v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v >= 1 ? v.toFixed(4) : v.toPrecision(4));
export function timeAgo(iso: string) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}
