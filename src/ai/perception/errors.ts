/** SPE: a refusal of the perception engine, with its HTTP status and a stable code. */
export class PerceptionError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'PerceptionError';
  }
}
