import { execFile } from "child_process";
import { createHash, timingSafeEqual } from "crypto";
import { connect } from "net";
import type { NextFunction, Request, Response } from "express";

/**
 * SERVER SECURITY - who may talk to the AMIS server, and what may reach the
 * MT5 Python scripts.
 *
 * The API can place real orders, so by default it only listens on this PC.
 * Exposing it (HOST set to anything else) requires AMIS_ACCESS_PASSWORD.
 */

// ── Access ──────────────────────────────────────────────────────────────────

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"];
export const MIN_PASSWORD_LENGTH = 12;

export interface AccessConfig {
  host: string;
  port: number;
  password: string;
  allowedHosts: string[];
}

/** Reads the access settings; throws when they would expose an open server. */
export function loadAccessConfig(env: Record<string, string | undefined>): AccessConfig {
  const host = (env.HOST || "").trim() || "127.0.0.1";
  const password = env.AMIS_ACCESS_PASSWORD || "";
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a number from 1 to 65535, got "${env.PORT}".`);
  }
  if (password && password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`AMIS_ACCESS_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (!LOOPBACK_HOSTS.includes(host) && !password) {
    throw new Error(
      `HOST=${host} would let other machines reach the trading API. ` +
        "Set AMIS_ACCESS_PASSWORD first, or remove HOST to stay on this PC only."
    );
  }
  const extraHosts = (env.AMIS_ALLOWED_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return { host, port, password, allowedHosts: [...LOOPBACK_HOSTS, ...extraHosts] };
}

/** The address to open in a browser. Saved logins belong to "localhost", not 127.0.0.1. */
export function displayUrl({ host, port }: AccessConfig): string {
  return `http://${LOOPBACK_HOSTS.includes(host) ? "localhost" : host}:${port}`;
}

/**
 * True when something already answers on this port. Windows lets a 127.0.0.1
 * server start next to another program that uses the same port on all
 * interfaces, and "localhost" would then quietly open that other program.
 */
export async function isPortInUse(port: number): Promise<boolean> {
  const answers = (host: string) =>
    new Promise<boolean>((resolve) => {
      const socket = connect({ host, port });
      const finish = (inUse: boolean) => {
        socket.destroy();
        resolve(inUse);
      };
      socket.setTimeout(1000, () => finish(false));
      socket.once("connect", () => finish(true));
      socket.once("error", () => finish(false));
    });
  return (await Promise.all([answers("127.0.0.1"), answers("::1")])).includes(true);
}

function hostnameOf(hostHeader: string): string | null {
  try {
    return new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return null;
  }
}

/** Returns why a request must be refused, or null when its source is fine. */
export function refuseSource(
  req: { path: string; headers: Record<string, string | string[] | undefined> },
  allowedHosts: string[]
): string | null {
  const hostHeader = String(req.headers.host || "").toLowerCase();
  const hostname = hostnameOf(hostHeader);
  // Stops DNS rebinding, where a hostile domain is pointed at 127.0.0.1.
  if (!hostname || !allowedHosts.includes(hostname)) {
    return "Unknown host. Add it to AMIS_ALLOWED_HOSTS if it is yours.";
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost: string | null = null;
    try {
      originHost = new URL(String(origin)).host.toLowerCase();
    } catch { /* "null" and malformed origins stay refused */ }
    if (originHost !== hostHeader) return "Requests from other websites are not allowed.";
  }
  // Browsers omit Origin on some cross-site GETs, but still send this header.
  // Express matches routes case-insensitively, so this check must as well.
  const site = req.headers["sec-fetch-site"];
  if (/^\/+api(\/|$)/i.test(req.path) && (site === "cross-site" || site === "same-site")) {
    return "Requests from other websites are not allowed.";
  }
  return null;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

export function passwordMatches(authHeader: string | undefined, password: string): boolean {
  const match = /^Basic\s+(.+)$/i.exec(authHeader || "");
  if (!match) return false;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  return timingSafeEqual(digest(decoded.slice(separator + 1)), digest(password));
}

const MAX_FAILED_LOGINS = 10;
const FAILED_LOGIN_WINDOW_MS = 60_000;

/** Express middleware. Must be registered before every other handler. */
export function createAccessGuard(config: AccessConfig) {
  let failures = 0;
  let windowStart = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    const refusal = refuseSource(req, config.allowedHosts);
    if (refusal) return res.status(403).json({ success: false, error: refusal });
    if (!config.password) return next();

    // Counted across all callers: behind a reverse proxy they share one address.
    // A correct password is always accepted, so guessing cannot lock the owner out.
    if (passwordMatches(req.headers.authorization, config.password)) return next();

    const now = Date.now();
    if (now - windowStart > FAILED_LOGIN_WINDOW_MS) {
      failures = 0;
      windowStart = now;
    }
    if (req.headers.authorization) failures++;
    if (failures > MAX_FAILED_LOGINS) {
      return res.status(429).json({ success: false, error: "Too many failed logins. Try again in a minute." });
    }
    res.setHeader("WWW-Authenticate", 'Basic realm="AMIS", charset="UTF-8"');
    return res.status(401).json({ success: false, error: "Login required." });
  };
}

// ── MT5 Python scripts ──────────────────────────────────────────────────────

/**
 * Runs a Python script with an argument list and no shell, so request values
 * can never be interpreted as commands.
 */
export function runPython(
  args: string[],
  options: { timeout: number; maxBuffer?: number }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile("python", args, { ...options, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

/** Invalid client input; routes answer it with HTTP 400. */
export class InputError extends Error {}

export function parseSymbol(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9#][A-Za-z0-9._#+-]{0,31}$/.test(value)) {
    throw new InputError("Invalid symbol");
  }
  return value;
}

export function parseSymbolList(value: unknown): string {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string") throw new InputError("Invalid symbol list");
  return value.split(",").map((s) => s.trim()).filter(Boolean).map(parseSymbol).join(",");
}

export function parseTimeframe(value: unknown): string {
  const timeframe = String(value).toUpperCase();
  if (!/^(M1|M5|M15|M30|H1|H4|D1)$/.test(timeframe)) throw new InputError("Invalid timeframe");
  return timeframe;
}

export function parseCandleCount(value: unknown): number {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 5000) {
    throw new InputError("count must be a whole number from 1 to 5000");
  }
  return count;
}

export function parseTicket(value: unknown): string {
  const ticket = typeof value === "number" || typeof value === "string" ? String(value) : "";
  if (!/^[1-9]\d{0,18}$/.test(ticket)) throw new InputError("Invalid position ticket");
  return ticket;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}

/** A price where 0 means "none". Bad input is refused, never turned into 0. */
export function parsePriceLevel(value: unknown, name: string): number {
  const price = toNumber(value);
  if (!Number.isFinite(price) || price < 0) throw new InputError(`${name} must be a number, 0 or higher`);
  return price;
}

export interface TradeOrder {
  symbol: string;
  direction: "BUY" | "SELL";
  volume: number;
  tp: number;
  sl: number;
  comment: string;
  /** Refuse the order unless MT5 is on a demo account at the moment it is sent. */
  demoOnly: boolean;
}

export function parseTradeOrder(body: any): TradeOrder {
  const b = body && typeof body === "object" ? body : {};
  // mt5_connector.py sells on anything other than exactly "BUY", so an
  // unrecognised direction has to be stopped here.
  const direction = String(b.direction || b.action || "").trim().toUpperCase().replace(/^ORDER_TYPE_/, "");
  if (direction !== "BUY" && direction !== "SELL") throw new InputError("direction must be BUY or SELL");
  const volume = b.volume === undefined || b.volume === null ? 0.01 : toNumber(b.volume);
  if (!Number.isFinite(volume) || volume <= 0) throw new InputError("volume must be a number above 0");
  return {
    symbol: parseSymbol(b.symbol),
    direction,
    volume,
    tp: parsePriceLevel(b.tp ?? 0, "tp"),
    sl: parsePriceLevel(b.sl ?? 0, "sl"),
    comment: String(b.comment || "AI Generated").replace(/[^\x20-\x7E]/g, "").slice(0, 64),
    demoOnly: b.demoOnly === true,
  };
}
