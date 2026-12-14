// The sites the user let their AI send to for 3 months (bg/ai/send-grants.js, ADR-0037 amendment),
// for nomad://ai/sites. Internal-only; changes only from nomad://ai. See bg/ai-sites.ts.
export default {
  list: 'promise', // -> { grants: [{ host, grantedAt, until }], days } soonest to end first
  extend: 'promise', // (host) -> { host, grantedAt, until }: another 3 months from now
  remove: 'promise', // (host): the next request there asks again
  watch: 'readable', // 'changed' when a site is added, extended or removed
  // The runtime and model a drive's own pages use (#299; bg/ai/drive-ai.ts). Changes only from
  // nomad://site-info and nomad://ai.
  driveAi: 'promise', // (url) -> { runtime, model } | null
  setDriveAi: 'promise', // (url, { runtime, model } | null) -> the pick
  runtimes: 'promise', // -> { active, model, runtimes: [{ id, name, available, models, labels, model }] }
};
