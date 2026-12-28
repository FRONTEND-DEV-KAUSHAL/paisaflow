import { findMerchantRule, type MerchantRule } from "../pipeline/reconcile";

// English plus the Hindi and Gujarati words people actually type.
const KEYWORDS: Array<[string, RegExp]> = [
  ["Food & Dining", /\b(chai|cha|tea|coffee|nasto|nashta|breakfast|lunch|dinner|snacks?|food|khana|jamvanu|restaurant|hotel|cafe|pizza|burger|sandwich|frankie|dosa|idli|vada\s?pav|pav\s?bhaji|samosa|locho|khaman|puff|juice|ice\s?cream|cold\s?drink|soda|paan|pan|water|pani)\b/],
  ["Groceries", /\b(grocery|groceries|kirana|sabzi|sabji|shaak|vegetables?|fruits?|milk|doodh|dudh|bread|eggs?|atta|rice|oil|curd|dahi|chhas|paneer)\b/],
  ["Transport & Fuel", /\b(petrol|diesel|fuel|cng|auto|rickshaw|riksha|taxi|cab|bus|train|ticket|toll|parking|puncture|bike\s?service|uber|ola|rapido)\b/],
  ["Bills & Utilities", /\b(bill|electricity|light\s?bill|recharge|wifi|broadband|gas|rent|maid|maintenance)\b/],
  ["Health", /\b(medicines?|dawai|dava|medical|doctor|clinic|hospital|pharmacy|gym|haircut|salon)\b/],
  ["Shopping", /\b(shirt|t-?shirt|jeans|pants?|trousers?|shoes?|slippers?|clothes|kapda|shopping|cover|charger|stationery|book|gift)\b/],
  ["Subscriptions", /\b(netflix|spotify|prime|hotstar|subscription)\b/],
];

export function guessCategory(text: string, rules: MerchantRule[] = []): string {
  const rule = findMerchantRule(text, "debit", rules);
  if (rule?.assigned_classification === "expense") return rule.assigned_category;
  const lower = text.toLowerCase();
  return KEYWORDS.find(([, words]) => words.test(lower))?.[0] ?? "Uncategorized";
}
