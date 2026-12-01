'use strict';
import DOMPurify from 'dompurify';
import {
  fetchSettings,
  html_spinner
} from '../modules/utils.js';
import {
  JsComponents
} from '../modules/js-components.js';
// Global map of samples, OpenLayers full build loaded from cdnjs
const OL_URL = 'https://cdnjs.cloudflare.com/ajax/libs/openlayers/10.6.1/';
// polar projections definitions for OpenLayers
const PROJ4_URL = 'https://cdnjs.cloudflare.com/ajax/libs/proj4js/2.22.0/proj4.min.js';
// land and countries of Natural Earth, as vectors so that they can be drawn in any projection
const WORLD_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json';
const WORLD_ATTRIBUTION = '© <a href="https://www.naturalearthdata.com">Natural Earth</a>';
// depth steps of Natural Earth 10m bathymetry (200m to 10000m, planar lon/lat), made from ne_10m_bathymetry_all.zip with
// mapshaper -i ne_10m_bathymetry_[A-K]_*.shp combine-files -merge-layers force name=bathymetry -filter-fields depth
//   -simplify 3% keep-shapes -filter-slivers -dissolve depth -o bathymetry.json format=topojson quantization=100000
const BATHY_URL = '/static/map/bathymetry.json';
const MAX_DEPTH = 10000;
// default colors, the map ones are the --map-* css variables of the map element
const COLORS = {
  ocean: '#dbeafe',
  'ocean-deep': '#3b82f6',
  land: '#e7e5e4',
  border: '#a8a29e',
  graticule: 'rgba(87,83,78,0.35)',
  // colors of the theme: navy mainblue-900 for the samples, done for the selection
  // opaque: a translucent color turns muddy over the blue sea
  sample: '#10203b',
  // a single sample, a bit lighter: mainblue-700; the points darken to 'sample' with their number of samples.
  // Both dark: the points must stand out on the light sea, the deep blue and the land
  'sample-one': '#244d7c',
  'sample-stroke': '#ffffff',
  selected: '#1ffb53'
};

function map_colors(item) {
  const style = getComputedStyle(item);
  const colors = {};
  Object.entries(COLORS).forEach(([name, color]) => {
    colors[name] = style.getPropertyValue('--map-' + name).trim() || color;
  });
  return colors;
}

// color between c1 and c2, t from 0 to 1
function mix(ol, c1, c2, t) {
  const a = ol.color.asArray(c1);
  const b = ol.color.asArray(c2);
  return a.map((v, i) => (i < 3 ? Math.round(v + (b[i] - v) * t) : v + (b[i] - v) * t));
}
// round polar maps, from the pole down to the edge latitude
const POLAR = {
  north: {
    code: 'EPSG:3413',
    def: '+proj=stere +lat_0=90 +lat_ts=70 +lon_0=-45 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs',
    edge: 40,
    // samples displayed in the disk
    visible: (lat) => lat >= 40
  },
  south: {
    code: 'EPSG:3031',
    def: '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs',
    edge: -40,
    visible: (lat) => lat <= -40
  }
};
// beyond this latitude, the filtered zone is shown in the polar view of its hemisphere
const POLAR_FOCUS = 60;
const BOX = ['MapN', 'MapS', 'MapW', 'MapE'];

// where the map goes once the filters are applied, null to stay: the lon/lat points to fit and the view to use
// the lat/lon box of the filters when complete, else the filtered samples
function focus_target(entries, lonlats) {
  const box = {};
  entries.filter(({name}) => BOX.includes(name)).forEach(({name, value}) => {
    box[name] = parseFloat(value);
  });
  let points = lonlats;
  if (BOX.every(name => Number.isFinite(box[name]))) {
    // west greater than east: across the antimeridian
    const east = box.MapE < box.MapW ? box.MapE + 360 : box.MapE;
    // densified edges, curved in the polar views
    points = [];
    for (let i = 0; i <= 16; i++) {
      const lon = box.MapW + (east - box.MapW) * i / 16;
      points.push([lon, box.MapS], [lon, box.MapN]);
    }
  }
  if (!points.length) return null;
  const lats = points.map(p => p[1]);
  let view = 'world';
  if (Math.max(...lats) <= -POLAR_FOCUS) view = 'south';
  else if (Math.min(...lats) >= POLAR_FOCUS) view = 'north';
  return {
    points: points,
    view: view
  };
}
const loadings = {};

