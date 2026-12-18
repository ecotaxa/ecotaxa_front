import { describe, it, expect, vi, afterEach } from 'vitest';
import { JsTomSelect } from '@modules/js-tom-select.js';
import { samples_filters, focus_target, point_radius, point_step, selection_params, count_label, legend_entries, zoom_step, cell_size, geo_precision, zone_inside, in_zones, zone_points, group_cell, point_parts, spread_offsets, point_key, SPREAD_MAX, pick_random, nearest_target, spread_ease, piled_at, own_on_top, own_count_text, own_share } from '@modules/js-map.js';

afterEach(() => {
  document.querySelectorAll('.test-page').forEach((el) => el.remove());
});

// same markup as v2/explore/index.html
function filtersPage() {
  const div = document.createElement('div');
  div.className = 'test-page';
  div.innerHTML = `<div id="menu"><button type="button" id="trigger" aria-expanded="false" disabled>Filters</button>
    <form id="form">
      <div><label for="filt_projid">Projects</label>
      <select id="filt_projid" name="projid" class="js-autocomplete" data-type="exploreproject" multiple></select></div>
      <div><label for="filt_mapn">North</label><input id="filt_mapn" name="MapN" type="number" step="any"></div>
      <div><label for="filt_maps">South</label><input id="filt_maps" name="MapS" type="number" step="any"></div>
      <button type="submit" id="apply">Apply</button><button type="reset" id="reset">Reset</button>
    </form></div><span id="text"></span>`;
  document.body.append(div);
  const form = div.querySelector('#form');
  const select = div.querySelector('select');
  JsTomSelect.applyTo(select);
  const load = vi.fn(async () => true);
  const selection = { clear: vi.fn() };
  const map = { getViewport: () => document.createElement('div') };
  const focus = vi.fn(async () => {});
  samples_filters(form, map, selection, load, div.querySelector('#text'), focus);
  return { div, form, select, load, selection, focus, menu: div.querySelector('#menu'), text: div.querySelector('#text') };
}

const tags = (text) => [...text.querySelectorAll('.item')].map((tag) => tag.firstChild.textContent);
const removeTag = (text, label) => [...text.querySelectorAll('.item')]
  .find((tag) => tag.firstChild.textContent === label).querySelector('.remove').click();

