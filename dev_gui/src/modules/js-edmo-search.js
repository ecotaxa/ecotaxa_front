'use strict';
// Search organizations: the ones already in EcoTaxa, or official ones from EDMO (https://edmo.seadatanet.org/)
// and ROR (https://ror.org/) when creating one.
// Suggestions show their EDMO and/or ROR codes.
import {
  fetchSettings
} from '../modules/utils.js';
const LOCAL_SEARCH_URL = '/api/organizations/search?name=';
const EDMO_SEARCH_URL = '/api/organizations/edmo_search?name=';
const ROR_SEARCH_URL = '/api/organizations/ror_search?name=';

// The code of a directory, e.g. 'edmo', in organization directories, e.g. "edmo:1278,ror:xxx", empty if none
function directoryCode(directories, directory) {
  const prefix = directory + ':';
  const entry = (directories || '').split(',').map(an_entry => an_entry.trim()).find(an_entry => an_entry.startsWith(prefix));
  return (entry) ? entry.substring(prefix.length) : '';
}

function codesLabel(edmo, ror) {
  return [(edmo !== '') ? 'EDMO ' + edmo : '', (ror !== '') ? 'ROR ' + ror : ''].filter(label => label !== '').join(' - ');
}

async function fetchJson(url) {
  const response = await fetch(url, fetchSettings());
  if (!response.ok) throw new Error(url + ' ' + response.status);
  return response.json();
}

// Organizations matching query, as {name, code (EDMO), ror, label}:
// the ones in EcoTaxa, or with withedmo (for creating one) the ones from EDMO then ROR not yet in EcoTaxa.
// token: the registration token, which gives an unlogged user access to EDMO and ROR search
export async function searchOrganizations(query, token = '', withedmo = false) {
  const tokenparam = (token) ? '&token=' + encodeURIComponent(token) : '';
  // Suggestions are a help, the organization can be created without them, so one source failing does not hide the others
  const [local, edmo, ror] = (await Promise.allSettled([
    fetchJson(LOCAL_SEARCH_URL + encodeURIComponent('%' + query + '%')),
    (withedmo) ? fetchJson(EDMO_SEARCH_URL + encodeURIComponent(query) + tokenparam) : [],
    (withedmo) ? fetchJson(ROR_SEARCH_URL + encodeURIComponent(query) + tokenparam) : []
  ])).map(result => {
    if (result.status === 'fulfilled') return result.value;
    console.log('organization search', result.reason);
    return [];
  });
  const found = [];
  const localnames = new Set();
  const localcodes = new Set();
  const localrors = new Set();
  local.forEach(organization => {
    const code = directoryCode(organization.directories, 'edmo');
    const rorid = directoryCode(organization.directories, 'ror');
    // when creating, the ones in EcoTaxa are only used to leave them out of EDMO and ROR ones
    if (!withedmo) found.push({
      name: organization.name,
      code: code,
      ror: rorid,
      label: codesLabel(code, rorid)
    });
    localnames.add(organization.name.toLowerCase());
    if (code !== '') localcodes.add(code);
    if (rorid !== '') localrors.add(rorid);
  });
  edmo.forEach(organization => {
    const code = String(organization.code);
    if (localcodes.has(code) || localnames.has(organization.name.toLowerCase())) return;
    localnames.add(organization.name.toLowerCase());
    found.push({
      name: organization.name,
      code: code,
      ror: '',
      label: codesLabel(code, '')
    });
  });
  // ROR is for the ones not in EDMO
  ror.forEach(organization => {
    const rorid = String(organization.ror_id);
    if (localrors.has(rorid) || localnames.has(organization.name.toLowerCase())) return;
    localnames.add(organization.name.toLowerCase());
    found.push({
      name: organization.name,
      code: '',
      ror: rorid,
      label: codesLabel('', rorid)
    });
  });
  return found;
}