function load_script(url) {
  if (loadings[url]) return loadings[url];
  loadings[url] = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => {
      delete loadings[url];
      reject();
    };
    document.head.append(script);
  });
  return loadings[url];
}

async function load_ol() {
  if (window.ol) return window.ol;
  if (!loadings[OL_URL + 'dist/ol.js']) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = OL_URL + 'ol.css';
    document.head.append(link);
  }
  await load_script(OL_URL + 'dist/ol.js');
  return window.ol;
}

async function load_polar(ol) {
  if (ol.proj.get(POLAR.north.code)) return;
  await load_script(PROJ4_URL);
  Object.values(POLAR).forEach(polar => window.proj4.defs(polar.code, polar.def));
  ol.proj.proj4.register(window.proj4);
  Object.values(POLAR).forEach(polar => {
    // distance from the pole to the edge latitude, the graticule needs the extents
    const edge = ol.proj.fromLonLat([0, polar.edge], polar.code);
    polar.radius = Math.hypot(edge[0], edge[1]);
    const projection = ol.proj.get(polar.code);
    projection.setExtent([-polar.radius, -polar.radius, polar.radius, polar.radius]);
    projection.setWorldExtent(polar.edge > 0 ? [-180, polar.edge, 180, 90] : [-180, -90, 180, polar.edge]);
  });
}

// null if not available, the map is displayed without it
function load_json(url) {
  if (!loadings[url]) {
    loadings[url] = fetch(url).then(response => {
      if (!response.ok) throw new Error(response.statusText);
      return response.json();
    }).catch(err => {
      delete loadings[url];
      return null;
    });
  }
  return loadings[url];
}

// world-atlas polygons are spherical (d3-geo): rings cross the antimeridian and Antarctica goes around the pole.
// They are made planar in lon/lat before projection: continuous longitudes, rings around a pole closed through it.
function unwrap(coords) {
  const out = [coords[0].slice()];
  for (let i = 1; i < coords.length; i++) {
    let lon = coords[i][0];
    const prev = out[i - 1][0];
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    out.push([lon, coords[i][1]]);
  }
  return out;
}

function is_pole_ring(ring) {
  return ring.every(p => Math.abs(p[1]) > 89.9);
}

function close_ring(ring, pole_lat) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (Math.abs(last[0] - first[0]) < 180) return ring;
  // went once around the pole of its hemisphere
  const pole = ring.reduce((sum, p) => sum + p[1], 0) < 0 ? -pole_lat : pole_lat;
  return ring.slice(0, -1).concat([
    [last[0], pole],
    [first[0], pole], first.slice()
  ]);
}

// part of the ring on the polar side of the cut latitude, null if none
function clip_ring(ring, inside, cut) {
  const out = [];
  const cross = (a, b) => [a[0] + (cut - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), cut];
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) out.push(cross(a, b));
  }
  if (out.length < 3) return null;
  out.push(out[0].slice());
  // along the cut, follow the parallel: a straight line in polar projection would cross the disk
  const dense = [out[0]];
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1];
    const b = out[i];
    if (a[1] === cut && b[1] === cut) {
      const steps = Math.floor(Math.abs(b[0] - a[0]));
      for (let s = 1; s < steps; s++) dense.push([a[0] + (b[0] - a[0]) * s / steps, cut]);
    }
    dense.push(b);
  }
  return dense;
}

function clip_line(line, inside, cut) {
  const parts = [];
  let part = [];
  const cross = (a, b) => [a[0] + (cut - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), cut];
  line.forEach((b, i) => {
    const a = line[i - 1];
    if (a && inside(a) !== inside(b)) part.push(cross(a, b));
    if (inside(b)) part.push(b);
    else if (part.length) {
      parts.push(part);
      part = [];
    }
  });
  if (part.length) parts.push(part);
  return parts.filter(p => p.length > 1);
}

// land and countries borders, in lon/lat
let world_features = null;

