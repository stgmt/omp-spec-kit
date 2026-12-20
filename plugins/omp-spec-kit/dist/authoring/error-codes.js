export const WRITE_ERROR_CODES = new Set([
  "INVALID_REQUEST",
  "PATH_FORBIDDEN",
  "VALIDATION_FAILED",
  "CONFLICT",
  "RECOVERY_REQUIRED",
  "DEADLINE_EXCEEDED",
  "CONCURRENT_READ",
  "ROLLBACK_FAILED",
  "INTERNAL_ERROR",
  "INSTRUCTION_REQUIRED",
  "INVALID_GUIDE_SELECTOR",
  "UNKNOWN_GUIDE_KIND",
  "GUIDE_UNAVAILABLE",
  "UNSUPPORTED_GUIDE_ACTION",
  "SEMANTIC_REVIEW_REQUIRED",
  "SEMANTIC_REVIEW_PROTECTED",
  "SEMANTIC_REVIEW_UNAVAILABLE",
  // A semantic decision must carry a plain-language line per target: an owner
  // cannot confirm identifiers alone.
  "REVIEW_BRIEF_REQUIRED",
  "PRESERVATION_STORE_UNAVAILABLE",
  "PRESERVATION_CONFIRM_UNAVAILABLE",
  "ELICITATION_REQUIRED",
  "CLAIM_HELD",
  "UNAVAILABLE",
  "VERSION_EXISTS",
  // Admission refusals. Without an entry here safeErrorCode collapses every one
  // of them to VALIDATION_FAILED and the caller loses the fix plan.
  "SPEC_NOT_READY",
  "TASK_NOT_TRACEABLE",
  "TASK_DOCUMENT_BYPASS",
  "BACKLOG_FORBIDDEN",
  "SCENARIO_NOT_TRACEABLE",
  "REQUIREMENTS_DOC_REQUIRED",
  "BDD_COVERAGE_INCOMPLETE",
  "BDD_COVERAGE_UNAVAILABLE",
  "BDD_COVERAGE_PROTECTED",
  // Project glossary reads: the three outcomes stay distinct so a caller can
  // tell "create the glossary" from "the repository is unreachable".
  "GLOSSARY_PROJECT_INVALID",
  "GLOSSARY_BRANCH_MISSING",
  "GLOSSARY_UNAVAILABLE",
]);

export function isRetryable(code) {
  return (
    code === "CONFLICT" ||
    code === "DEADLINE_EXCEEDED" ||
    code === "CONCURRENT_READ" ||
    code === "RECOVERY_REQUIRED" ||
    code === "ROLLBACK_FAILED" ||
    code === "UNAVAILABLE" ||
    code === "BDD_COVERAGE_UNAVAILABLE" ||
    code === "PRESERVATION_STORE_UNAVAILABLE" ||
    code === "PRESERVATION_CONFIRM_UNAVAILABLE" ||
    code === "GLOSSARY_UNAVAILABLE"
  );
}

export function safeErrorCode(code) {
  if (WRITE_ERROR_CODES.has(code)) return code;
  if (code === "DOC_NOT_FOUND" || code === "NOT_FOUND") return "PATH_FORBIDDEN";
  return "VALIDATION_FAILED";
}

export function error(code, message, extra = {}) {
  const normalizedCode = safeErrorCode(code);
  return {
    ok: false,
    error: {
      code: normalizedCode,
      message,
      retryable: isRetryable(normalizedCode),
      requestId: extra.requestId ?? null,
      proposalHash: extra.proposalHash ?? null,
      changedPaths: extra.changedPaths ?? [],
      findings: extra.findings ?? [],
      ...extra,
    },
  };
}
