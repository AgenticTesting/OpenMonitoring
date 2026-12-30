import * as maplibre from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import { ScatterplotLayer } from '@deck.gl/layers';
import { FALLBACK_DARK_STYLE } from '../config/basemap';
import type { ProductIssue } from '../../shared/product-issues';

// Only map tiles go to the basemap provider. Keep report data in the local
// overlay. HTML controls and the keyboard-accessible marker list stay shared
// with the SVG view regardless of which renderer is active.
export function createDetailMap(
  host: HTMLElement,
  onMove: () => void,
  onReady: () => void,
  onFailure: () => void,
) {
  maplibre.setWorkerUrl(workerUrl);
  const map = new maplibre.Map({
    container: host,
    style: FALLBACK_DARK_STYLE,
    center: [10, 20],
    zoom: 1,
    minZoom: 0,
    maxZoom: 9,
    renderWorldCopies: false,
    dragRotate: false,
    pitchWithRotate: false,
    maxPitch: 0,
    attributionControl: false,
  });
  map.addControl(new maplibre.AttributionControl({ compact: true }), 'bottom-left');
  const overlay = new MapLibreOverlay({
    interleaved: true,
    layers: [],
    onError: () => queueMicrotask(onFailure),
  });
  map.addControl(overlay);
  let ready = false;
  const timeout = window.setTimeout(onFailure, 12_000);
  function reset() {
    map.fitBounds(
      [
        [-169, -55],
        [178, 74],
      ],
      { padding: 26, animate: false },
    );
  }
  map.once('load', () => {
    clearTimeout(timeout);
    ready = true;
    reset();
    onReady();
  });
  map.on('error', () => {
    if (!ready) queueMicrotask(onFailure);
  });
  map.on('webglcontextlost', () => queueMicrotask(onFailure));
  map.on('move', () => {
    if (ready) onMove();
  });
  return {
    reset,
    project(lon: number, lat: number): [number, number] {
      const point = map.project([lon, lat]);
      return [point.x, point.y];
    },
    zoom(k: number) {
      map.zoomTo(map.getZoom() + Math.log2(k));
    },
    update(issues: ProductIssue[]) {
      // Individual positions remain visible under an aggregated count as
      // nearby cities separate at higher zoom levels.
      const points = issues.flatMap((i) => i.locations);
      overlay.setProps({
        layers: [
          new ScatterplotLayer({
            id: 'impact-locations',
            data: points,
            getPosition: (p) => [p.lon, p.lat],
            radiusUnits: 'pixels',
            getRadius: 4,
            getFillColor: [85, 225, 202, 180],
          }),
        ],
      });
    },
    destroy() {
      clearTimeout(timeout);
      map.remove();
    },
  };
}
