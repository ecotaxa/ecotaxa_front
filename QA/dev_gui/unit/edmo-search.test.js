import { describe, it, expect, vi, afterEach } from 'vitest';
import { searchOrganizations } from '@modules/js-edmo-search.js';

// fetch answering by URL prefix; an Error answer is a failing source
function mockFetch(answers) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    calls.push(url);
    const key = Object.keys(answers).find(prefix => url.startsWith(prefix));
    const answer = answers[key];
    if (answer instanceof Error) return { ok: false, status: 500, json: async () => null };
    return { ok: true, status: 200, json: async () => answer || [] };
  }));
  return calls;
}

const LOCAL = '/api/organizations/search';
const EDMO = '/api/organizations/edmo_search';
const ROR = '/api/organizations/ror_search';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('searchOrganizations', () => {
  it('lists only EcoTaxa organizations when not creating', async () => {
    const calls = mockFetch({
      [LOCAL]: [{ name: 'IMEV', directories: 'edmo:1278,ror:02en5vm52' }],
    });
    const found = await searchOrganizations('imev');
    expect(found).toEqual([
      { name: 'IMEV', code: '1278', ror: '02en5vm52', label: 'EDMO 1278 - ROR 02en5vm52' },
    ]);
    expect(calls.some(url => url.startsWith(EDMO) || url.startsWith(ROR))).toBe(false);
  });

  it('adds EDMO then ROR ones not already known when creating', async () => {
    const calls = mockFetch({
      [LOCAL]: [{ name: 'Known', directories: 'edmo:1,ror:0aaaaaa11' }],
      [EDMO]: [{ code: 1, name: 'Known' }, { code: 2, name: 'Sorbonne University' }],
      [ROR]: [
        { ror_id: '0aaaaaa11', name: 'Known in ROR' },
        { ror_id: '02en5vm52', name: 'sorbonne university' },
        { ror_id: '05f82e368', name: 'Université Paris Cité' },
      ],
    });
    const found = await searchOrganizations('univ', 'tok', true);
    expect(found).toEqual([
      { name: 'Sorbonne University', code: '2', ror: '', label: 'EDMO 2' },
      { name: 'Université Paris Cité', code: '', ror: '05f82e368', label: 'ROR 05f82e368' },
    ]);
    expect(calls.find(url => url.startsWith(ROR))).toBe(ROR + '?name=univ&token=tok');
  });

  it('keeps the other sources when one fails', async () => {
    mockFetch({
      [LOCAL]: [],
      [EDMO]: new Error('down'),
      [ROR]: [{ ror_id: '02en5vm52', name: 'Sorbonne Université' }],
    });
    const found = await searchOrganizations('sorbonne', '', true);
    expect(found).toEqual([
      { name: 'Sorbonne Université', code: '', ror: '02en5vm52', label: 'ROR 02en5vm52' },
    ]);
  });
});
