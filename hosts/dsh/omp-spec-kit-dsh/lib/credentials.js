/** Read one credential reference's configured state without exposing its value. */
export async function credentialState(ctx, ref) {
  try {
    const credentials = ctx.get?.("credentials");
    if (credentials === undefined || typeof credentials.describe !== "function") return "unavailable";
    const info = await credentials.describe(ref);
    return info?.configured === true ? "configured" : "missing";
  } catch {
    return "unknown";
  }
}
