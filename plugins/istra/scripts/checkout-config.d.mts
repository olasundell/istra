export type CheckoutConfig =
  | { state: "enabled"; projectId?: string }
  | { state: "disabled" }
  | { state: "invalid"; reason: string };

export function readCheckoutConfig(directory?: string): Promise<CheckoutConfig | undefined>;