// land and countries borders in the projection of the view, polar ones are cut a bit beyond the edge of the disk
function world_source(ol, world, projection, polar = null) {
  const source = new ol.source.Vector({
    attributions: WORLD_ATTRIBUTION
  });
  if (!world) return source;
  if (!world_features) world_features = new ol.format.TopoJSON({
    layerName: 'layer',
    layers: ['land', 'countries']
  }).readFeatures(world);
  let inside = () => true;
  let cut = 0;
  if (polar) {
    cut = polar.edge + (polar.edge > 0 ? -5 : 5);
    inside = polar.edge > 0 ? (p) => p[1] >= cut : (p) => p[1] <= cut;
  }
  // mercator stops before the poles
  const pole_lat = polar ? 90 : 85;
  const polygons = [];
  const lines = [];
  world_features.forEach(feature => {
    const geometry = feature.getGeometry();
    const coords = geometry.getType() === 'Polygon' ? [geometry.getCoordinates()] : geometry.getCoordinates();
    coords.forEach(polygon => {
      const rings = polygon.filter(ring => !is_pole_ring(ring)).map(unwrap);
      if (feature.get('layer') === 'land') {
        const clipped = rings.map(ring => close_ring(ring, pole_lat)).map(ring => (polar ? clip_ring(ring, inside, cut) : ring));
        // without its exterior ring, nothing left of the polygon
        if (clipped.length && clipped[0]) polygons.push(clipped.filter(ring => ring));
      } else {
        rings.forEach(ring => lines.push(...(polar ? clip_line(ring, inside, cut) : [ring])));
      }
    });
  });
  const land = new ol.Feature(new ol.geom.MultiPolygon(polygons).transform('EPSG:4326', projection));
  land.set('layer', 'land');
  const borders = new ol.Feature(new ol.geom.MultiLineString(lines).transform('EPSG:4326', projection));
  borders.set('layer', 'borders');
  source.addFeatures([land, borders]);
  return source;
}

// depth steps, in lon/lat
let bathy_features = null;

// one feature by depth step, the step polygons cover the deeper ones
function bathy_source(ol, bathy, projection, polar = null) {
  const source = new ol.source.Vector();
  if (!bathy) return source;
  if (!bathy_features) bathy_features = new ol.format.TopoJSON().readFeatures(bathy);
  let inside = () => true;
  let cut = 0;
  if (polar) {
    cut = polar.edge + (polar.edge > 0 ? -5 : 5);
    inside = polar.edge > 0 ? (p) => p[1] >= cut : (p) => p[1] <= cut;
  }
  // unlike world-atlas, the rings are planar: cut along the antimeridian, closed through the poles
  source.addFeatures(bathy_features.map(feature => {
    const geometry = feature.getGeometry();
    const coords = geometry.getType() === 'Polygon' ? [geometry.getCoordinates()] : geometry.getCoordinates();
    const polygons = [];
    coords.forEach(polygon => {
      const clipped = polar ? polygon.map(ring => clip_ring(ring, inside, cut)) : polygon;
      if (clipped.length && clipped[0]) polygons.push(clipped.filter(ring => ring));
    });
    const step = new ol.Feature(new ol.geom.MultiPolygon(polygons).transform('EPSG:4326', projection));
    step.set('depth', feature.get('depth'));
    return step;
  }));
  return source;
}

// the sea under the land: the whole world, or the polar disk
function ocean_source(ol, polar) {
  const geometry = polar ? new ol.geom.Circle([0, 0], polar.radius) : ol.geom.Polygon.fromExtent(ol.proj.get('EPSG:3857').getExtent());
  return new ol.source.Vector({
    features: [new ol.Feature(geometry)]
  });
}

// polar views are round: the layers drawn beyond the edge latitude are cut out
function clip_to_disk(ol, map, layer, disk) {
  layer.on('prerender', (evt) => {
    if (!disk.radius) return;
    const ctx = evt.context;
    const center = ol.render.getRenderPixel(evt, map.getPixelFromCoordinate([0, 0]));
    const edge = ol.render.getRenderPixel(evt, map.getPixelFromCoordinate([disk.radius, 0]));
    ctx.save();
    ctx.beginPath();
    ctx.arc(center[0], center[1], Math.hypot(edge[0] - center[0], edge[1] - center[1]), 0, 2 * Math.PI);
    ctx.clip();
  });
  layer.on('postrender', (evt) => {
    if (disk.radius) evt.context.restore();
  });
}

