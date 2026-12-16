// A Job's run that calls setJobCard without the `home` grant (ADR-0048 amendment).
//
// Taking a Job's card off the home page takes the grant away (vault.ts removeHomeCard, ai-vault.ts
// removeDashboardCard), so the Job's next run doesn't put it back. Its prompt or job.js still says to
// draw the card, though, and a call to a capability the turn doesn't have is refused, so every run
// after that failed with `capability "setJobCard" is not available` and notified the user's phone.
// The same happens when an edit to the Job's `writes` leaves `home` out. Such a call is skipped,
// not refused: it answers `JOB_CARD_SKIPPED`, and the run goes on. Only a Job's call is: anyone else
// still gets the refusal.

export const JOB_CARD_SKIPPED = Object.freeze({
  skipped: true,
  reason:
    'This Job doesn’t keep a card on the home page any more: the card was taken off, or the Job ' +
    'wasn’t let keep one. Nothing was drawn. Don’t call setJobCard again this run. The user can ' +
    'let it keep one again in My Library → Jobs (Keep a card on my home page).',
});

export type JobCardSkip = typeof JOB_CARD_SKIPPED;

type Catalog = { capabilities?: Array<{ name: string }> } | null | undefined;

// The answer for a call that is a Job's setJobCard its catalog doesn't offer, or null for any other
// call (assertCallAllowed then decides). `target` is the module call's target, `job` the turn's Job.
export function skippedJobCard(
  target: string,
  catalog: Catalog,
  job: { id?: string } | null | undefined
): JobCardSkip | null {
  if (target !== 'setJobCard' || !job?.id) return null;
  if (catalog?.capabilities?.some((c) => c.name === 'setJobCard')) return null;
  return JOB_CARD_SKIPPED;
}
