/**
 * An expected refusal. The API sends `code` to the caller, and `about` when only one of several
 * repositories is the problem. Anything else becomes "internal_error".
 */
export class Refused extends Error {
  readonly status: number;
  readonly code: string;
  readonly about: string | undefined;
  constructor(status: number, code: string, about?: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.about = about;
  }
}
