/** The wait a refusal asked for, in minutes, because nobody counts 593 seconds. */
export function waitText(retryAfterSeconds: number | undefined): string {
  if (retryAfterSeconds === undefined) {
    return 'Try again in a few minutes.';
  }
  return `Try again in ${minutesText(retryAfterSeconds)}.`;
}

/** A length of time, rounded up to whole minutes. */
export function minutesText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? 'about a minute' : `about ${minutes} minutes`;
}
