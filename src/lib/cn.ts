import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// A service, connector or MCP server name in Settings is shown in full: it
// wraps onto more lines (breaking a long unspaced name like
// "chibitek-mochii-production-mcp" anywhere it has to) instead of ending in
// an ellipsis, and never pushes into the switches and buttons beside it.
// Pair it with a parent row that has flex-wrap (or min-w-0 flex-1) so the
// name gets its own line on a narrow window or phone.
export const FULL_NAME_CLASS = "min-w-0 max-w-full wrap-anywhere";
