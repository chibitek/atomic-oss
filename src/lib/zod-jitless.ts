// Zod 4 compiles object parsers with `new Function` when it can. To find out,
// it tries `new Function("")` once, on the first object parse. Under the app's
// Content-Security-Policy (shared/app-csp.ts: no 'unsafe-eval') that try is
// refused and reported as a `script-src eval` violation, even though Zod then
// falls back to its plain parser. Turning the compiler off up front means the
// probe never runs: same parsing, no eval, no violation.
//
// Imported first in src/main.tsx so it runs before any schema is parsed.
import { config } from "zod";

config({ jitless: true });