describe('js-map samples filters', () => {
  it('removes a project from its tag, from the form and the search', async () => {
    const { div, select, load, text } = filtersPage();
    select.tomselect.addOptions([{ id: 12, text: 'Tara' }, { id: 13, text: 'Malina' }]);
    select.tomselect.addItems(['12', '13']);
    div.querySelector('#filt_mapn').value = '50';
    div.querySelector('#apply').click();
    removeTag(text, 'Projects: Tara');
    expect(tags(text)).toEqual(['Projects: Malina', 'North: 50']);
    expect(select.tomselect.items).toEqual(['13']);
    expect(load).toHaveBeenLastCalledWith('projid=13&MapN=50');
  });

  it('removes a number from its tag, the form staying closed', async () => {
    const { div, load, text } = filtersPage();
    const north = div.querySelector('#filt_mapn');
    north.value = '50';
    div.querySelector('#apply').click();
    removeTag(text, 'North: 50');
    expect(north.value).toBe('');
    expect(tags(text)).toEqual([]);
    expect(load).toHaveBeenLastCalledWith('');
    expect(div.querySelector('#trigger').getAttribute('aria-expanded')).toBe('false');
  });

  it('does not apply the values changed in the form when removing a tag', async () => {
    const { div, load, text } = filtersPage();
    const north = div.querySelector('#filt_mapn');
    const south = div.querySelector('#filt_maps');
    north.value = '50';
    south.value = '-10';
    div.querySelector('#apply').click();
    north.value = '60';
    removeTag(text, 'South: -10');
    expect(load).toHaveBeenLastCalledWith('MapN=50');
    expect(tags(text)).toEqual(['North: 50']);
    // not the applied value any more: left as typed
    expect(north.value).toBe('60');
  });

  it('displays the applied filters as tags, with the project names', async () => {
    const { div, select, load, selection, text } = filtersPage();
    select.tomselect.addOptions([{ id: 12, text: 'Tara' }, { id: 13, text: 'Malina' }]);
    select.tomselect.addItems(['12', '13']);
    div.querySelector('#filt_mapn').value = '50';
    div.querySelector('#apply').click();
    expect(tags(text)).toEqual(['Projects: Tara', 'Projects: Malina', 'North: 50']);
    expect(load).toHaveBeenCalledWith('projid=12%2C13&MapN=50');
    expect(selection.clear).toHaveBeenCalled();
  });

  it('opens and closes the form with its button', async () => {
    const { div } = filtersPage();
    const trigger = div.querySelector('#trigger');
    // enabled once the map is ready
    expect(trigger.disabled).toBe(false);
    trigger.click();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    trigger.click();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the form when applied, the focus back on the button', async () => {
    const { div } = filtersPage();
    const trigger = div.querySelector('#trigger');
    trigger.click();
    div.querySelector('#filt_mapn').focus();
    div.querySelector('#apply').click();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps the form open on reset', async () => {
    const { div } = filtersPage();
    const trigger = div.querySelector('#trigger');
    trigger.click();
    div.querySelector('#reset').click();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('empties the text on reset', async () => {
    const { div, text, load } = filtersPage();
    div.querySelector('#filt_maps').value = '-10';
    div.querySelector('#apply').click();
    expect(tags(text)).toEqual(['South: -10']);
    div.querySelector('#reset').click();
    expect(tags(text)).toEqual([]);
    expect(load).toHaveBeenLastCalledWith(undefined);
  });
});

describe('js-map focus on the applied filters', () => {
  const entry = (name, value) => ({ name, value, label: name, text: value });

  it('moves the map once the samples are loaded, with the applied filters', async () => {
    const { div, load, focus } = filtersPage();
    div.querySelector('#filt_maps').value = '-60';
    div.querySelector('#apply').click();
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    expect(load).toHaveBeenCalledBefore(focus);
    expect(focus.mock.calls[0][0].map(({ name, value }) => [name, value])).toEqual([['MapS', '-60']]);
  });

  it('moves the map back to the whole world on reset and when the last tag is removed', async () => {
    const { div, text, focus } = filtersPage();
    div.querySelector('#filt_mapn').value = '50';
    div.querySelector('#apply').click();
    removeTag(text, 'North: 50');
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(2));
    expect(focus).toHaveBeenLastCalledWith([]);
    div.querySelector('#reset').click();
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(3));
    expect(focus).toHaveBeenLastCalledWith([]);
  });

  it('does not move the map when a newer load replaced this one', async () => {
    const { div, load, focus } = filtersPage();
    load.mockResolvedValueOnce(false);
    div.querySelector('#apply').click();
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
  });

  it('shows Antarctic samples in the Antarctic view', () => {
    const lonlats = [[-60, -65], [140, -66.5]];
    expect(focus_target([entry('projid', '12')], lonlats)).toEqual({ points: lonlats, view: 'south' });
  });

  it('shows Arctic samples in the Arctic view', () => {
    expect(focus_target([], [[10, 78], [-150, 72]]).view).toBe('north');
  });

  it('stays in the world view for samples at mid latitudes or in both zones', () => {
    expect(focus_target([], [[5, 43], [-20, 70]]).view).toBe('world');
    expect(focus_target([], [[0, -70], [0, 75]]).view).toBe('world');
  });

  it('shows the complete box of the filters rather than the samples', () => {
    const box = ['MapN', '-62', 'MapS', '-78', 'MapW', '-70', 'MapE', '-30'];
    const entries = [];
    for (let i = 0; i < box.length; i += 2) entries.push(entry(box[i], box[i + 1]));
    const target = focus_target(entries, [[0, 10]]);
    expect(target.view).toBe('south');
    const lons = target.points.map(p => p[0]);
    const lats = target.points.map(p => p[1]);
    expect([Math.min(...lons), Math.max(...lons)]).toEqual([-70, -30]);
    expect([Math.min(...lats), Math.max(...lats)]).toEqual([-78, -62]);
  });

  it('crosses the antimeridian when west is greater than east', () => {
    const entries = [entry('MapN', '10'), entry('MapS', '-10'), entry('MapW', '170'), entry('MapE', '-170')];
    const lons = focus_target(entries, []).points.map(p => p[0]);
    expect([Math.min(...lons), Math.max(...lons)]).toEqual([170, 190]);
  });

  it('uses the samples when the box is not complete', () => {
    const lonlats = [[5, 43]];
    expect(focus_target([entry('MapN', '50')], lonlats).points).toEqual(lonlats);
  });

  it('does not move without box nor samples', () => {
    expect(focus_target([entry('projid', '12')], [])).toBeNull();
  });
});

