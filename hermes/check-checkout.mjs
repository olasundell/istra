import { readCheckoutConfig } from "../plugins/istra/scripts/checkout-config.mjs";

const config = await readCheckoutConfig(process.argv[2]);
console.log(JSON.stringify(config ?? null));
