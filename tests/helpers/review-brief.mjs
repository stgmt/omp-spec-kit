// Older semantic-review tests call reviewSemantic directly with decisions and
// an id/sha256/reason but without the plain-language reviewBrief lines the MCP
// contract requires. Keep the shared default exactly like guided-client.mjs so
// those tests can focus on the behavior they exercise without repeating the
// same boilerplate in every file.
export function withDefaultReviewBrief(args) {
  if (args?.intent !== "reviewSemantic" || !Array.isArray(args.decisions) || args.decisions.length === 0 ||
      Array.isArray(args.reviewBrief)) return args;
  return {
    ...args,
    reviewBrief: args.decisions.map((decision) => ({
      id: decision.id,
      line: decision.decision === "reject"
        ? `Reject ${decision.id}: content reviewed in this flow is not accepted as written`
        : `Accept ${decision.id}: content reviewed in this flow is accepted as written`,
    })),
  };
}
