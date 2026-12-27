import { createServer } from "net";
import {
  createAccessGuard,
  displayUrl,
  isPortInUse,
  loadAccessConfig,
  parseCandleCount,
  parsePriceLevel,
  parseSymbol,
  parseSymbolList,
  parseTicket,
  parseTimeframe,
  parseTradeOrder,
  passwordMatches,
  refuseSource,
} from "./serverSecurity";

console.log("=== Running Server Security Tests ===");
let passed = 0;
let failed = 0;

function assert(condition: boolean, name: string) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`[FAIL] ${name}`);
  }
}
function refuses(run: () => unknown, name: string) {
  try {
    run();
  } catch {
    return assert(true, name);
  }
  assert(false, name);
}

// Access settings
const local = loadAccessConfig({});
assert(local.host === "127.0.0.1" && local.port === 3000, "Listens on this PC only by default");
refuses(() => loadAccessConfig({ HOST: "0.0.0.0" }), "Public host without a password");
refuses(() => loadAccessConfig({ HOST: "0.0.0.0", AMIS_ACCESS_PASSWORD: "short" }), "Short password");
refuses(() => loadAccessConfig({ PORT: "abc" }), "Invalid port");
const hosted = loadAccessConfig({
  HOST: "0.0.0.0",
  AMIS_ACCESS_PASSWORD: "correct horse battery",
  AMIS_ALLOWED_HOSTS: "Amis.Example.com",
});
assert(hosted.allowedHosts.includes("amis.example.com"), "Allowed hosts are normalised");

assert(displayUrl(local) === "http://localhost:3000", "Shows localhost, where saved logins live");
assert(displayUrl(hosted) === "http://0.0.0.0:3000", "Shows the configured public host");

const otherApp = createServer();
await new Promise<void>((resolve) => otherApp.listen(0, resolve));
const otherPort = (otherApp.address() as { port: number }).port;
assert(await isPortInUse(otherPort), "Finds another program on the port");
await new Promise((resolve) => otherApp.close(resolve));
assert(!(await isPortInUse(otherPort)), "Free port");

// Request source
const check = (headers: Record<string, string>, path = "/api/mt5/trade") =>
  refuseSource({ path, headers }, local.allowedHosts);
assert(check({ host: "localhost:3000" }) === null, "Local tool without Origin");
assert(check({ host: "localhost:3000", origin: "http://localhost:3000" }) === null, "Own page");
assert(check({ host: "[::1]:3000" }) === null, "IPv6 loopback");
assert(check({ host: "localhost:3000", origin: "https://evil.example" }) !== null, "Other website");
assert(check({ host: "localhost:3000", origin: "http://localhost:5000" }) !== null, "Other local port");
assert(check({ host: "localhost:3000", origin: "null" }) !== null, "Null origin");
assert(check({ host: "evil.example:3000", origin: "http://evil.example:3000" }) !== null, "DNS rebinding");
assert(check({}) !== null, "Missing Host");
assert(check({ host: "localhost:3000", "sec-fetch-site": "cross-site" }, "/API/mt5/scan") !== null, "Cross-site GET, any case");
assert(check({ host: "localhost:3000", "sec-fetch-site": "cross-site" }, "/") === null, "Link to the page still opens");

// Password
const basic = (value: string) => `Basic ${Buffer.from(value).toString("base64")}`;
assert(passwordMatches(basic("me:a:b"), "a:b"), "Password may contain a colon");
assert(!passwordMatches(basic("me:wrong"), "right"), "Wrong password");
assert(!passwordMatches(undefined, "right"), "No password");
assert(!passwordMatches(basic("no-separator"), "no-separator"), "Malformed credentials");

const guard = createAccessGuard(hosted);
function call(authorization?: string): number {
  let status = 0;
  const res: any = { status: (s: number) => ((status = s), res), json: () => res, setHeader: () => res };
  const headers: Record<string, string> = { host: "amis.example.com" };
  if (authorization) headers.authorization = authorization;
  guard({ path: "/", headers } as any, res, () => { status = 200; });
  return status;
}
assert(call() === 401, "Login is required");
assert(call(basic("me:correct horse battery")) === 200, "Correct password is accepted");
for (let i = 0; i < 10; i++) call(basic("me:guess"));
assert(call(basic("me:guess")) === 429, "Guessing is throttled");
assert(call(basic("me:correct horse battery")) === 200, "Throttling does not lock the owner out");

// MT5 input
for (const symbol of ["EURUSDm", "US30.cash", "#AAPL", "EURUSD+"]) assert(parseSymbol(symbol) === symbol, `Symbol ${symbol}`);
for (const bad of ["", "-x", "EURUSD & calc", "a|b", "a\nb", "$(x)", ["EURUSD"], undefined]) {
  refuses(() => parseSymbol(bad), `Symbol ${JSON.stringify(bad)}`);
}
assert(parseSymbolList("EURUSDm, XAUUSDm") === "EURUSDm,XAUUSDm", "Symbol list");
refuses(() => parseSymbolList("EURUSDm,x&calc"), "Bad symbol list");
assert(parseTimeframe("m15") === "M15", "Timeframe");
refuses(() => parseTimeframe("M15 & calc"), "Bad timeframe");
refuses(() => parseCandleCount("1e9"), "Huge candle count");
assert(parseTicket(123456) === "123456", "Ticket");
for (const bad of ["1 & calc", 0, -1, 1.5, {}, null]) refuses(() => parseTicket(bad), `Ticket ${JSON.stringify(bad)}`);
refuses(() => parsePriceLevel(undefined, "sl"), "Missing stop loss on modify");

const order = { symbol: "EURUSDm", action: "BUY", volume: 0.1, sl: 1.08, tp: 1.09 };
const parsedOrder = parseTradeOrder(order);
assert(parsedOrder.direction === "BUY" && parsedOrder.sl === 1.08 && parsedOrder.tp === 1.09, "Normal order");
assert(parseTradeOrder({ ...order, action: "ORDER_TYPE_BUY" }).direction === "BUY", "ORDER_TYPE_BUY is a buy, not a sell");
refuses(() => parseTradeOrder({ ...order, action: "LONG" }), "Unknown direction is not a sell");
refuses(() => parseTradeOrder({ ...order, sl: "abc" }), "Bad stop loss is not dropped");
refuses(() => parseTradeOrder({ ...order, volume: "abc" }), "Bad volume is not replaced");
refuses(() => parseTradeOrder({ ...order, volume: 0 }), "Zero volume");
refuses(() => parseTradeOrder(undefined), "Missing body");
assert(parsedOrder.demoOnly === false, "An order is not demo-only unless it says so");
assert(parseTradeOrder({ ...order, demoOnly: true }).demoOnly === true, "Demo-only order stays demo-only");

console.log(`=== Server Security Tests: ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
