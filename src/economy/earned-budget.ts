// Offline preview only. Never use a caller-supplied ledger to authorize a payment.
import { readFileSync } from "node:fs";

function amount(value: unknown): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(value))
    throw new Error("Expected integer NSAT base units as decimal strings");
  const n = BigInt(value);
  if (n >= 2n ** 128n) throw new Error("Amount outside uint128");
  return n;
}

export function previewBudget(file: string): string {
  const input = JSON.parse(readFileSync(file, "utf8"));
  const {bot, owner, events} = input;
  if (![bot, owner].every(x => typeof x === "string" && x.trim() === x && x.length > 0)
      || bot === owner || !Array.isArray(events)) throw new Error("Require distinct bot and owner IDs and an event list");
  const seen = new Set<string>();
  let earned = 0n, spent = 0n, reserved = 0n;
  for (const event of events) {
    const {id, account, kind, asset, units} = event;
    if (account !== bot || asset !== "NSAT" || typeof id !== "string" || !id.trim()
        || id !== id.trim() || seen.has(id)) throw new Error("Invalid or duplicate ledger event");
    seen.add(id);
    const n = amount(units);
    if (kind === "settled_job" && typeof event.job === "string" && event.job.trim()) earned += n;
    else if (kind === "spent") spent += n;
    else if (kind === "reserved") reserved += n;
    else if (kind !== "deposit") throw new Error("Unknown event or missing job");
  }
  const remaining = earned - spent - reserved;
  const liquid = amount(input.balance) - reserved;
  const cap = amount(input.cap);
  const available = [remaining, liquid, cap].reduce((a,b) => a < b ? a : b);
  return JSON.stringify({mode:"offline_estimate", bot, earned:String(earned), spent:String(spent),
    reserved:String(reserved), available:String(available > 0n ? available : 0n), authorized:false}, null, 2);
}
