import assert from "node:assert/strict";

export function liveTenantName(ownerId) {
  assert.match(ownerId, /^[a-f0-9]{32}$/u, "a run-owned contour ID is required");
  return `acme-${ownerId}`;
}

export function assertTenantAvailable(bindings, tenant, youtrackUrl) {
  assert.ok(Array.isArray(bindings), "IdP binding inventory must be complete");
  assert.ok(!bindings.some((row) => row.tenant === tenant || row.youtrackUrl === youtrackUrl),
    "tenant or YouTrack URL is already bound; preserving the existing binding");
}

export function recordOwnedBinding(binding, { tenant, youtrackUrl, project, binder }) {
  assert.equal(binding?.tenant, tenant, "created IdP tenant does not match the run");
  assert.equal(binding?.youtrackUrl, youtrackUrl, "created IdP URL does not match the fixture");
  assert.equal(binding?.boundBy, binder, "IdP binding was not created by this run's binder");
  assert.equal(binding?.status, "active");
  assert.deepEqual(binding?.projects, [project]);
  assert.ok(typeof binding?.boundAt === "string" && binding.boundAt, "binding creation identity is unavailable");
  return Object.freeze({ tenant, youtrackUrl, boundBy: binder, boundAt: binding.boundAt, project });
}

/** A binding row read later is not creation proof: the server's response to
 * this request must contain the one-time token of a fresh bind. */
export function recordCreatedBinding(result, expected) {
  assert.ok(result && result.unchanged === undefined && !result.error && result.probe &&
    typeof result.bridgeToken === "string" && result.bridgeToken.length > 0 &&
    result.install?.serviceBridgeToken === result.bridgeToken && typeof result.install?.serviceUrl === "string",
  "IdP bind did not return this request's fresh creation evidence; preserving any existing binding");
  return recordOwnedBinding(result.binding, expected);
}

export function isIdpBindResponse(response, tenant) {
  try {
    const request = response.request();
    const body = request.postDataJSON();
    return request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/extensionEndpoints/") &&
      body?.method === "idp/bind" && body?.params?.tenant === tenant;
  } catch { return false; }
}

export function assertOwnedBinding(bindings, proof) {
  assert.ok(proof && Array.isArray(bindings), "owned binding proof and inventory are required");
  const matching = bindings.filter((binding) => binding.tenant === proof.tenant);
  assert.equal(matching.length, 1, "owned IdP binding is absent or ambiguous");
  const current = recordOwnedBinding(matching[0], { tenant: proof.tenant, youtrackUrl: proof.youtrackUrl,
    project: proof.project, binder: proof.boundBy });
  assert.deepEqual(current, proof, "IdP binding changed since this run created it");
}
