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
  // colors of the theme: mainblue for the samples, done for the selection
  // opaque: a translucent color turns muddy over the blue sea
  // by point_step: a single sample mainblue-700, grouped ones mainblue-900
  'shade-0': '#244d7c',
  'shade-1': '#10203b',
  'sample-stroke': '#ffffff',
  selected: '#1ffb53',
  // logged in, the samples of the user's projects: secondblue-400, apart from the navy ones
  'sample-own': '#34a7ad',
  // the ring of the grouped samples with some of the user's: secondblue-300, lighter
  'sample-own-ring': '#6ec8cf',
  // the lines from the place of piled samples to their spread points
  'sample-leg': 'rgba(68,64,60,0.6)'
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
// samples grouped by the back-end in cells of CELL_BASE / 2^step degrees, step the integer zoom of the view:
// about 60px on screen at every step, finer at each zoom step. When few samples are in the zone,
// the back-end returns them one by one.
const CELL_BASE = 90;
// the fetched zone is the view enlarged by this ratio on each side, panning a bit doesn't fetch again
const ZONE_MARGIN = 0.25;

function zoom_step(zoom) {
  return Math.max(0, Math.floor(zoom || 0));
}

// grouping cell size of a zoom step, in degrees
function cell_size(step) {
  return CELL_BASE / 2 ** step;
}

