import { writeFileSync } from "node:fs";
import { PHONE_API_PROVIDERS, PHONE_SUBSCRIPTIONS } from "../shared/phone-providers.ts";
writeFileSync("ios/Sources/CompanionCore/Resources/phone-providers.json",
  JSON.stringify({ providers: PHONE_API_PROVIDERS, subscriptions: PHONE_SUBSCRIPTIONS }, null, 2) + "\n");