describe('js-map grouped samples', () => {
  const one = (sampleid, projid) => ({ sampleid, nb: 1, projids: [projid] });

  it('asks for the panel of a single sample', () => {
    expect(selection_params([one(7, 3)])).toEqual({ samples: '7', projects: '3' });
  });

  it('asks for the projects table of several samples', () => {
    expect(selection_params([one(7, 3), one(8, 4), one(9, 3)])).toEqual({ samples: '', projects: '3,4' });
  });

  it('asks for the projects table of a grouped point, even alone', () => {
    expect(selection_params([{ sampleid: 7, nb: 5, projids: [3, 4] }])).toEqual({ samples: '', projects: '3,4' });
    expect(selection_params([{ sampleid: 7, nb: 2, projids: [3] }, one(9, 5)])).toEqual({ samples: '', projects: '3,5' });
  });

  it('asks for nothing without selection', () => {
    expect(selection_params([])).toEqual({ samples: '', projects: '' });
  });

  it('draws grouped samples bigger, within a limit', () => {
    expect(point_radius(3.5, 1)).toBe(3.5);
    expect(point_radius(3.5, undefined)).toBe(3.5);
    expect(point_radius(3.5, 8)).toBeCloseTo(8.3);
    // hundreds and thousands apart
    expect(point_radius(3.5, 2000) - point_radius(3.5, 200)).toBeGreaterThan(5);
    expect(point_radius(3.5, 1e9)).toBe(25.5);
  });

  it('colors a single sample lighter than the grouped ones, whatever their number', () => {
    expect(point_step(1)).toBe(0);
    expect(point_step(undefined)).toBe(0);
    expect([2, 7, 512, 1e9].map(point_step)).toEqual([1, 1, 1, 1]);
  });

  it('labels the number of samples of a point, translated', () => {
    const item = document.createElement('div');
    item.dataset.sampletext = 'échantillon';
    item.dataset.samplestext = 'échantillons';
    expect(count_label(item, 1)).toBe('1 échantillon');
    expect(count_label(item, 42)).toBe('42 échantillons');
    expect(count_label(document.createElement('div'), 3)).toBe('3 samples');
  });

  it('has a legend for samples, groups and the selection when there is one', () => {
    const keys = (entries) => entries.map(e => e.key);
    expect(keys(legend_entries({}, true))).toEqual(['sample', 'many', 'selected']);
    expect(keys(legend_entries({}, false))).toEqual(['sample', 'many']);
    const labels = legend_entries({ sample: 'échantillon', many: 'groupes', selected: 'choisi' }, true).map(e => e.label);
    expect(labels).toEqual(['échantillon', 'groupes', 'choisi']);
    expect(legend_entries({}, false)[0].label).toBe('sample');
  });
});