function wrap_lon(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

// the lon/lat zone of the view, {N, S, W, E}, a missing side doesn't limit, W > E across the antimeridian
function view_zone(ol, map, view_name, margin = 0) {
  const size = map.getSize();
  if (!size || !size[0]) return {};
  const [minx, miny, maxx, maxy] = map.getView().calculateExtent(size);
  const dx = (maxx - minx) * margin;
  const dy = (maxy - miny) * margin;
  return extent_zone(ol, [minx - dx, miny - dy, maxx + dx, maxy + dy], view_name);
}

// the lon/lat zone of an extent in the projection of the view, {N, S, W, E} as view_zone gives it
function extent_zone(ol, extent, view_name) {
  const polar = POLAR[view_name];
  const zone = {};
  if (polar) {
    const lonlat = ol.proj.transformExtent(extent, polar.code, 'EPSG:4326', 8);
    if (ol.extent.containsCoordinate(extent, [0, 0])) {
      // the pole is on screen: all the longitudes, up to the pole
      if (polar.edge > 0) zone.S = lonlat[1];
      else zone.N = lonlat[3];
      return zone;
    }
    [zone.W, zone.S, zone.E, zone.N] = lonlat;
    // a box across the antimeridian comes back as all the longitudes
    if (zone.E - zone.W >= 359) {
      delete zone.W;
      delete zone.E;
    }
    return zone;
  }
  const world = ol.proj.get('EPSG:3857').getExtent();
  extent = [extent[0], Math.max(extent[1], world[1]), extent[2], Math.min(extent[3], world[3])];
  const lonlat = ol.proj.transformExtent(extent, 'EPSG:3857', 'EPSG:4326');
  if (extent[1] > world[1]) zone.S = lonlat[1];
  if (extent[3] < world[3]) zone.N = lonlat[3];
  // the world repeats horizontally
  if (lonlat[2] - lonlat[0] < 360) {
    zone.W = wrap_lon(lonlat[0]);
    zone.E = wrap_lon(lonlat[2]);
  }
  return zone;
}

function lon_span(zone) {
  if (zone.W === undefined || zone.E === undefined) return 360;
  return ((zone.E - zone.W) % 360 + 360) % 360;
}

function lon_inside(lon, zone) {
  if (zone.W === undefined || zone.E === undefined) return true;
  return ((lon - zone.W) % 360 + 360) % 360 <= lon_span(zone);
}

// is a [lon, lat] point in one of the lon/lat zones
function in_zones(lonlat, zones) {
  if (!lonlat || !zones.length) return false;
  const point = { N: lonlat[1], S: lonlat[1], W: lonlat[0], E: lonlat[0] };
  return zones.some(zone => zone_inside(point, zone));
}

// is the inner zone inside the outer one, {N, S, W, E} zones as view_zone gives them
function zone_inside(inner, outer) {
  if (outer.N !== undefined && (inner.N === undefined || inner.N > outer.N)) return false;
  if (outer.S !== undefined && (inner.S === undefined || inner.S < outer.S)) return false;
  if (outer.W === undefined || outer.E === undefined) return true;
  if (inner.W === undefined || inner.E === undefined) return false;
  return lon_inside(inner.W, outer) && lon_inside(inner.E, outer) && lon_span(inner) <= lon_span(outer);
}

// the edges of a lon/lat zone, densified, inside the latitudes of a view (polar: from its edge to the pole,
// mercator: up to 85°), null if the view can't show any of it. Missing sides: the whole world on that side
function zone_points(zone, polar = null) {
  let south = zone.S === undefined ? -90 : zone.S;
  let north = zone.N === undefined ? 90 : zone.N;
  if (polar) {
    if (polar.edge > 0) south = Math.max(south, polar.edge);
    else north = Math.min(north, polar.edge);
  } else {
    south = Math.max(south, -85);
    north = Math.min(north, 85);
  }
  if (south >= north) return null;
  const west = zone.W === undefined ? -180 : zone.W;
  let east = zone.E === undefined ? 180 : zone.E;
  // across the antimeridian
  if (east < west) east += 360;
  const points = [];
  for (let i = 0; i <= 32; i++) {
    const lon = west + (east - west) * i / 32;
    points.push([lon, south], [lon, north]);
  }
  for (let i = 1; i < 16; i++) {
    const lat = south + (north - south) * i / 16;
    points.push([west, lat], [east, lat]);
  }
  return points;
}

// the lat/lon cell of grouped samples, {N, S, W, E}: the back-end groups them in cells aligned on multiples of
// the cell size, and the point is at the mean position of its samples, so inside its cell
function group_cell(lonlat, cell) {
  const [lon, lat] = lonlat;
  const south = Math.floor(lat / cell) * cell;
  const west = Math.floor(lon / cell) * cell;
  return {
    N: Math.min(90, south + cell),
    S: Math.max(-90, south),
    W: Math.max(-180, west),
    E: Math.min(180, west + cell)
  };
}

// a click on grouped samples zooms on their cell
// the clicked coordinate tells which copy of the repeated world is displayed
function zoom_group(ol, map, feature, clicked) {
  const zone = group_cell(feature.get('lonlat'), feature.get('cell'));
  const view = map.getView();
  const projection = view.getProjection();
  const mercator = projection.getCode() === 'EPSG:3857';
  const max_lat = mercator ? 85 : 90;
  const box = [zone.W, Math.max(zone.S, -max_lat), zone.E, Math.min(zone.N, max_lat)];
  const extent = ol.proj.transformExtent(box, 'EPSG:4326', projection, 8);
  if (mercator) {
    const width = ol.extent.getWidth(projection.getExtent());
    const shift = Math.round((clicked[0] - feature.getGeometry().getCoordinates()[0]) / width) * width;
    extent[0] += shift;
    extent[2] += shift;
  }
  view.fit(extent, {
    duration: 300
  });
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
  // the layer of the samples, dimmed while its points wait for finer ones
  let samples_layer = null;
  // the lon/lat zones of the selected boxes and groups
  let selected_zones = [];
  // the ids of the selected samples: their single points are drawn by the selection only
  let selected_ids = new Set();
  // the style of the displayed points
  const sample_style = own_style(ol, sized_style(ol, 3.5, point_shades(colors), colors['sample-stroke'], 0.75), 3.5,
    colors['sample-own'], colors['sample-stroke'], 0.75, colors['sample-own-ring']);
  // the samples piled at the same place, spread around it under the mouse
  let spread = null;
  // the opacity of the samples goes smoothly to its target, a new target replaces the running one
  let fading = null;
  function fade_samples(target, duration) {
    if (fading && fading.target === target) return;
    if (fading) cancelAnimationFrame(fading.frame);
    const from = samples_layer.getOpacity();
    if (from === target) {
      fading = null;
      return;
    }
    const start = performance.now();
    fading = {
      target: target
    };
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      // ease out: fast at first, slow at the end
      samples_layer.setOpacity(from + (target - from) * (1 - (1 - t) ** 3));
      if (t < 1) fading.frame = requestAnimationFrame(step);
      else fading = null;
    };
    fading.frame = requestAnimationFrame(step);
  }
  const map = new ol.Map({
    target: item,
    layers: [
      ocean,
      bathy,
      land,
      graticule,
      samples_layer = new ol.layer.Vector({
        source: samples,
        // the points overlap a lot: outlined, bigger for the grouped samples
        // those in a selected zone, or selected, are not drawn: the selection draws its samples one by one
        // the user's samples over the others at the same place
        renderOrder: own_on_top,
        style: (feature, resolution) => (in_zones(feature.get('lonlat'), selected_zones) ||
          ((feature.get('nb') || 1) === 1 && selected_ids.has(feature.get('sampleid'))) ? null : sample_style(feature, resolution))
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
  // a click on grouped samples, or a box, selects the samples one by one
  if (item.dataset.projects) selection = select_samples(ol, map, samples, item, colors.selected, (feature) => group_samples(feature), (extent) => box_samples(extent), {
    of_box: (extent) => extent_zone(ol, extent, view.name),
    hide: (zones, ids) => {
      selected_zones = zones;
      selected_ids = ids;
      samples.changed();
      // the spread samples take the selection colors
      if (spread) spread.source.changed();
    }
  }, colors['sample-own']);
  else popover(ol, map, item);
  const sample_sources = [samples, selection.source].filter(Boolean);
  spread = spread_piles(ol, map, sample_sources, (feature) => (selected_ids.has(feature.get('sampleid')) && selection.style ?
    selection.style(feature) : sample_style(feature)), colors['sample-leg']);
  hover_count(ol, map, sample_sources.concat([spread.source]), item, spread);
  map_legend(ol, item, colors, Boolean(item.dataset.projects));
  // name of the displayed view, the samples are placed for it
  const view = {
    name: 'world'
  };
  const filters = item.dataset.filters ? document.getElementById(item.dataset.filters) : null;
  const count = item.dataset.count ? document.getElementById(item.dataset.count) : null;
  const count_own = item.dataset.countown ? document.getElementById(item.dataset.countown) : null;
  let loading_samples = null;
  // the displayed answer: filters, view, zone and grouping step of the samples; single: no grouped samples in them
  let fetched = null;
  // a point of the map, placed for the view
  function make_feature(sam, cell) {
    const feature = new ol.Feature({
      lonlat: [sam.long, sam.lat],
      sampleid: sam.id,
      // a point can be the samples of a lat/lon cell, when many
      nb: sam.nb || 1,
      projids: sam.projids || [sam.projid],
      // logged in, among nb, the samples of the user's projects
      own: sam.own || 0,
      // the name of a single sample, shown on hover
      name: sam.name || null,
      // grouping cell size, a click on grouped samples zooms on their cell
      cell: cell
    });
    place_sample(ol, feature, view.name);
    return feature;
  }
  // the samples of a lon/lat zone, one by one, with the applied filters, null if they can't be loaded
  // beyond the back-end limit, they come grouped in cells 16 times finer than the given one
  async function zone_samples(zone, cell_of_zone) {
    const query = new URLSearchParams(fetched ? fetched.params : '');
    Object.entries(zone).forEach(([side, value]) => query.set('View' + side, value));
    const cell = cell_of_zone / 16;
    query.set('cell_size', cell);
    query.set('single', '1');
    try {
      const response = await fetch(item.dataset.samples + '?' + query.toString(), fetchSettings());
      if (!response.ok) return null;
      return (await response.json()).map(sam => make_feature(sam, cell));
    } catch (err) {
      return null;
    }
  }
  // the samples of a point of grouped ones: those of its cell
  function group_samples(feature) {
    return zone_samples(group_cell(feature.get('lonlat'), feature.get('cell')), feature.get('cell'));
  }
  // the samples inside an extent of the view, grouped finer than the displayed points
  function box_samples(extent) {
    return zone_samples(extent_zone(ol, extent, view.name), cell_size(zoom_step(map.getView().getZoom())));
  }
  // the answers of the server, by filters, view and zoom step: zooming back, or to a prefetched step, shows them at once
  // pending: their requests, a load waits for the one that covers it instead of asking again
  const answers = new Map();
  const pending = new Map();
  const ANSWERS_MAX = 24;
  const answer_key = (params, view_name, step) => params + '|' + view_name + '|' + step;
  // the answer whose zone holds the given one, for the step or a lower one whose samples are all apart
  function stored_answer(params, step, zone, store = answers) {
    for (let s = step; s >= 0; s--) {
      const answer = store.get(answer_key(params, view.name, s));
      if (answer && (s === step || answer.single) && zone_inside(zone, answer.zone)) return answer;
    }
    return null;
  }
  // the samples of the filters (params) in the zone, grouped for the zoom step, null if they can't be loaded
  function fetch_answer(params, zone, step, signal) {
    const view_name = view.name;
    const key = answer_key(params, view_name, step);
    const cell = cell_size(step);
    const query = new URLSearchParams(params);
    Object.entries(zone).forEach(([side, value]) => query.set('View' + side, value.toFixed(4)));
    query.set('cell_size', cell);
    const request = {
      zone: zone,
      single: false
    };
    request.promise = fetch(item.dataset.samples + '?' + query.toString(), fetchSettings({
      signal: signal
    })).then(async response => {
      if (!response.ok) return null;
      const data = await response.json();
      const answer = {
        params: params,
        view: view_name,
        zone: zone,
        step: step,
        cell: cell,
        data: data,
        single: data.every(sam => (sam.nb || 1) === 1)
      };
      answers.delete(key);
      answers.set(key, answer);
      // the oldest go
      if (answers.size > ANSWERS_MAX) answers.delete(answers.keys().next().value);
      return answer;
    }).catch(() => null).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
    pending.set(key, request);
    return request.promise;
  }
  // displays an answer of the server
  function show_answer(answer) {
    fetched = answer;
    samples.clear();
    samples.addFeatures(answer.data.map(sam => make_feature(sam, answer.cell)));
    if (count) count.textContent = answer.data.reduce((sum, sam) => sum + (sam.nb || 1), 0);
    if (count_own) count_own.textContent = own_count_text(item, answer.data.reduce((sum, sam) => sum + (sam.own || 0), 0));
  }
  // in the background, the next steps in and out of the view, for the zoom to show them at once
  // zooming out once, the view at most doubles around the mouse: the zone is the view enlarged by its size
  async function prefetch(params, step) {
    const max_step = zoom_step(map.getView().getMaxZoom());
    for (const [next, margin] of [[step + 1, ZONE_MARGIN], [step - 1, 1]]) {
      if (next < 0 || next > max_step) continue;
      const zone = view_zone(ol, map, view.name, margin);
      if (stored_answer(params, next, zone) || stored_answer(params, next, zone, pending)) continue;
      await fetch_answer(params, zone, next);
    }
  }
  // the displayed points are right for this step of zoom
  const fits_step = (step) => fetched && fetched.view === view.name && (step === fetched.step || (fetched.single && step > fetched.step));
  // the samples of the filters (params), grouped for the zoom step; zoned: only in the zone of the view, else in the
  // whole filters box. Without force, nothing is fetched while the displayed ones still fit the view
  async function load_samples(params = fetched ? fetched.params : '', zoned = true, force = true) {
    const step = zoom_step(map.getView().getZoom());
    if (!force && fetched && fetched.params === params && fits_step(step) &&
      zone_inside(view_zone(ol, map, view.name), fetched.zone)) {
      // the displayed points still fit: back at once
      fade_samples(1, 150);
      if (zoned) prefetch(params, step);
      return true;
    }
    if (loading_samples) loading_samples.abort();
    const controller = new AbortController();
    loading_samples = controller;
    const view_now = view_zone(ol, map, view.name);
    let answer = null;
    if (zoned) {
      answer = stored_answer(params, step, view_now);
      // asked already, by a prefetch
      const asked = answer ? null : stored_answer(params, step, view_now, pending);
      if (asked) answer = await asked.promise;
      if (controller.signal.aborted) return false;
    }
    if (!answer) {
      const zone = zoned ? view_zone(ol, map, view.name, ZONE_MARGIN) : {};
      answer = await fetch_answer(params, zone, step, controller.signal);
      if (controller.signal.aborted) return false;
      // the map is displayed without samples
      if (!answer) answer = {
        params: params,
        view: view.name,
        zone: zone,
        step: step,
        cell: cell_size(step),
        data: [],
        single: true
      };
    }
    loading_samples = null;
    show_answer(answer);
    // hidden while zooming (see hide_on_zoom): fading in with the new points
    fade_samples(1, 150);
    if (zoned) prefetch(params, step);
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
  // a new zoom step, or a view out of the fetched zone, fetches the samples again
  map.on('moveend', () => load_samples(undefined, true, false));
  // zooming, the points stay while their grouping fits the step, a stored answer replaces them at once,
  // else they fade out until the server answers; panning keeps them
  // the view is replaced by a change of projection: watched again
  const hide_on_zoom = () => {
    if (!fetched) return;
    const step = zoom_step(map.getView().getZoom());
    if (fits_step(step)) return fade_samples(1, 150);
    const stored = stored_answer(fetched.params, step, view_zone(ol, map, view.name));
    if (stored) {
      show_answer(stored);
      return fade_samples(1, 150);
    }
    fade_samples(0, 150);
  };
  let watched = map.getView();
  watched.on('change:resolution', hide_on_zoom);
  map.on('change:view', () => {
    watched.un('change:resolution', hide_on_zoom);
    watched = map.getView();
    watched.on('change:resolution', hide_on_zoom);
  });
  // applied filters: their samples in the whole filters box, the map then focuses on them
  if (filters) samples_filters(filters, map, selection, (params = '') => load_samples(params, false), document.getElementById(item.dataset.filterstext), focus);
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
  // keep: the new view shows the zone of the current one, the part of it the new view can show
  async function set_view(name, keep = false) {
    const button = control.querySelector('[data-view="' + name + '"]');
    // the zone on screen, before the change of projection
    const zone = keep ? view_zone(ol, map, view.name) : null;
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
    refresh_selection(name);
    const points = zone ? zone_points(zone, polar) : null;
    if (points) {
      const coords = points.map(lonlat => ol.proj.fromLonLat(lonlat, projection));
      map.getView().fit(ol.extent.boundingExtent(coords));
    } else if (name === 'world') fit_width();
    else map.getView().fit(disk_extent);
  }
  labels.forEach(([name, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'px-2 py-1';
    button.dataset.view = name;
    button.textContent = label;
    active(button, name === 'world');
    button.addEventListener('click', () => set_view(name, true));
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

// lowest number of samples of each shade step of the points: a single sample, grouped ones
const SHADE_STEPS = [1, 2];

// shade step of a point by its number of samples, 0 for a single sample, 1 for grouped ones
function point_step(nb) {
  let step = 0;
  SHADE_STEPS.forEach((min, i) => {
    if ((nb || 1) >= min) step = i;
  });
  return step;
}

// the colors of the shade steps, lightest first
function point_shades(colors) {
  return SHADE_STEPS.map((_min, i) => colors['shade-' + i]);
}

// style function of the sample points, one style per size; fill: a color, or the colors by shade step
function sized_style(ol, base, fill, stroke, width) {
  const styles = {};
  return (feature) => {
    const nb = feature.get('nb');
    const radius = point_radius(base, nb);
    const step = Array.isArray(fill) ? point_step(nb) : 0;
    const key = radius + '/' + step;
    if (!styles[key]) styles[key] = new ol.style.Style({
      image: new ol.style.Circle({
        radius: radius,
        fill: new ol.style.Fill({
          color: Array.isArray(fill) ? fill[step] : fill
        }),
        stroke: new ol.style.Stroke({
          color: stroke,
          width: width
        })
      })
    });
    return styles[key];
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
  // a single click only: a double click zooms in
  map.on('singleclick', async (evt) => {
    // a sample point, a spread one for its sample
    const feature = map.forEachFeatureAtPixel(evt.pixel, (f) => (f.get('sampleid') !== undefined ? f.get('origin') || f : undefined));
    if (!feature) {
      popup.classList.add('hidden');
      return;
    }
    // grouped samples: zoom on them, the hover tooltip gives their number
    if (feature.get('nb') > 1) {
      popup.classList.add('hidden');
      zoom_group(ol, map, feature, evt.coordinate);
      return;
    }
    // the event position handles the cyclic world better than the feature one
    overlay.setPosition(evt.coordinate);
    popup.classList.remove('hidden');
    popup.textContent = '…';
    const response = await fetch(item.dataset.popover + feature.get('sampleid'), fetchSettings());
    popup.innerHTML = DOMPurify.sanitize(await response.text());
  });
}

// what the legend shows: a sample, logged in the user's samples, the grouped samples and, when samples can be
// selected, the selection. Labels are the translated ones of the map element, as JSON in data-legend
function legend_entries(labels, with_selection, with_own = false) {
  const entries = [{
    key: 'sample',
    nb: 1,
    label: labels.sample || 'sample'
  }];
  if (with_own) entries.push({
    key: 'own',
    nb: 1,
    label: labels.own || 'your samples'
  });
  entries.push(
    {
      key: 'many',
      nb: 64,
      // small, medium and big groups, in their sizes
      dots: [4, 32, 512],
      label: labels.many || 'grouped samples, size by number'
    });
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
  legend_entries(labels, with_selection, Boolean(item.dataset.owntext)).forEach(entry => {
    const line = document.createElement('div');
    line.className = 'flex items-center gap-1';
    const dots = (entry.dots || [entry.nb]).map(nb => {
      const dot = document.createElement('span');
      const radius = entry.key === 'selected' ? 5 : point_radius(3.5, nb);
      const fill = entry.key === 'selected' ? colors.selected : (entry.key === 'own' ? colors['sample-own'] : point_shades(colors)[point_step(nb)]);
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
      return dot;
    });
    const text = document.createElement('span');
    text.textContent = entry.label;
    line.append(...dots, text);
    legend.append(line);
  });
  item.after(legend);
}

// number of samples, with the translated words of the map element
function count_label(item, nb) {
  return nb + ' ' + (nb === 1 ? (item.dataset.sampletext || 'sample') : (item.dataset.samplestext || 'samples'));
}

// logged in, the translated words of the samples of the user's projects (yours) and of the public ones (open),
// as JSON in data-owntext, null else
function own_texts(item) {
  if (!item.dataset.owntext) return null;
  try {
    return JSON.parse(item.dataset.owntext);
  } catch (err) {
    return {};
  }
}

// the parts of the tooltip of a point: the name of a single sample when known, else its number of samples ('all') or,
// logged in for grouped samples some of them in the user's projects, the public ones ('open') and those of the user's
// projects ('own'), the empty part left out
function point_parts(item, nb, own = 0, name = null) {
  const texts = own_texts(item);
  // a single sample shows its name when known, on the background of the user's samples when one of them
  if (nb === 1 && name) return [{
    key: texts && own ? 'own' : 'all',
    text: name
  }];
  if (!texts || !own || nb === 1) return [{
    key: 'all',
    text: count_label(item, nb)
  }];
  return [{
    key: 'open',
    nb: nb - own,
    text: (nb - own) + ' ' + (texts.open || 'public')
  }, {
    key: 'own',
    nb: own,
    text: own + ' ' + (texts.yours || 'in your projects')
  }].filter(part => part.nb > 0).map(({ key, text }) => ({ key, text }));
}

// logged in, the user's samples beside the total of the map
function own_count_text(item, own) {
  const texts = own_texts(item);
  return texts ? ' (' + own + ' ' + (texts.yours || 'in your projects') + ')' : '';
}

// part of the user's samples in a point, rounded to 1/20 so that the ring styles are few, at least 1/20 when some
function own_share(own, nb) {
  if (!own || !nb) return 0;
  return Math.max(1, Math.round(20 * Math.min(own, nb) / nb)) / 20;
}

// the user's samples apart: a single one with its own color, grouped ones with a thin ring in that color and a thick
// arc of their share around the base style
function own_style(ol, base_style, base, color, stroke, width, ring_color = color) {
  const singles = {};
  const rings = {};
  return (feature) => {
    const style = base_style(feature);
    const nb = feature.get('nb') || 1;
    const share = own_share(feature.get('own'), nb);
    if (!share) return style;
    const radius = point_radius(base, nb);
    if (nb === 1) {
      if (!singles[radius]) singles[radius] = new ol.style.Style({
        image: new ol.style.Circle({
          radius: radius,
          fill: new ol.style.Fill({
            color: color
          }),
          stroke: new ol.style.Stroke({
            color: stroke,
            width: width
          })
        })
      });
      return singles[radius];
    }
    const key = radius + '/' + share;
    if (!rings[key]) {
      // a ring of the given width against the point, over its outline: no space between
      const circle = (ring_width, share_of_ring = 1) => {
        const ring = radius - width / 2 + ring_width / 2;
        const length = 2 * Math.PI * ring;
        return new ol.style.Style({
          image: new ol.style.Circle({
            radius: ring,
            stroke: new ol.style.Stroke({
              color: ring_color,
              width: ring_width,
              lineDash: share_of_ring < 1 ? [share_of_ring * length, length] : undefined
            })
          })
        });
      };
      // a thin whole ring: some of the samples are the user's, even a few among many; a thick arc: their share
      rings[key] = share < 1 ? [circle(2), circle(3.5, share)] : [circle(3.5)];
    }
    return [style, ...rings[key]];
  };
}

// drawing order of the points: those with samples of the user's projects last, so over the others; the top point is
// the first one under the mouse, in the tooltip and spread first
function own_on_top(a, b) {
  return (a.get('own') ? 1 : 0) - (b.get('own') ? 1 : 0);
}

// the offsets in pixels of n samples piled at one place, spread around it: a circle, a spiral when many
// the selected points are 5px wide: about 13px apart
function spread_offsets(n) {
  if (n <= 8) {
    const radius = Math.max(16, 13 * n / (2 * Math.PI));
    return Array.from({ length: n }, (_, i) => {
      const angle = -Math.PI / 2 + 2 * Math.PI * i / n;
      return [radius * Math.cos(angle), radius * Math.sin(angle)];
    });
  }
  // golden angle: the points stay apart however many
  return Array.from({ length: n }, (_, i) => {
    const radius = 7.5 * Math.sqrt(i + 5);
    const angle = -Math.PI / 2 + i * 2.39996;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
}

// several points at the same place on screen, within tolerance pixels of the first one
function piled_at(pixels, tolerance = 2) {
  return pixels.length > 1 && pixels.every(px => Math.hypot(px[0] - pixels[0][0], px[1] - pixels[0][1]) <= tolerance);
}

// the single samples piled at the same place are spread around it under the mouse, with a line to their place,
// until the mouse goes away. A spread point has the properties of its sample, origin is its feature
// sources: where the piled samples are; style_of: the style of a spread sample; leg_color: the lines
function spread_piles(ol, map, sources, style_of, leg_color) {
  const legs = new ol.source.Vector();
  const points = new ol.source.Vector();
  map.addLayer(new ol.layer.Vector({
    source: legs,
    style: new ol.style.Style({
      stroke: new ol.style.Stroke({
        color: leg_color,
        width: 1
      })
    })
  }));
  map.addLayer(new ol.layer.Vector({
    source: points,
    style: (feature) => style_of(feature),
    spread: true
  }));
  // the spread pile: its place on screen and how far the mouse can go before it closes
  let pile = null;
  function close() {
    if (!pile) return;
    pile = null;
    legs.clear();
    points.clear();
  }
  map.on('pointermove', (evt) => {
    if (evt.dragging) return close();
    if (pile) {
      if (Math.hypot(evt.pixel[0] - pile.center[0], evt.pixel[1] - pile.center[1]) <= pile.reach) return;
      close();
    }
    // the single samples under the mouse, top one first: a selected one over its displayed point
    const piled = new Map();
    map.forEachFeatureAtPixel(evt.pixel, (f) => {
      if ((f.get('nb') || 1) === 1 && f.getGeometry() && !piled.has(f.get('sampleid'))) piled.set(f.get('sampleid'), f);
    }, {
      layerFilter: (layer) => sources.includes(layer.getSource())
    });
    const features = Array.from(piled.values());
    const pixels = features.map(f => map.getPixelFromCoordinate(f.getGeometry().getCoordinates()));
    if (!piled_at(pixels)) return;
    const center = pixels[0];
    const place = features[0].getGeometry().getCoordinates();
    const offsets = spread_offsets(features.length);
    features.forEach((f, i) => {
      const at = map.getCoordinateFromPixel([center[0] + offsets[i][0], center[1] + offsets[i][1]]);
      legs.addFeature(new ol.Feature(new ol.geom.LineString([place, at])));
      const point = f.clone();
      point.setGeometry(new ol.geom.Point(at));
      point.set('origin', f);
      points.addFeature(point);
    });
    pile = {
      center: center,
      reach: Math.max(...offsets.map(o => Math.hypot(o[0], o[1]))) + 12
    };
  });
  map.getViewport().addEventListener('mouseleave', close);
  map.on('movestart', close);
  return {
    source: points,
    // a pile is spread under the mouse
    open: () => pile !== null,
    close: close
  };
}

// most lines in the tooltip, the others are counted on a last line
const HOVER_ROWS_MAX = 8;

// the lines of the tooltip of the points under the mouse, top one first: points of {sampleid, nb, own, name}
// a sample drawn twice, displayed and selected, has one line; beyond max lines, the number of the other samples
function hover_rows(item, points, max = HOVER_ROWS_MAX) {
  const seen = new Set();
  const unique = points.filter(pt => {
    if ((pt.nb || 1) !== 1) return true;
    if (seen.has(pt.sampleid)) return false;
    seen.add(pt.sampleid);
    return true;
  });
  const shown = unique.length > max ? unique.slice(0, max - 1) : unique;
  const rows = shown.map(pt => point_parts(item, pt.nb || 1, pt.own, pt.name));
  if (shown.length < unique.length) rows.push([{
    key: 'all',
    text: '+ ' + count_label(item, unique.slice(shown.length).reduce((sum, pt) => sum + (pt.nb || 1), 0))
  }]);
  return rows;
}

// the samples under the mouse, in a tooltip: names of single ones, numbers of grouped ones
// sources: the displayed samples and the selected ones; spread: the piled samples spread under the mouse, then only
// the spread one under the mouse has a tooltip, not the whole pile
function hover_count(ol, map, sources, item, spread = null) {
  const tip = document.createElement('div');
  tip.className = 'map-tip hidden bg-white text-stone-800 text-xs px-1.5 py-0.5 rounded shadow pointer-events-none whitespace-nowrap';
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
    // every point under the mouse, the top one first: samples at the same place overlap
    const points = [];
    map.forEachFeatureAtPixel(evt.pixel, (f, layer) => {
      if (spread && spread.open() && layer.getSource() !== spread.source) return;
      points.push({
        sampleid: f.get('sampleid'),
        nb: f.get('nb'),
        own: f.get('own'),
        name: f.get('name')
      });
    }, {
      layerFilter: (layer) => sources.includes(layer.getSource())
    });
    if (!points.length) return hide();
    // a line per point, public and own samples apart: one colored zone each (style.css)
    const rows = hover_rows(item, points);
    tip.replaceChildren(...rows.map(parts => {
      const row = document.createElement('div');
      row.className = 'map-tip-row';
      row.replaceChildren(...parts.map(part => {
        const span = document.createElement('span');
        span.className = 'map-tip-' + part.key;
        span.textContent = part.text;
        return span;
      }));
      return row;
    }));
    tip.classList.toggle('map-tip-split', rows.length > 1 || rows[0][0].key !== 'all');
    overlay.setPosition(evt.coordinate);
    tip.classList.remove('hidden');
    map.getTargetElement().style.cursor = 'pointer';
  });
  map.getViewport().addEventListener('mouseleave', hide);
  // the points move or change with the view
  map.on('movestart', hide);
}

// the clicked samples are displayed in the target element,
// shift+click adds or removes samples, ctrl+drag selects the samples in a box
// expand: the samples of a point of grouped ones, one by one; expand_box: the samples inside an extent
// zones: of_box, the lon/lat zone of an extent; hide, the displayed points in the zones of the selection, and the
// selected ones, are hidden
// own_color: the outline of the selected samples of the user's projects, in place of the white one
function select_samples(ol, map, samples, item, color, expand = async () => null, expand_box = async () => null,
  zones = { of_box: () => ({}), hide: () => {} }, own_color = null) {
  const target = document.getElementById(item.dataset.target);
  const selected = new ol.source.Vector();
  const style = sized_style(ol, 5, color, '#ffffff', 1.5);
  const own_style = own_color ? sized_style(ol, 5, color, own_color, 2.5) : style;
  const selected_style = (feature) => (feature.get('own') ? own_style : style)(feature);
  map.addLayer(new ol.layer.Vector({
    source: selected,
    // the user's samples over the others at the same place
    renderOrder: own_on_top,
    style: selected_style
  }));
  // selected sample features by sample id
  let selection = new Map();
  // the selected samples, placed for the view: the displayed samples may have been fetched again since
  function redraw(view_name) {
    selected.clear();
    selection.forEach(f => place_sample(ol, f, view_name));
    selected.addFeatures(Array.from(selection.values()).map(f => f.clone()));
  }
  // the pending request of the target, replaced by a newer selection
  let request = null;
  // the lon/lat zones of the selected boxes and groups, their samples drawn one by one
  let selected_zones = [];
  // zone: of the features, a box or a group
  async function show(features, toggle = false, zone = null) {
    if (request) request.abort();
    request = null;
    if (!toggle) selected_zones = [];
    if (zone) selected_zones = selected_zones.concat([zone]);
    if (!toggle) selection = new Map();
    features.forEach(f => {
      const sampleid = f.get('sampleid');
      if (toggle && selection.has(sampleid)) selection.delete(sampleid);
      else selection.set(sampleid, f);
    });
    features = Array.from(selection.values());
    if (features.length === 0) selected_zones = [];
    zones.hide(selected_zones, new Set(selection.keys()));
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
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(item.dataset.projects, fetchSettings({
        method: 'POST',
        body: fd,
        signal: controller.signal
      }));
      const html = await response.text();
      if (controller.signal.aborted) return;
      target.innerHTML = DOMPurify.sanitize(html);
      // the table of the projects of several samples
      JsComponents.applyTo(target);
    } catch (err) {
      // replaced by a newer selection, which shows its own result
      if (!controller.signal.aborted) target.textContent = '';
    }
    if (request === controller) request = null;
  }
  // all the samples under the click, the points overlap a lot; with data-clickone only the top one
  // a single click only: a double click zooms in, it doesn't select
  map.on('singleclick', (evt) => {
    const features = [];
    map.forEachFeatureAtPixel(evt.pixel, (f) => {
      // a spread point stands for its sample at its place
      features.push(f.get('origin') || f);
      // a truthy return stops at the first feature
      return item.dataset.clickone === 'true';
    }, {
      // the selected samples hide their points: shift+click on them removes them
      layerFilter: (layer) => layer.getSource() === samples || layer.getSource() === selected || layer.get('spread')
    });
    // the top point is grouped samples: zoom on their cell, and select them one by one
    if (features.length && features[0].get('nb') > 1) {
      const group = features[0];
      zoom_group(ol, map, group, evt.coordinate);
      const toggle = evt.originalEvent.shiftKey;
      expand(group).then(members => (members && members.length ? show(members, toggle, group_cell(group.get('lonlat'), group.get('cell'))) : show([group], toggle)));
      return;
    }
    show(features, evt.originalEvent.shiftKey);
  });
  const dragbox = new ol.interaction.DragBox({
    condition: ol.events.condition.platformModifierKeyOnly
  });
  map.addInteraction(dragbox);
  // the map zooms to the box, and its samples are selected one by one: a group point is at the mean position of
  // its samples, some of them can be out of the box, others in the box with the point out of it
  dragbox.on('boxend', async () => {
    const extent = dragbox.getGeometry().getExtent();
    // the samples of the box as the zoom level before the fit groups them
    const members = expand_box(extent);
    map.getView().fit(extent, {
      duration: 300
    });
    const features = await members;
    if (features) return show(features, false, zones.of_box(extent));
    // not loaded: the displayed points in the box
    const displayed = [];
    samples.forEachFeatureIntersectingExtent(extent, (f) => {
      displayed.push(f);
    });
    show(displayed);
  });
  return {
    // the selected samples, drawn over the others
    source: selected,
    style: selected_style,
    refresh: (view_name) => redraw(view_name),
    clear: () => show([])
  };
}

export {
  JsMap,
  samples_filters,
  focus_target,
  point_radius,
  point_step,
  selection_params,
  count_label,
  legend_entries,
  zoom_step,
  cell_size,
  zone_inside,
  in_zones,
  zone_points,
  group_cell,
  point_parts,
  hover_rows,
  spread_offsets,
  piled_at,
  own_on_top,
  own_count_text,
  own_share
}
