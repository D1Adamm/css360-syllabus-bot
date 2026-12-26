/** The wait a refusal asked for, in minutes, because nobody counts 593 seconds. */
export function waitText(retryAfterSeconds: number | undefined): string {
  if (retryAfterSeconds === undefined) {
    return 'Try again in a few minutes.';
  }
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return `Try again in ${minutes <= 1 ? 'about a minute' : `about ${minutes} minutes`}.`;
}
