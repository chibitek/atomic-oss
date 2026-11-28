import { expect, it, vi } from "vitest";
import { makeFakeDriver } from "./testing/fake-driver.ts";
import { avatarSubscription, generateRoutedAvatar, generateSubscriptionAvatar } from "./avatar-subscription.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const bot = { name: "Scout", title: "Research", description: "Finds evidence" };
async function provider() {
  const fake = makeFakeDriver();
  const instance = await fake.driver.create({ instanceId: "image-test", displayName: "Test", enabled: true, environment: {}, config: {} });
  instance.snapshot = vi.fn(async () => ({ state: "available" as const, authenticated: true, billing: "subscription" as const }));
  instance.generateImage = vi.fn(async () => PNG);
  return instance;
}

it("requires image capability and a live subscription, skipping broken or metered accounts", async () => {
  const textOnly = await provider(); delete textOnly.generateImage;
  const metered = await provider(); metered.snapshot = async () => ({ state: "available", authenticated: true, billing: "metered" });
  const expired = await provider(); expired.snapshot = async () => ({ state: "available", authenticated: false, billing: "subscription" });
  const broken = await provider(); broken.snapshot = async () => { throw new Error("offline"); };
  const ready = await provider();
  expect(await avatarSubscription([textOnly, metered, expired, broken, ready])).toBe(ready);
  expect(await avatarSubscription([textOnly, metered, expired, broken])).toBeNull();
  const image = await generateSubscriptionAvatar(ready, bot, "a teal owl");
  expect(image.mime).toBe("image/png");
  expect(image.bytes).toEqual(Buffer.from(PNG, "base64"));
});

it("rechecks eligibility before generating and hides upstream errors", async () => {
  const instance = await provider();
  instance.snapshot = async () => ({ state: "available", authenticated: false });
  await expect(generateSubscriptionAvatar(instance, bot, "")).rejects.toMatchObject({ status: 409 });
  expect(instance.generateImage).not.toHaveBeenCalled();
  instance.snapshot = async () => ({ state: "available", authenticated: true, billing: "subscription" });
  instance.generateImage = vi.fn(async () => { throw new Error("private upstream credential"); });
  await expect(generateSubscriptionAvatar(instance, bot, "")).rejects.toThrow("Your subscription could not generate");
  instance.generateImage = vi.fn(async () => "not an image");
  await expect(generateSubscriptionAvatar(instance, bot, "")).rejects.toMatchObject({ status: 502 });
});

it("bounds the wait and signals cancellation without API fallback", async () => {
  const instance = await provider();
  let signal: AbortSignal | undefined;
  instance.generateImage = vi.fn((_prompt, options) => {
    signal = options.signal;
    return new Promise<string>(() => {});
  });
  await expect(generateSubscriptionAvatar(instance, bot, "", 5)).rejects.toThrow("timed out");
  expect(signal?.aborted).toBe(true);
  expect(instance.generateImage).toHaveBeenCalledOnce();
});

it("prefers subscription even with an API key saved, and requires an explicit billing switch", async () => {
  const instance = await provider();
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: PNG }] }), { status: 200 }));
  try {
    const config = { imageGen: { key: "fictional-api-key" } };
    await generateRoutedAvatar(config, [instance], bot, "owl");
    expect(instance.generateImage).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    instance.snapshot = async () => ({ state: "available", authenticated: false, billing: "subscription" });
    await expect(generateRoutedAvatar(config, [instance], bot, "owl")).rejects.toMatchObject({ status: 409 });
    expect(fetch).not.toHaveBeenCalled();
    await generateRoutedAvatar(config, [instance], bot, "owl", "api");
    expect(fetch).toHaveBeenCalledOnce();
  } finally { fetch.mockRestore(); }
});
