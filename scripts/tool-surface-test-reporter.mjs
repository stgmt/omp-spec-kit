// Preserve Node's test-runner result, including the assertion that actually
// failed. Stdout from the test itself is not accepted as evidence.
export default async function* report(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const data = event.data;
    const error = data.details?.error;
    const cause = error?.cause ?? error;
    const wrappedErrors = [];
    const pending = [cause?.actual, cause?.cause];
    const seen = new Set();
    while (pending.length) {
      const value = pending.pop();
      if (!value || typeof value !== "object" || seen.has(value)) continue;
      seen.add(value);
      if (typeof value.message === "string" || typeof value.code === "string") {
        wrappedErrors.push({ name: value.name, code: value.code, message: value.message });
      }
      pending.push(value.cause, value.actual);
      if (Array.isArray(value.errors)) pending.push(...value.errors);
    }
    yield JSON.stringify({
      event: event.type,
      name: data.name,
      file: data.file,
      nesting: data.nesting,
      type: data.details?.type,
      skip: data.skip ?? false,
      todo: data.todo ?? false,
      failureType: error?.failureType,
      code: cause?.code,
      message: cause?.message,
      stack: cause?.stack,
      wrappedErrors,
    }) + "\n";
  }
}
