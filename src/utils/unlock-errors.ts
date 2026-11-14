/** Typed errors returned by the private promo-unlock endpoint. */
export class UnlockApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'UnlockApiError';
    this.status = status;
  }
}

/** Only a confirmed Toby Plus entitlement denial should open the paywall. */
export function isTobyPlusRequiredError(error: unknown): boolean {
  return error instanceof UnlockApiError &&
    error.status === 401 &&
    /Toby Plus is required to reveal promo codes/i.test(error.message);
}
