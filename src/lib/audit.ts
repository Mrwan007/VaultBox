import type { Item, VaultData } from "../types";
import { daysSince, passwordStrength } from "../utils";

export const OLD_PASSWORD_DAYS = 180;

export interface WeakEntry {
  item: Item;
  score: number;
  label: string;
  entropy: number;
}

export interface ReuseGroup {
  password: string;
  items: Item[];
}

export interface OldEntry {
  item: Item;
  days: number;
}

export interface ExpiredEntry {
  item: Item;
  daysOver: number;
}

export interface AuditResult {
  totalActive: number;
  weak: WeakEntry[];
  reused: ReuseGroup[];
  reusedItemCount: number;
  old: OldEntry[];
  expired: ExpiredEntry[];
  issueItemIds: Set<string>;
  issueCount: number;
}

/**
 * Purely local vault hygiene checks — weak passwords, reused passwords,
 * passwords not changed for a long time, and expired accounts. Nothing leaves
 * the process.
 */
export function auditVault(data: VaultData, now = Date.now()): AuditResult {
  const active = data.items.filter((it) => !it.deletedAt);
  const weak: WeakEntry[] = [];
  const old: OldEntry[] = [];
  const expired: ExpiredEntry[] = [];
  const byPassword = new Map<string, Item[]>();

  for (const it of active) {
    if (it.password) {
      const s = passwordStrength(it.password);
      if (s.score <= 1) weak.push({ item: it, score: s.score, label: s.label, entropy: s.entropy });
      const days = daysSince(it.passwordUpdatedAt || it.createdAt);
      if (days > OLD_PASSWORD_DAYS) old.push({ item: it, days: Math.floor(days) });
      const list = byPassword.get(it.password);
      if (list) list.push(it);
      else byPassword.set(it.password, [it]);
    }
    if (it.expireAt) {
      const t = new Date(it.expireAt).getTime();
      if (!Number.isNaN(t) && t < now) {
        expired.push({ item: it, daysOver: Math.max(1, Math.floor((now - t) / 86400000)) });
      }
    }
  }

  const reused: ReuseGroup[] = [];
  let reusedItemCount = 0;
  for (const [password, items] of byPassword) {
    if (items.length > 1) {
      reused.push({ password, items });
      reusedItemCount += items.length;
    }
  }
  // Show the largest reuse clusters first.
  reused.sort((a, b) => b.items.length - a.items.length);

  const issueItemIds = new Set<string>();
  for (const w of weak) issueItemIds.add(w.item.id);
  for (const r of reused) for (const it of r.items) issueItemIds.add(it.id);
  for (const o of old) issueItemIds.add(o.item.id);
  for (const e of expired) issueItemIds.add(e.item.id);

  return {
    totalActive: active.length,
    weak,
    reused,
    reusedItemCount,
    old,
    expired,
    issueItemIds,
    issueCount: issueItemIds.size,
  };
}
