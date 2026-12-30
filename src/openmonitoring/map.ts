import { geoNaturalEarth1, geoPath, geoGraticule, select, zoom, zoomIdentity, type ZoomTransform } from 'd3';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { FeatureCollection } from 'geojson';
import worldUrl from '../../public/data/countries-50m.json?url';
import type { ProductIssue, IssueLocation } from '../../shared/product-issues';
import { severityOrder } from './issues';
import type { createDetailMap } from './detail-map';

interface Marker {
  x: number;
  y: number;
  issues: Set<ProductIssue>;
  places: Set<string>;
  severity: string;
}
const labels: [string, number, number][] = [
  ['NORTH AMERICA', -111, 52],
  ['SOUTH AMERICA', -59, -16],
  ['EUROPE', 23, 53],
  ['AFRICA', 19, 8],
  ['ASIA', 91, 50],
  ['OCEANIA', 134, -24],
];

function node(type: string, attrs: Record<string, string | number>) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', type);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

export class IssueMap {
  private readonly svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private readonly ocean = node('path', { class: 'grid' });
  private readonly land = node('g', { class: 'land' });
  private readonly labels = node('g', { class: 'continents' });
  private readonly markers = node('g', { class: 'markers' });
  private readonly projection = geoNaturalEarth1();
  private readonly tip = document.querySelector<HTMLElement>('#map-tooltip')!;
  private readonly behavior = zoom<SVGSVGElement, unknown>()
    .scaleExtent([1, 12])
    .on('zoom', (event) => {
      this.transform = event.transform;
      this.tip.hidden = true;
      this.drawMarkers();
    });
  private countries?: FeatureCollection;
  private transform: ZoomTransform = zoomIdentity;
  private issues: ProductIssue[] = [];
  private width = 0;
  private height = 0;
  private detailed?: ReturnType<typeof createDetailMap>;
  private detailHost?: HTMLElement;
  private active = false;

  constructor(
    private container: HTMLElement,
    private onSelect: (issues: ProductIssue[], label: string) => void,
  ) {
    container.append(this.svg);
    this.svg.append(this.ocean, this.land, this.labels, this.markers);
    select(this.svg).call(this.behavior);
    this.svg.addEventListener('mouseleave', () => {
      this.tip.hidden = true;
    });
    document.querySelector('#zoom-in')!.addEventListener('click', () => this.scale(1.6));
    document.querySelector('#zoom-out')!.addEventListener('click', () => this.scale(1 / 1.6));
    document.querySelector('#recenter')!.addEventListener('click', () => this.reset());
    container.addEventListener('keydown', (event) => {
      if (event.key === '+' || event.key === '=') this.scale(1.6);
      if (event.key === '-') this.scale(1 / 1.6);
      if (event.key === 'Home') this.reset();
    });
    const resize = new ResizeObserver(() => this.fit());
    resize.observe(container);
    void this.load().catch(() => {
      container.replaceChildren(
        document.createTextNode('Map unavailable. Use the issue feed to explore reports.'),
      );
      container.classList.add('empty');
    });
  }

  private async load() {
    const topology: Topology<{ countries: GeometryCollection }> = await (await fetch(worldUrl)).json();
    this.countries = feature(topology, topology.objects.countries);
    this.countries.features = this.countries.features.filter((c) => c.properties?.name !== 'Antarctica');
    this.fit();
  }
  private scale(k: number) {
    if (this.active) this.detailed?.zoom(k);
    else select(this.svg).call(this.behavior.scaleBy, k);
  }
  reset() {
    if (this.active) this.detailed?.reset();
    else select(this.svg).call(this.behavior.transform, zoomIdentity);
  }

  async expand(expanded: boolean) {
    this.active = false;
    this.container.classList.remove('has-detail');
    this.detailed?.destroy();
    this.detailed = undefined;
    this.detailHost?.remove();
    this.detailHost = undefined;
    this.drawMarkers();
    if (!expanded || !window.WebGL2RenderingContext) return;
    const host = (this.detailHost = document.createElement('div'));
    host.className = 'detail-host';
    this.container.prepend(host);
    const fallback = () => {
      if (this.detailHost === host) void this.expand(false);
    };
    try {
      const { createDetailMap } = await import('./detail-map');
      if (this.detailHost !== host) return;
      this.detailed = createDetailMap(
        host,
        () => this.drawMarkers(),
        () => {
          if (this.detailHost !== host) return;
          this.container.classList.add('has-detail');
          this.active = true;
          this.detailed?.update(this.issues);
          this.drawMarkers();
        },
        fallback,
      );
    } catch {
      fallback();
    }
  }

