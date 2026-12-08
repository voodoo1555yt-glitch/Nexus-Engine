/** Error thrown for any non-2xx response or network failure. */
export class NexusError extends Error {
  /** HTTP status, or 0 for network errors / timeouts. */
  readonly status: number;
  /** Machine-readable code, e.g. `validation_error`, `unauthorized`, `network_error`. */
  readonly code: string;
  /** Field-level details for validation errors. */
  readonly details?: Record<string, string>;

  constructor(status: number, code: string, message: string, details?: Record<string, string>) {
    super(message);
    this.name = "NexusError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get isValidation(): boolean {
    return this.code === "validation_error";
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

