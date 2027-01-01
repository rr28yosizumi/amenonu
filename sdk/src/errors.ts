export class AmenonuError extends Error {
  readonly name = "AmenonuError";
  constructor(
    readonly code: string,
    message = code,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
export function isAmenonuError(e: unknown): e is AmenonuError {
  return e instanceof AmenonuError;
}