  private fit() {
    if (!this.countries) return;
    const w = (this.width = this.container.clientWidth);
    const h = (this.height = this.container.clientHeight);
    if (w < 50 || h < 50) return;
    this.projection.fitExtent(
      [
        [w * 0.02, 8],
        [w * 0.98, h - 8],
      ],
      this.countries,
    );
    const path = geoPath(this.projection);
    this.ocean.setAttribute('d', path(geoGraticule().step([20, 20])()) || '');
    this.land.replaceChildren(...this.countries.features.map((c) => node('path', { d: path(c) || '' })));
    this.labels.replaceChildren(
      ...labels.map(([text, lon, lat]) => {
        const [x, y] = this.projection([lon, lat])!;
        const label = node('text', { x, y });
        label.textContent = text;
        return label;
      }),
    );
    this.behavior.translateExtent([
      [0, 0],
      [w, h],
    ]);
    this.reset();
  }
  update(issues: ProductIssue[]) {
    this.issues = issues;
    if (this.active) this.detailed?.update(issues);
    this.tip.hidden = true;
    this.drawMarkers();
  }
  private point(place: IssueLocation) {
    if (
      !Number.isFinite(place.lat) ||
      !Number.isFinite(place.lon) ||
      Math.abs(place.lat) > 90 ||
      Math.abs(place.lon) > 180
    )
      return;
    if (this.active && this.detailed) return this.detailed.project(place.lon, place.lat);
    const point = this.projection([place.lon, place.lat]);
    if (point) return this.transform.apply(point);
  }
  private drawMarkers() {
    if (!this.countries) return;
    for (const layer of [this.ocean, this.land, this.labels])
      layer.setAttribute('transform', this.transform.toString());
    this.labels.setAttribute('opacity', String(Math.max(0, 2 - this.transform.k)));
    const groups: Marker[] = [];
    for (const issue of this.issues)
      for (const place of issue.locations) {
        const point = this.point(place);
        if (!point) continue;
        const [x, y] = point;
        if (x < 0 || x > this.width || y < 0 || y > this.height) continue;
        let group = groups.find((g) => Math.hypot(g.x - x, g.y - y) < 26);
        if (!group) {
          group = { x, y, issues: new Set(), places: new Set(), severity: issue.severity };
          groups.push(group);
        }
        group.issues.add(issue);
        group.places.add(place.label);
        if (severityOrder.indexOf(issue.severity) < severityOrder.indexOf(group.severity))
          group.severity = issue.severity;
      }
    this.markers.replaceChildren(...groups.map((group) => this.marker(group)));
  }

  private marker(group: Marker) {
    const { x, y, severity, places, issues } = group;
    const name = Array.from(places).slice(0, 2).join(' · ') + (places.size > 2 ? ' +' + (places.size - 2) : '');
    const summary = name + ' · ' + issues.size + (issues.size === 1 ? ' issue' : ' issues');
    const dot = node('g', {
      class: 'marker',
      transform: 'translate(' + x + ' ' + y + ')',
      tabindex: 0,
      role: 'button',
      'aria-label': summary,
      'data-risk': severity,
    });
    const radius = issues.size > 1 ? 11 : 5;
    dot.append(
      node('circle', { r: radius + 7, class: 'halo' }),
      node('circle', { r: radius + 3, class: 'ring' }),
      node('circle', { r: radius, class: 'core' }),
    );
    if (issues.size > 1) {
      const number = node('text', { y: 3.5 });
      number.textContent = String(issues.size);
      dot.append(number);
    }
    const show = () => {
      this.tip.textContent = summary;
      this.tip.hidden = false;
      this.tip.style.left =
        Math.min(this.width - this.tip.offsetWidth - 5, Math.max(5, x - this.tip.offsetWidth / 2)) + 'px';
      this.tip.style.top = Math.max(48, this.container.offsetTop + y - this.tip.offsetHeight - 19) + 'px';
    };
    const hide = () => {
      this.tip.hidden = true;
    };
    const activate = () => {
      hide();
      this.onSelect(Array.from(issues), name);
    };
    dot.addEventListener('mouseenter', show);
    dot.addEventListener('focus', show);
    dot.addEventListener('mouseleave', hide);
    dot.addEventListener('blur', hide);
    dot.addEventListener('click', activate);
    dot.addEventListener('keydown', (e) => {
      if (e instanceof KeyboardEvent && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        activate();
      }
    });
    return dot;
  }
}
