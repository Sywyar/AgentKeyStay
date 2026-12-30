/** An expected refusal. The API sends `code` to the caller. Anything else becomes "internal_error". */
export class Refused extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
