/** Assign the fields shared by the service's typed errors. */
export function assignServiceErrorFields(error, name, status, code, extra) {
  error.name = name;
  error.status = status;
  error.code = code;
  error.retryable = extra.retryable === true;
}
