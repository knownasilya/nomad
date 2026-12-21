import * as historyDb from '../../dbs/history';
const hdb: any = historyDb; // pass-through spreads into fixed-arity db fns
import { findTab, getWindowActiveSpaceId } from '../../ui/tabs/manager';
import { findWebContentsParentWindow } from '../../lib/electron';

// The Space a history call is about: the caller's tab's Space, or — for the shell window, which isn't
// a tab (its sidebar's History view) — the Space its window shows.
function getCallerSpaceId(sender) {
  const tab = findTab(sender);
  if (tab?.spaceId) return tab.spaceId;
  const win = sender ? findWebContentsParentWindow(sender) : null;
  return win ? getWindowActiveSpaceId(win) ?? undefined : undefined;
}

// exported api
// =

export default {
  async addVisit(...args) {
    return hdb.addVisit(0, ...args);
  },

  async getVisitHistory(opts) {
    return historyDb.getVisitHistory(0, opts, getCallerSpaceId(this.sender));
  },

  async getMostVisited(opts) {
    return historyDb.getMostVisited(0, opts, getCallerSpaceId(this.sender));
  },

  async search(...args) {
    return hdb.search(...args);
  },

  async removeVisit(...args) {
    return hdb.removeVisit(...args);
  },

  async removeAllVisits(...args) {
    return hdb.removeAllVisits(...args);
  },

  async removeVisitsAfter(...args) {
    return hdb.removeVisitsAfter(...args);
  },
};