async function JsMap(item) {
  if (item.jsmap) return;
  item.jsmap = true;
  // the map is dimmed with a loading icon over it until its samples are displayed
  const loading = document.createElement('div');
  loading.className = 'absolute inset-0 z-10 flex items-center justify-center pointer-events-none';
  loading.innerHTML = html_spinner('text-stone-700', 'h-10 w-10');
  item.append(loading);
  let ol;
  try {
    ol = await load_ol();
  } catch (err) {
    item.textContent = item.dataset.nomap;
    return;
  }
  const samples = new ol.source.Vector();
  const world = load_json(WORLD_URL);
  const bathy_data = load_json(BATHY_URL);
  const colors = map_colors(item);
  const ocean = new ol.layer.Vector({
    source: ocean_source(ol, null),
    style: new ol.style.Style({
      fill: new ol.style.Fill({
        color: colors.ocean
      })
    })
  });
  // style by depth step
  const bathy_styles = {};
  const bathy = new ol.layer.Vector({
    source: new ol.source.Vector(),
    renderOrder: (a, b) => a.get('depth') - b.get('depth'),
    style: (feature) => {
      const depth = feature.get('depth');
      if (!bathy_styles[depth]) bathy_styles[depth] = new ol.style.Style({
        fill: new ol.style.Fill({
          color: mix(ol, colors.ocean, colors['ocean-deep'], Math.min(depth / MAX_DEPTH, 1))
        })
      });
      return bathy_styles[depth];
    }
  });
  const land_style = new ol.style.Style({
    fill: new ol.style.Fill({
      color: colors.land
    })
  });
  const border_style = new ol.style.Style({
    stroke: new ol.style.Stroke({
      color: colors.border,
      width: 0.5
    })
  });
  const land = new ol.layer.Vector({
    source: new ol.source.Vector(),
    style: (feature) => (feature.get('layer') === 'land' ? land_style : border_style)
  });
  const graticule = new ol.layer.Graticule({
    strokeStyle: new ol.style.Stroke({
      color: colors.graticule,
      width: 0.5,
      lineDash: [2, 4]
    }),
    wrapX: false
  });
  const map = new ol.Map({
    target: item,
    layers: [
      ocean,
      bathy,
      land,
      graticule,
      new ol.layer.Vector({
        source: samples,
        // the points overlap a lot: outlined, bigger for the grouped samples
        style: sized_style(ol, 3.5, colors['sample-one'], colors['sample-stroke'], 0.75, colors.sample)
      })
    ],
    controls: ol.control.defaults.defaults({
      attributionOptions: {
        collapsible: false
      }
    }).extend([new ol.control.MousePosition({
      coordinateFormat: (coord) => ol.coordinate.format(coord, 'lat {y}°  lon {x}°', 4),
      projection: 'EPSG:4326',
      // emptied, so hidden, when the mouse leaves the map
      placeholder: ''
    })]),
    view: new ol.View({
      center: [0, 47],
      // whole height at scale 1 for a 450px high map
      zoom: item.clientHeight / 450
    })
  });
  map.getViewport().classList.add('opacity-50');
  // radius of the round polar view, none for the world
  const disk = {
    radius: null
  };
  clip_to_disk(ol, map, bathy, disk);
  clip_to_disk(ol, map, land, disk);
  clip_to_disk(ol, map, graticule, disk);
  // redraws the selected samples, after a change of projection
  let selection = {
    refresh: () => {},
    clear: () => {}
  };
  if (item.dataset.projects) selection = select_samples(ol, map, samples, item, colors.selected);
  else popover(ol, map, item);
  hover_count(ol, map, samples, item);
  map_legend(ol, item, colors, Boolean(item.dataset.projects));
  // name of the displayed view, the samples are placed for it
  const view = {
    name: 'world'
  };
  const filters = item.dataset.filters ? document.getElementById(item.dataset.filters) : null;
  const count = item.dataset.count ? document.getElementById(item.dataset.count) : null;
  let loading_samples = null;
  // false if a more recent call replaced this one
  async function load_samples(params = '') {
    if (loading_samples) loading_samples.abort();
    const controller = new AbortController();
    loading_samples = controller;
    let data = [];
    try {
      const response = await fetch(item.dataset.samples + (params ? '?' + params : ''), fetchSettings({
        signal: controller.signal
      }));
      if (response.ok) data = await response.json();
    } catch (err) {
      // the map is displayed without samples
    }
    if (controller.signal.aborted) return false;
    samples.clear();
    samples.addFeatures(data.map(sam => {
      const feature = new ol.Feature({
        lonlat: [sam.long, sam.lat],
        sampleid: sam.id,
        // a point can be the samples of a lat/lon cell, when many
        nb: sam.nb || 1,
        projids: sam.projids || [sam.projid]
      });
      place_sample(ol, feature, view.name);
      return feature;
    }));
    if (count) count.textContent = data.reduce((sum, sam) => sum + (sam.nb || 1), 0);
    return true;
  }
  await load_samples();
  // without the world data, the samples are displayed on the sea only
  const world_data = await world;
  land.setSource(world_source(ol, world_data, 'EPSG:3857'));
  const bathy_json = await bathy_data;
  bathy.setSource(bathy_source(ol, bathy_json, 'EPSG:3857'));
  // once loaded, the whole world width fills the map width
  function fit_width() {
    if (!item.dataset.fitwidth) return;
    map.updateSize();
    const size = map.getSize();
    if (size && size[0] > 0) map.getView().setResolution(ol.extent.getWidth(ol.proj.get('EPSG:3857').getExtent()) / size[0]);
  }
  fit_width();
  // changes the view by its name, none without the views buttons
  let set_view = null;
  if (item.dataset.views) set_view = views_switch(ol, map, {
    ocean: ocean,
    bathy: bathy,
    land: land
  }, world_data, bathy_json, disk, samples, item, fit_width, selection.refresh, view);
  // once the filters applied, the map shows their box or the filtered samples, back to the whole world without
  async function focus(entries) {
    const target = focus_target(entries, samples.getFeatures().map(f => f.get('lonlat')));
    const name = (target && set_view) ? target.view : 'world';
    if (set_view && name !== view.name) await set_view(name);
    if (!target) {
      fit_width();
      return;
    }
    const polar = POLAR[view.name];
    // mercator stops before the poles
    const coords = target.points.map(([lon, lat]) => (polar ? ol.proj.fromLonLat([lon, lat], polar.code) : ol.proj.fromLonLat([lon, Math.max(-85, Math.min(85, lat))])));
    map.getView().fit(ol.extent.boundingExtent(coords), {
      padding: [40, 40, 40, 40],
      // a single sample is not zoomed in to the street
      maxZoom: 7,
      duration: 300
    });
  }
  map.getViewport().classList.remove('opacity-50');
  loading.remove();
  if (filters) samples_filters(filters, map, selection, load_samples, document.getElementById(item.dataset.filterstext), focus);
}