describe('js-map grouping by zoom step and zone on screen', () => {
  it('halves the grouping cells at each zoom step', () => {
    expect(zoom_step(undefined)).toBe(0);
    expect(zoom_step(-1)).toBe(0);
    expect(zoom_step(2.9)).toBe(2);
    expect(cell_size(0)).toBe(45);
    expect(cell_size(1)).toBe(22.5);
    expect(cell_size(zoom_step(9.2))).toBeCloseTo(45 / 512);
    // the back-end cells are never finer than 0.001 degree: deeper, the same step
    expect(zoom_step(15.5)).toBe(15);
    expect(zoom_step(25)).toBe(16);
    expect(cell_size(15)).toBeCloseTo(45 / 2 ** 15);
    expect(cell_size(16)).toBe(1e-3);
    expect(cell_size(30)).toBe(1e-3);
  });

  it('asks positions about a pixel precise, a power of 10 degrees within the back-end bounds', () => {
    // 45 / 32 = 1.4 degree per pixel at zoom step 0
    expect(geo_precision(cell_size(0))).toBe(1);
    expect(geo_precision(cell_size(5))).toBeCloseTo(0.01);
    expect(geo_precision(cell_size(9))).toBeCloseTo(0.001);
    // never finer than 0.001, never coarser than 10 degrees
    expect(geo_precision(cell_size(16))).toBe(1e-3);
    expect(geo_precision(1e-6)).toBe(1e-3);
    expect(geo_precision(10000)).toBe(10);
  });

  it('knows when the view is still inside the fetched zone', () => {
    const fetched = { N: 50, S: -10, W: -20, E: 40 };
    expect(zone_inside({ N: 40, S: 0, W: -10, E: 30 }, fetched)).toBe(true);
    expect(zone_inside({ N: 55, S: 0, W: -10, E: 30 }, fetched)).toBe(false);
    expect(zone_inside({ N: 40, S: 0, W: -30, E: 30 }, fetched)).toBe(false);
    // a missing side doesn't limit: inside only if the fetched zone doesn't limit it either
    expect(zone_inside({ N: 40, S: 0 }, fetched)).toBe(false);
    expect(zone_inside({ N: 40, S: 0, W: -10, E: 30 }, { S: -80 })).toBe(true);
    expect(zone_inside({}, {})).toBe(true);
  });

  it('handles zones across the antimeridian', () => {
    const across = { N: 10, S: -10, W: 170, E: -170 };
    expect(zone_inside({ N: 5, S: -5, W: 175, E: -175 }, across)).toBe(true);
    expect(zone_inside({ N: 5, S: -5, W: 172, E: 178 }, across)).toBe(true);
    expect(zone_inside({ N: 5, S: -5, W: 160, E: -175 }, across)).toBe(false);
    // same ends, but the long way around the world
    expect(zone_inside({ N: 5, S: -5, W: -175, E: 175 }, across)).toBe(false);
  });
});

describe('js-map samples of the user apart', () => {
  function mapItem(owntext) {
    const item = document.createElement('div');
    item.dataset.sampletext = 'échantillon';
    item.dataset.samplestext = 'échantillons';
    if (owntext !== undefined) item.dataset.owntext = owntext;
    return item;
  }

  it('splits the public samples of a point and those of the user projects when logged in', () => {
    const logged = mapItem(JSON.stringify({ yours: 'dans vos projets' }));
    // the others, public or open: their number of samples
    expect(point_parts(logged, 12, 3)).toEqual([{ key: 'open', text: '9 échantillons' }, { key: 'own', text: '3 dans vos projets' }]);
    // all in the user's projects: no empty public part
    expect(point_parts(logged, 4, 4)).toEqual([{ key: 'own', text: '4 dans vos projets' }]);
    // nothing apart: no own sample, or a single sample
    expect(point_parts(logged, 12, 0)).toEqual([{ key: 'all', text: '12 échantillons' }]);
    expect(point_parts(logged, 1, 1)).toEqual([{ key: 'all', text: '1 échantillon' }]);
    // a single sample shows its name, a group its number
    // on the color of its point: the user's samples when one of them, logged in, else the public ones
    expect(point_parts(logged, 1, 1, 'st12_d50')).toEqual([{ key: 'own', text: 'st12_d50' }]);
    expect(point_parts(logged, 1, 0, 'st12_d50')).toEqual([{ key: 'name', text: 'st12_d50' }]);
    expect(point_parts(mapItem(), 1, 1, 'st12_d50')).toEqual([{ key: 'name', text: 'st12_d50' }]);
    expect(point_parts(mapItem(), 1, 0, 'st12_d50')).toEqual([{ key: 'name', text: 'st12_d50' }]);
    expect(point_parts(mapItem(), 12, 0, 'st12_d50')).toEqual([{ key: 'all', text: '12 échantillons' }]);
    // anonymous: just the number
    expect(point_parts(mapItem(), 12, 3)).toEqual([{ key: 'all', text: '12 échantillons' }]);
    // default words when the translations are missing
    expect(point_parts(mapItem('{}'), 5, 2)).toEqual([{ key: 'open', text: '3 échantillons' }, { key: 'own', text: '2 in your projects' }]);
  });

  it('adds the number of yours beside the total when logged in', () => {
    expect(own_count_text(mapItem(JSON.stringify({ yours: 'à vous' })), 30)).toBe(' (30 à vous)');
    expect(own_count_text(mapItem(), 30)).toBe('');
  });

  it('rounds the share of yours to 1/20, at least 1/20 when some', () => {
    expect(own_share(0, 12)).toBe(0);
    expect(own_share(undefined, 12)).toBe(0);
    expect(own_share(1, 1000)).toBe(0.05);
    expect(own_share(3, 12)).toBe(0.25);
    expect(own_share(12, 12)).toBe(1);
  });

  it('has a legend entry for the samples of the user when logged in', () => {
    const keys = (entries) => entries.map(e => e.key);
    expect(keys(legend_entries({}, true, true))).toEqual(['sample', 'own', 'many', 'selected']);
    expect(keys(legend_entries({}, true))).toEqual(['sample', 'many', 'selected']);
    expect(legend_entries({ own: 'vos échantillons' }, false, true)[1].label).toBe('vos échantillons');
  });
});

