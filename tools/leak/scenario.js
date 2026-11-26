// Drives the app through everything that touches the network.
(async () => {
  const m = window.moodix, log = [], sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const PW = "maple orbit cactus velvet lantern";
  const TOR = window.__LEAK_TOR__;
  await m.call("vault:create", PW, TOR === "off" ? { tor: "off" } : { tor: "external", externalSocks: "127.0.0.1:19050", garminDirect: TOR === "split" });
  for (let i = 0; i < 20; i++) { const s = await m.call("data:get"); if (s.net.state !== "starting") { log.push({ net: s.net }); break; } await sleep(500); }
  const add = (x) => m.call("accounts:add", x).catch((e) => log.push({ add: String(e).slice(0, 120) }));
  await add({ kind: "hyperliquid", addresses: "0x1111111111111111111111111111111111111111" });
  await add({ kind: "dydx", addresses: "dydx1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq" });
  await add({ kind: "evm", addresses: "0x2222222222222222222222222222222222222222" });
  await add({ kind: "bitcoin", addresses: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" });
  await add({ kind: "solana", addresses: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" });
  await m.call("data:onboarded");
  log.push({ garmin: await m.call("garmin:connect", "leaktest@example.com", "not a real password").then(() => "ok", (e) => String(e).slice(0, 160)) });
  log.push({ torCheck: await m.call("net:test").then((r) => r, (e) => String(e).slice(0, 160)) });
  // The UI itself must not be able to reach anything:
  log.push({ uiFetch: await fetch("https://example.org/").then(() => "REACHED", (e) => "blocked: " + e.message) });
  const img = new Image(); img.src = "https://example.com/pixel.png"; document.body.appendChild(img);
  await m.call("sync:now");
  await sleep(2000);
  for (let i = 0; i < 240; i++) { const s = await m.call("data:get"); if (!s.sync.running) break; await sleep(1000); }
  log.push({ violations: await m.call("net:violations") });
  return log;
})()