// the samples of the map are reloaded with the values of the form, the selection doesn't survive
// the button opens and closes the form, see style.css. Once applied, the filters are displayed as tags and the form is closed
// a filter removed from its tag is removed from the form, the values changed in the form and not applied stay not applied
// once the samples loaded, focus moves the map to the applied filters
function samples_filters(form, map, selection, load_samples, text, focus = async () => {}) {
  const menu = form.parentElement;
  const toggle = menu.querySelector('[aria-expanded]');
  function open_form(open) {
    toggle.setAttribute('aria-expanded', open);
  }
  toggle.addEventListener('click', () => open_form(toggle.getAttribute('aria-expanded') !== 'true'));
  let applied = [];
  function show_filters() {
    if (!text) return;
    text.replaceChildren(...applied.map(entry => {
      const tag = document.createElement('div');
      tag.className = 'item';
      tag.textContent = entry.label + ': ' + entry.text;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove';
      remove.title = text.dataset.remove || '';
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        applied = applied.filter(other => other !== entry);
        clear_filter(form, entry);
        show_filters();
        apply(filters_params(applied));
      });
      tag.append(remove);
      return tag;
    }));
  }
  async function apply(params) {
    selection.clear();
    map.getViewport().classList.add('opacity-50');
    if (!await load_samples(params)) return;
    await focus(applied);
    map.getViewport().classList.remove('opacity-50');
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    applied = filters_entries(form);
    show_filters();
    open_form(false);
    // the focused field is no more displayed
    toggle.focus();
    apply(filters_params(applied));
  });
  form.addEventListener('reset', () => {
    form.querySelectorAll('select').forEach(select => {
      if (select.tomselect) select.tomselect.clear(true);
    });
    applied = [];
    show_filters();
    apply();
  });
  menu.querySelectorAll('button').forEach(button => {
    button.disabled = false;
  });
}