describe('js-map change of view keeps the zone on screen', () => {
  const north = { edge: 40 };
  const south = { edge: -40 };
  const lats = (points) => [Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[1]))];
  const lons = (points) => [Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[0]))];

  it('clips the zone to the latitudes the polar view shows', () => {
    // world view on the North Atlantic, to the Arctic: from its edge, 40°, up to the zone top
    const points = zone_points({ N: 70, S: 20, W: -60, E: 0 }, north);
    expect(lats(points)).toEqual([40, 70]);
    expect(lons(points)).toEqual([-60, 0]);
    // the whole world: the whole disk
    expect(lats(zone_points({}, north))).toEqual([40, 90]);
    expect(lats(zone_points({ N: -50 }, south))).toEqual([-90, -50]);
  });

  it('gives nothing when the new view shows none of the zone', () => {
    expect(zone_points({ N: 30, S: -30 }, north)).toBe(null);
    expect(zone_points({ N: 30, S: -30 }, south)).toBe(null);
  });

  it('stops mercator before the poles, and goes across the antimeridian', () => {
    // from the Arctic, pole on screen, to the world
    expect(lats(zone_points({ S: 50 }))).toEqual([50, 85]);
    expect(lons(zone_points({ N: 10, S: -10, W: 170, E: -170 }))).toEqual([170, 190]);
  });
});

describe('js-map click on grouped samples', () => {
  it('finds the cell of the group from its mean position', () => {
    expect(group_cell([7.3, 43.12], 11.25)).toEqual({ N: 45, S: 33.75, W: 0, E: 11.25 });
    expect(group_cell([-7.3, -43.12], 11.25)).toEqual({ N: -33.75, S: -45, W: -11.25, E: 0 });
    // the world edges
    expect(group_cell([179, 89], 45)).toEqual({ N: 90, S: 45, W: 135, E: 180 });
    expect(group_cell([-180, -90], 90)).toEqual({ N: 0, S: -90, W: -180, E: -90 });
  });
});

describe('js-map points of a selected zone', () => {
  it('finds a point in one of the zones, across the antimeridian too', () => {
    const zones = [{ N: 45, S: 30, W: -5, E: 35 }, { N: 10, S: -10, W: 170, E: -170 }];
    expect(in_zones([10, 40], zones)).toBe(true);
    expect(in_zones([175, 0], zones)).toBe(true);
    expect(in_zones([-175, 0], zones)).toBe(true);
    expect(in_zones([10, 50], zones)).toBe(false);
    expect(in_zones([160, 0], zones)).toBe(false);
    expect(in_zones([10, 40], [])).toBe(false);
  });
});

