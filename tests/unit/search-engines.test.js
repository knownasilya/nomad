// The user's search engines (app/lib/search-engines.ts): which one a search goes to, and what the
// list becomes when the user picks or removes one in Settings → General.

import { describe, it, expect } from 'vitest';
import {
  usableEngines,
  defaultEngine,
  selectEngine,
  removeEngine,
} from '../../app/lib/search-engines.ts';

const startpage = { name: 'Startpage', url: 'https://startpage.com/do/dsearch?query=' };
const ddg = { name: 'DuckDuckGo', url: 'https://www.duckduckgo.com/?q=' };
const google = { name: 'Google', url: 'https://www.google.com/search?q=' };

describe('defaultEngine', () => {
  it('is the selected one', () => {
    expect(defaultEngine([startpage, { ...ddg, selected: true }, google])).toEqual({
      ...ddg,
      selected: true,
    });
  });

  it('is the first when none is selected', () => {
    expect(defaultEngine([ddg, google])).toBe(ddg);
  });

  it('skips entries it cannot search with', () => {
    expect(defaultEngine([null, { name: 'x' }, { name: 'y', url: '' }, google])).toBe(google);
    expect(usableEngines('nope')).toEqual([]);
    expect(defaultEngine(undefined)).toBe(null);
    expect(defaultEngine([])).toBe(null);
  });
});

describe('selectEngine', () => {
  it('selects only the one picked', () => {
    const list = selectEngine([{ ...startpage, selected: true }, ddg, google], 2);
    expect(list).toEqual([startpage, ddg, { ...google, selected: true }]);
    expect(defaultEngine(list).name).toBe('Google');
  });

  it('ignores an index outside the list', () => {
    const list = [{ ...startpage, selected: true }, ddg];
    expect(selectEngine(list, 5)).toBe(list);
    expect(selectEngine(list, -1)).toBe(list);
  });
});

describe('removeEngine', () => {
  it('removing the default makes the first one left the default', () => {
    const list = removeEngine([{ ...startpage, selected: true }, ddg, google], 0);
    expect(list.map((se) => se.name)).toEqual(['DuckDuckGo', 'Google']);
    expect(defaultEngine(list).name).toBe('DuckDuckGo');
    expect(list[0].selected).toBe(true);
  });

  it('removing the implicit default (none selected, first one) picks the next', () => {
    const list = removeEngine([startpage, ddg, google], 0);
    expect(defaultEngine(list).name).toBe('DuckDuckGo');
    expect(list[0].selected).toBe(true);
  });

  it('keeps the default when another one goes', () => {
    const list = removeEngine([startpage, { ...ddg, selected: true }, google], 0);
    expect(list).toEqual([{ ...ddg, selected: true }, google]);
  });

  it('keeps the first as the default when none was selected and another goes', () => {
    const list = removeEngine([ddg, startpage, google], 1);
    expect(defaultEngine(list).name).toBe('DuckDuckGo');
  });

  it('never removes the last engine', () => {
    const list = [{ ...ddg, selected: true }];
    expect(removeEngine(list, 0)).toBe(list);
  });
});