// the filled fields, one entry for each value of a multiple one
function filters_entries(form) {
  const entries = [];
  form.querySelectorAll('select[name], input[name]').forEach(field => {
    const values = (field.tagName === 'SELECT') ? Array.from(field.selectedOptions).map(opt => [opt.value, opt.textContent.trim()]) : [[field.value, field.value]];
    // the label of a tom-select is no more linked to its select
    const label = field.closest('div').querySelector('label').textContent.trim();
    values.filter(([value]) => value !== '').forEach(([value, text]) => entries.push({
      name: field.name,
      value: value,
      label: label,
      text: text
    }));
  });
  return entries;
}

// the values of a multiple field are comma-separated
function filters_params(entries) {
  const params = new URLSearchParams();
  entries.forEach(({name, value}) => params.set(name, params.has(name) ? params.get(name) + ',' + value : value));
  return params.toString();
}

function clear_filter(form, entry) {
  const field = form.elements[entry.name];
  if (field.tomselect) field.tomselect.removeItem(entry.value, true);
  else if (field.value === entry.value) field.value = '';
}

// the sample in the projection of the view, without geometry when out of a polar disk
function place_sample(ol, feature, view_name) {
  const lonlat = feature.get('lonlat');
  const polar = POLAR[view_name];
  const visible = !polar || polar.visible(lonlat[1]);
  feature.setGeometry(visible ? new ol.geom.Point(ol.proj.fromLonLat(lonlat, polar ? polar.code : 'EPSG:3857')) : undefined);
}

