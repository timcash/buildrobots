import * as T from "three";
import { polygonToCells } from "h3-js";
import land from "./data/land.h3.json";
import china from "./data/china.geojson.json";
import states from "./data/states.geojson.json";
import { sites, type Site, type Stop } from "./tour.ts";
import { asset } from "./paths.ts";
import { cellGeometry, surface, GLOBE_RADIUS as R, LAND_RADIUS } from "./globe-geometry.ts";
export { surface } from "./globe-geometry.ts";

const red = 0xc51920;
type Coordinates = number[][];
interface LocalMap {
  layers: { style: string; lines?: Coordinates[]; rings?: Coordinates[] }[];
  candidates: { cell: string }[];
  selected: string;
}
function lines(
  rings: Coordinates[],
  radius: number,
  color: number,
  opacity = 1,
) {
  const points: T.Vector3[] = [];
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1], ring[i]];
      const count = Math.max(
        1,
        Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.4),
      );
      for (let j = 0; j < count; j++)
        for (const t of [j / count, (j + 1) / count])
          points.push(
            surface(a[1] + (b[1] - a[1]) * t, a[0] + (b[0] - a[0]) * t, radius),
          );
    }
  return new T.LineSegments(
    new T.BufferGeometry().setFromPoints(points),
    new T.LineBasicMaterial({ color, transparent: opacity < 1, opacity }),
  );
}
function cells(
  ids: readonly string[],
  radius: number,
  color: number,
  opacity = 1,
) {
  const geometry = cellGeometry(ids, radius);
  const group = new T.Group();
  group.add(new T.Mesh(
    geometry.fill,
    new T.MeshBasicMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      side: T.FrontSide,
      toneMapped: false,
      depthWrite: opacity === 1,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  ), new T.LineSegments(geometry.outline, new T.LineBasicMaterial({
    color: 0x333333, transparent: opacity < 1, opacity: Math.max(0.35, opacity),
  })));
  return group;
}
export function createGeography() {
  const group = new T.Group();
  group.name = "geography";
  group.add(
    new T.Mesh(
      new T.SphereGeometry(R, 96, 64),
      new T.MeshBasicMaterial({ color: 0xffffff, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    ),
    new T.Mesh(new T.SphereGeometry(R * 1.002, 96, 64), new T.MeshBasicMaterial({ color: 0x333333, side: T.BackSide })),
  );
  const landGeometry = cellGeometry(land.cells, LAND_RADIUS);
  const continents = new T.Group();
  continents.add(
    new T.Mesh(landGeometry.fill, new T.MeshBasicMaterial({ color: 0xe5e5e5, side: T.FrontSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })),
    new T.LineSegments(landGeometry.outline, new T.LineBasicMaterial({ color: 0x555555, transparent: true, opacity: 0.75 })),
  );
  group.add(continents);
  const graticule: Coordinates[] = [];
  for (let lat = -60; lat <= 60; lat += 30)
    graticule.push(Array.from({ length: 181 }, (_, n) => [n * 2 - 180, lat]));
  for (let lng = -180; lng < 180; lng += 30)
    graticule.push(Array.from({ length: 91 }, (_, n) => [lng, n * 2 - 90]));
  const grid = lines(graticule, R + 0.003, 0x888888, 0.35);
  group.add(grid);
  const selection = new Set(
    china.coordinates.flatMap((polygon) => polygonToCells(polygon, 3, true)),
  );
  const chinaCells = cells(
    land.cells.filter((cell) => selection.has(cell)),
    LAND_RADIUS + 0.003,
    red,
  );
  chinaCells.visible = false;
  group.add(chinaCells);
  const markers = sites.map((site) => {
    const mesh = new T.Mesh(
      new T.SphereGeometry(0.027, 12, 8),
      new T.MeshBasicMaterial({ color: red }),
    );
    mesh.position.copy(surface(site.lat, site.lng, R + 0.035));
    mesh.userData.site = site.id;
    group.add(mesh);
    return mesh;
  });
  const detail = new T.Group();
  group.add(detail);
  const maps = new Map<string, LocalMap>();
  let generation = 0;
  async function show(stop: Stop, site: Site = sites[0]) {
    const request = ++generation;
    detail.clear();
    chinaCells.visible = stop.geo === "china";
    continents.visible = stop.layer < 3;
    markers.forEach((marker) => {
      marker.visible = stop.id === "sites" || stop.layer === 1;
    });
    grid.visible = stop.layer < 3;
    if (stop.layer >= 3) {
      const state = states.features.find(
        (feature) => feature.properties.STUSAB === site.state,
      )!;
      const rings =
        state.geometry.type === "Polygon"
          ? state.geometry.coordinates
          : state.geometry.coordinates.flat();
      detail.add(lines(rings as Coordinates[], R + 0.006, red));
    }
    if (stop.layer === 4 && "map" in site) {
      let data = maps.get(site.map);
      if (!data) {
        const response = await fetch(asset(`data/${site.map}`));
        if (!response.ok) throw new Error("The site map could not load.");
        data = (await response.json()) as LocalMap;
      }
      maps.set(site.map, data);
      if (generation !== request) return;
      for (const layer of data.layers) {
        const major = ["major-road", "runway", "rail"].includes(layer.style);
        detail.add(
          lines(
            [...(layer.lines ?? []), ...(layer.rings ?? [])],
            R + 0.011,
            major ? 0x333333 : 0x888888,
            major ? 0.9 : 0.5,
          ),
        );
      }
      detail.add(
        cells(
          data.candidates.map((candidate) => candidate.cell),
          R + 0.012,
          red,
          0.15,
        ),
      );
      detail.add(cells([data.selected], R + 0.013, red, 0.8));
    }
  }
  function pose(stop: Stop, site: Site = sites[0]) {
    let location: { lat: number; lng: number } =
      stop.geo === "china"
        ? { lat: 35, lng: 105 }
        : stop.geo === "us"
          ? { lat: 37, lng: -98 }
          : site;
    let stateDistance = 0.65;
    if (stop.layer === 3) {
      const state = states.features.find(
        (feature) => feature.properties.STUSAB === site.state,
      )!;
      const rings =
        state.geometry.type === "Polygon"
          ? state.geometry.coordinates
          : state.geometry.coordinates.flat();
      const points = (rings as Coordinates[]).flat(),
        latitudes = points.map((point) => point[1]),
        longitudes = points.map((point) => point[0]);
      const south = Math.min(...latitudes),
        north = Math.max(...latitudes),
        west = Math.min(...longitudes),
        east = Math.max(...longitudes);
      location = { lat: (south + north) / 2, lng: (west + east) / 2 };
      stateDistance =
        Math.max(
          north - south,
          (east - west) * Math.cos((location.lat * Math.PI) / 180),
        ) * 0.105;
    }
    if (stop.layer === 1)
      return {
        target: new T.Vector3(),
        position: surface(24, -104, 9.4),
        up: new T.Vector3(0, 1, 0),
      };
    const normal = surface(location.lat, location.lng, 1);
    const target = normal
      .clone()
      .multiplyScalar(R + (stop.layer === 4 ? 0.014 : 0.006));
    const distance =
      stop.layer === 2
        ? 4.8
        : stop.layer === 3
          ? stateDistance
          : "map" in site && site.map === "utah-site-map.json"
            ? 0.06
            : 0.018;
    const up = new T.Vector3(0, 1, 0)
      .addScaledVector(normal, -normal.y)
      .normalize();
    return {
      target,
      position: target.clone().addScaledVector(normal, distance),
      up,
    };
  }
  return { group, markers, show, pose };
}