describe('js-map samples piled at the same place', () => {
  const apart = (offsets) => Math.min(...offsets.flatMap((a, i) => offsets.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))));

  it('spreads them apart around their place', () => {
    for (const n of [2, 3, 8, 9, 30, 200]) {
      const offsets = spread_offsets(n);
      expect(offsets).toHaveLength(n);
      // the selected points are 5px wide, with their outline
      expect(apart(offsets)).toBeGreaterThan(11);
      // off their place, under the points still there
      offsets.forEach(o => expect(Math.hypot(o[0], o[1])).toBeGreaterThanOrEqual(16));
    }
    // a few on a circle, the first one above
    const two = spread_offsets(2);
    expect(two[0][0]).toBeCloseTo(0);
    expect(two[0][1]).toBeCloseTo(-16);
  });

  it('leaves room around the place for the samples not spread of a big pile', () => {
    // a big pile: SPREAD_MAX spread, the others at the place, as one point of grouped samples up to 25px wide
    const hole = point_radius(3.5, 10000 - SPREAD_MAX) + 2;
    const offsets = spread_offsets(SPREAD_MAX, hole);
    expect(offsets).toHaveLength(SPREAD_MAX);
    expect(apart(offsets)).toBeGreaterThan(11);
    offsets.forEach(o => expect(Math.hypot(o[0], o[1])).toBeGreaterThanOrEqual(hole + 16));
    // a few around a hole: on the spiral too
    spread_offsets(3, hole).forEach(o => expect(Math.hypot(o[0], o[1])).toBeGreaterThanOrEqual(hole + 16));
    // the spread pile stays small on screen
    expect(Math.max(...offsets.map(o => Math.hypot(o[0], o[1])))).toBeLessThan(100);
  });

  it('draws the spread samples of a big pile at random', () => {
    const pile = Array.from({ length: 1000 }, (_, i) => i);
    const [drawn, others] = pick_random(pile, SPREAD_MAX);
    expect(drawn).toHaveLength(SPREAD_MAX);
    expect(others).toHaveLength(1000 - SPREAD_MAX);
    // each sample once, in one part or the other
    expect([...drawn, ...others].sort((a, b) => a - b)).toEqual(pile);
    // drawn by the random source: always the last remaining one, swapped with the drawn place
    const last = () => 0.999999;
    expect(pick_random(pile, 3, last)[0]).toEqual([999, 0, 1]);
    // a small pile: all, in their order
    expect(pick_random([3, 1, 2], SPREAD_MAX)).toEqual([[3, 1, 2], []]);
  });

  it('picks the spread point nearest to the mouse, within its reach', () => {
    const targets = [
      { feature: 'rest', pixel: [0, 0], reach: 20 },
      { feature: 'a', pixel: [30, 0], reach: 10 },
      { feature: 'b', pixel: [45, 0], reach: 10 }
    ];
    // between two points, the nearest one, even off both
    expect(nearest_target(targets, [36, 5]).feature).toBe('a');
    expect(nearest_target(targets, [40, -6]).feature).toBe('b');
    // the point of the samples not spread, at the place
    expect(nearest_target(targets, [12, 0]).feature).toBe('rest');
    // too far from any
    expect(nearest_target(targets, [30, 20])).toBe(null);
    expect(nearest_target([], [0, 0])).toBe(null);
  });

  it('spreads a pile smoothly, fast at first', () => {
    expect(spread_ease(0)).toBe(0);
    expect(spread_ease(1)).toBe(1);
    // more than half the way at a third of the time, always going out
    expect(spread_ease(1 / 3)).toBeGreaterThan(0.5);
    const steps = [0, 0.1, 0.3, 0.6, 0.9, 1].map(spread_ease);
    steps.slice(1).forEach((k, i) => expect(k).toBeGreaterThan(steps[i]));
  });

  it('keys a group apart from its lowest sample in the selection', () => {
    expect(point_key(1234, 1)).toBe(1234);
    expect(point_key(1234, undefined)).toBe(1234);
    expect(point_key(1234, 10000)).toBe('g1234');
    const selection = new Set([point_key(1234, 10000)]);
    // the sample alone is not selected by its pile
    expect(selection.has(point_key(1234, 1))).toBe(false);
  });

  it('finds several points at the same place on screen', () => {
    expect(piled_at([[10, 10], [10, 10], [11, 11]])).toBe(true);
    expect(piled_at([[10, 10], [14, 10]])).toBe(false);
    // a single point is no pile
    expect(piled_at([[10, 10]])).toBe(false);
    expect(piled_at([])).toBe(false);
  });
});

describe('js-map drawing order', () => {
  it('draws the points with samples of the user projects last, over the others', () => {
    const point = (sampleid, own) => ({ get: (key) => ({ sampleid, own })[key] });
    const sorted = [point(1, 1), point(2, 0), point(3, 2), point(4, undefined)].sort(own_on_top);
    expect(sorted.map(p => p.get('sampleid'))).toEqual([2, 4, 1, 3]);
  });
});