// world or polar views, the samples are displayed in the projection of the view
// polar views are round, from the pole to the edge latitude
function views_switch(ol, map, layers, world_data, bathy_json, disk, samples, item, fit_width, refresh_selection, view) {
  // ocean, depth and land sources by view, the features are read once for each projection
  const sources = {
    world: {
      ocean: layers.ocean.getSource(),
      bathy: layers.bathy.getSource(),
      land: layers.land.getSource()
    }
  };
  const control = document.createElement('div');
  control.className = 'absolute top-9 right-2 z-10 flex rounded shadow-sm bg-white text-sm overflow-hidden';
  item.append(control);
  // [[name, label], ...]
  const labels = JSON.parse(item.dataset.views);
  function active(button, on) {
    button.classList.toggle('bg-mainblue-700', on);
    button.classList.toggle('text-white', on);
    button.classList.toggle('hover:bg-stone-100', !on);
  }
  async function set_view(name) {
    const button = control.querySelector('[data-view="' + name + '"]');
    let projection = 'EPSG:3857';
    let polar = null;
    if (name !== 'world') {
      try {
        await load_polar(ol);
      } catch (err) {
        return;
      }
      polar = POLAR[name];
      projection = polar.code;
      if (!sources[name]) sources[name] = {
        ocean: ocean_source(ol, polar),
        bathy: bathy_source(ol, bathy_json, projection, polar),
        land: world_source(ol, world_data, projection, polar)
      };
    }
    control.querySelectorAll('button').forEach(btn => active(btn, btn === button));
    disk.radius = polar ? polar.radius : null;
    layers.ocean.setSource(sources[name].ocean);
    layers.bathy.setSource(sources[name].bathy);
    layers.land.setSource(sources[name].land);
    const disk_extent = polar ? [-polar.radius, -polar.radius, polar.radius, polar.radius] : undefined;
    map.setView(new ol.View({
      projection: projection,
      center: [0, 0],
      // the polar disk can't be dragged out of sight
      extent: disk_extent,
      constrainOnlyCenter: true
    }));
    view.name = name;
    samples.getFeatures().forEach(f => place_sample(ol, f, name));
    refresh_selection();
    if (name === 'world') fit_width();
    else map.getView().fit(disk_extent);
  }
  labels.forEach(([name, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'px-2 py-1';
    button.dataset.view = name;
    button.textContent = label;
    active(button, name === 'world');
    button.addEventListener('click', () => set_view(name));
    control.append(button);
  });
  return set_view;
}

// what the selected points ask for: a single sample has its own panel,
// several samples, grouped in a point or not, the table of their projects
function selection_params(points) {
  const nb = points.reduce((sum, p) => sum + p.nb, 0);
  return {
    samples: nb === 1 ? String(points[0].sampleid) : '',
    projects: Array.from(new Set(points.flatMap(p => p.projids))).join(',')
  };
}

// radius of a point: the base one for a sample, growing with the number of grouped samples
function point_radius(base, nb) {
  return base + Math.min(10, Math.log2(nb || 1));
}

// part of the 'many' color in a point, 0 for a sample, at most MAX_SHADE for the biggest groups
const MAX_SHADE = 1;

function point_shade(nb) {
  return MAX_SHADE * Math.min(10, Math.log2(nb || 1)) / 10;
}

// style function of the sample points, one style per size; with fill_many, the color varies a bit with the size
function sized_style(ol, base, fill, stroke, width, fill_many = null) {
  const styles = {};
  return (feature) => {
    const nb = feature.get('nb');
    const radius = point_radius(base, nb);
    if (!styles[radius]) styles[radius] = new ol.style.Style({
      image: new ol.style.Circle({
        radius: radius,
        fill: new ol.style.Fill({
          color: fill_many ? mix(ol, fill, fill_many, point_shade(nb)) : fill
        }),
        stroke: new ol.style.Stroke({
          color: stroke,
          width: width
        })
      })
    });
    return styles[radius];
  };
}

// sample information on click
function popover(ol, map, item) {
  const popup = document.createElement('div');
  popup.className = 'hidden bg-white text-stone-800 text-xs p-2 rounded shadow-lg whitespace-nowrap';
  const overlay = new ol.Overlay({
    element: popup,
    positioning: 'bottom-center',
    stopEvent: false,
    offset: [0, -8]
  });
  map.addOverlay(overlay);
  map.on('click', async (evt) => {
    const feature = map.forEachFeatureAtPixel(evt.pixel, (f) => f);
    if (!feature) {
      popup.classList.add('hidden');
      return;
    }
    // the event position handles the cyclic world better than the feature one
    overlay.setPosition(evt.coordinate);
    popup.classList.remove('hidden');
    // grouped samples: just their number
    if (feature.get('nb') > 1) {
      popup.textContent = count_label(item, feature.get('nb'));
      return;
    }
    popup.textContent = '…';
    const response = await fetch(item.dataset.popover + feature.get('sampleid'), fetchSettings());
    popup.innerHTML = DOMPurify.sanitize(await response.text());
  });
}

// what the legend shows: a sample, the grouped samples and, when samples can be selected, the selection
// labels are the translated ones of the map element, as JSON in data-legend
function legend_entries(labels, with_selection) {
  const entries = [{
      key: 'sample',
      nb: 1,
      label: labels.sample || 'sample'
    },
    {
      key: 'many',
      nb: 64,
      label: labels.many || 'grouped samples, size and color by number'
    }
  ];
  if (with_selection) entries.push({
    key: 'selected',
    nb: 1,
    label: labels.selected || 'selected'
  });
  return entries;
}

// small legend of the point colors, one line under the map, on the right
function map_legend(ol, item, colors, with_selection) {
  let labels = {};
  try {
    labels = JSON.parse(item.dataset.legend || '{}');
  } catch (err) {
    // default labels
  }
  const legend = document.createElement('div');
  legend.className = 'flex flex-wrap justify-end gap-x-3 mt-1 font-mono text-[11px] leading-4 text-stone-500';
  legend_entries(labels, with_selection).forEach(entry => {
    const line = document.createElement('div');
    line.className = 'flex items-center gap-1';
    const dot = document.createElement('span');
    const radius = entry.key === 'selected' ? 5 : point_radius(3.5, entry.nb);
    const fill = entry.key === 'selected' ? colors.selected : mix(ol, colors['sample-one'], colors.sample, point_shade(entry.nb));
    dot.className = 'inline-block rounded-full shrink-0';
    // the dots of the map, at their size, centered in a fixed width
    Object.assign(dot.style, {
      width: 2 * radius + 'px',
      height: 2 * radius + 'px',
      margin: '0 ' + Math.max(0, 7 - radius) + 'px',
      background: ol.color.asString(fill),
      border: '1px solid #ffffff',
      boxShadow: '0 0 0 0.5px #a8a29e'
    });
    const text = document.createElement('span');
    text.textContent = entry.label;
    line.append(dot, text);
    legend.append(line);
  });
  item.after(legend);
}

// number of samples, with the translated words of the map element
function count_label(item, nb) {
  return nb + ' ' + (nb === 1 ? (item.dataset.sampletext || 'sample') : (item.dataset.samplestext || 'samples'));
}

// the number of samples of the point under the mouse, in a tooltip
function hover_count(ol, map, samples, item) {
  const tip = document.createElement('div');
  tip.className = 'hidden bg-white text-stone-800 text-xs px-1.5 py-0.5 rounded shadow pointer-events-none whitespace-nowrap';
  const overlay = new ol.Overlay({
    element: tip,
    positioning: 'bottom-center',
    stopEvent: false,
    offset: [0, -10]
  });
  map.addOverlay(overlay);
  function hide() {
    tip.classList.add('hidden');
    map.getTargetElement().style.cursor = '';
  }
  map.on('pointermove', (evt) => {
    if (evt.dragging) return hide();
    // the top point, as drawn
    const feature = map.forEachFeatureAtPixel(evt.pixel, (f) => f, {
      layerFilter: (layer) => layer.getSource() === samples
    });
    if (!feature) return hide();
    tip.textContent = count_label(item, feature.get('nb') || 1);
    overlay.setPosition(evt.coordinate);
    tip.classList.remove('hidden');
    map.getTargetElement().style.cursor = 'pointer';
  });
  map.getViewport().addEventListener('mouseleave', hide);
}

// the clicked samples are displayed in the target element,
// shift+click adds or removes samples, ctrl+drag selects the samples in a box
function select_samples(ol, map, samples, item, color) {
  const target = document.getElementById(item.dataset.target);
  const selected = new ol.source.Vector();
  map.addLayer(new ol.layer.Vector({
    source: selected,
    style: sized_style(ol, 5, color, '#ffffff', 1.5)
  }));
  // selected sample features by sample id
  let selection = new Map();
  function redraw() {
    selected.clear();
    selected.addFeatures(Array.from(selection.values()).map(f => f.clone()));
  }
  async function show(features, toggle = false) {
    if (!toggle) selection = new Map();
    features.forEach(f => {
      const sampleid = f.get('sampleid');
      if (toggle && selection.has(sampleid)) selection.delete(sampleid);
      else selection.set(sampleid, f);
    });
    features = Array.from(selection.values());
    selected.clear();
    if (!target) return;
    if (features.length === 0) {
      target.innerHTML = '';
      return;
    }
    selected.addFeatures(features.map(f => f.clone()));
    const fd = new FormData();
    const sent = selection_params(features.map(f => ({
      sampleid: f.get('sampleid'),
      nb: f.get('nb'),
      projids: f.get('projids')
    })));
    fd.append('samples', sent.samples);
    fd.append('projects', sent.projects);
    // the images of a single sample are sized for the space available
    fd.append('resultwidth', target.clientWidth);
    fd.append('windowheight', window.innerHeight);
    target.innerHTML = '<div class="w-full flex justify-center py-4">' + html_spinner('text-stone-700', 'h-8 w-8') + '</div>';
    try {
      const response = await fetch(item.dataset.projects, fetchSettings({
        method: 'POST',
        body: fd
      }));
      target.innerHTML = DOMPurify.sanitize(await response.text());
      // the table of the projects of several samples
      JsComponents.applyTo(target);
    } catch (err) {
      target.textContent = '';
    }
  }
  // all the samples under the click, the points overlap a lot; with data-clickone only the top one
  map.on('click', (evt) => {
    const features = [];
    map.forEachFeatureAtPixel(evt.pixel, (f) => {
      features.push(f);
      // a truthy return stops at the first feature
      return item.dataset.clickone === 'true';
    }, {
      layerFilter: (layer) => layer.getSource() === samples
    });
    show(features, evt.originalEvent.shiftKey);
  });
  const dragbox = new ol.interaction.DragBox({
    condition: ol.events.condition.platformModifierKeyOnly
  });
  map.addInteraction(dragbox);
  dragbox.on('boxend', () => {
    const features = [];
    samples.forEachFeatureIntersectingExtent(dragbox.getGeometry().getExtent(), (f) => {
      features.push(f);
    });
    show(features);
  });
  return {
    refresh: redraw,
    clear: () => show([])
  };
}

export {
  JsMap,
  samples_filters,
  focus_target,
  point_radius,
  point_shade,
  selection_params,
  count_label,
  legend_entries
}
