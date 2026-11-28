import type { ProviderInstance } from "./contracts.ts";
import { decodeGeneratedImage } from "./generated-image.ts";
import { avatarGenerationPrompt, generateAvatarImage, AVATAR_IMAGE_TIMEOUT_MS, type GeneratedAvatarImage } from "./avatar-image.ts";
import { PASS, ROUTES } from "./routes/table.ts";

export async function generateRoutedAvatar(cfg: Parameters<typeof generateAvatarImage>[0], instances: readonly ProviderInstance[],
  bot: Parameters<typeof avatarGenerationPrompt>[0], direction: string, source: "auto" | "subscription" | "api" = "auto") {
  if (source !== "api") {
    const subscription = await avatarSubscription(instances);
    if (subscription) return generateSubscriptionAvatar(subscription, bot, direction);
    if (source === "subscription" || instances.some(instance => instance.enabled && instance.generateImage)) {
      throw Object.assign(new Error("Sign in to an image-capable subscription in Settings, or explicitly choose an image API connection."), { status: 409 });
    }
  }
  return generateAvatarImage(cfg, bot, direction);
}

export function installAvatarSubscriptionRoute(instances: () => ProviderInstance[]): void {
  ROUTES.push(async context => {
    if (context.path !== "/api/avatar-subscription" || context.method !== "GET") return PASS;
    const available = instances();
    const subscription = await avatarSubscription(available);
    context.res.setHeader("Cache-Control", "no-store");
    context.json(context.res, 200, { offered: available.some(instance => instance.enabled && instance.generateImage),
      available: Boolean(subscription), label: subscription?.displayName ?? "Signed-in subscription" });
  });
}

/** Capability and current billing are both required. An authenticated text
 * engine is not evidence that its subscription can generate images. */
export async function avatarSubscription(instances: readonly ProviderInstance[]): Promise<ProviderInstance | null> {
  for (const instance of instances) {
    if (!instance.enabled || !instance.generateImage) continue;
    try {
      const status = await instance.snapshot();
      if (status.state === "available" && status.authenticated === true &&
          status.billing === "subscription" && status.account?.method !== "api-key") return instance;
    } catch {
      // A broken account must not conceal another eligible signed-in account.
    }
  }
  return null;
}

/** Never turn a subscription failure into an unexpected API charge. */
export async function generateSubscriptionAvatar(
  instance: ProviderInstance,
  bot: Parameters<typeof avatarGenerationPrompt>[0],
  direction: string,
  timeoutMs = AVATAR_IMAGE_TIMEOUT_MS,
): Promise<GeneratedAvatarImage> {
  if (!instance.generateImage || await avatarSubscription([instance]) !== instance) {
    throw Object.assign(new Error("This image subscription is no longer available. Check its sign-in in Settings."), { status: 409 });
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const encoded = await Promise.race([
      instance.generateImage(avatarGenerationPrompt(bot, direction), { signal: controller.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("timeout"));
        }, timeoutMs);
      }),
    ]);
    const image = decodeGeneratedImage(encoded);
    if (image.mime === "image/gif") throw new Error("unsupported avatar format");
    return { bytes: image.bytes, mime: image.mime };
  } catch {
    throw Object.assign(new Error(controller.signal.aborted
      ? "Subscription avatar generation timed out. Try again."
      : "Your subscription could not generate this avatar. Check its sign-in and usage allowance, then try again."), { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
