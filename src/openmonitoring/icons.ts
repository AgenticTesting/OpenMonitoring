const lines = {
  search: 'M20 20l-4-4 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  workspace: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v5H3zM14 15h7v5h-7z',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20',
  bars: 'M5 20v-5m7 5V9m7 11V4',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  reset: 'M3 4v6h6M3 10a9 9 0 1 1 1 7',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  close: 'M5 5l14 14M19 5 5 19',
  arrow: 'M9 6l6 6-6 6',
  link: 'M7 7H4v13h13v-3M12 4h8v8M9 15 20 4',
  target: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v5m0 12v5M1 12h5m12 0h5M12 12h.1',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  sort: 'M3 6h13M3 12h9m-9 6h5M18 9v11l-3-3m3 3 3-3',
  alert: 'M11 4a1 1 0 0 1 2 0l9 16H2zM12 10v4m0 3h.1',
  check: 'M21 11v1a9 9 0 1 1-5-8M8 11l4 4 10-11',
  box: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10M8 5l9 5',
  outage: 'M5 17a4 4 0 0 1-.5-8A7 7 0 0 1 18 8a5 5 0 0 1 1 10m-6-8-4 6h6l-4 6',
  bug: 'M6 13a6 6 0 0 1 12 0v2a6 6 0 0 1-12 0zM9 7V5a3 3 0 0 1 6 0v2m-9 4L3 8m3 7H2m5 3-4 3m15-10 3-3m-3 7h4m-5 3 4 3m-9-8v7',
  security: 'M12 2 3 6v6q1 6 9 10 8-4 9-10V6zM12 8v5m0 3h.1',
  ai: 'M9 4h6v4h4v8h-4v4H9v-4H5V8h4zM9 12h.1m5.9 0h.1M2 10v4m20-4v4',
  hardware: 'M6 6h12v12H6zM10 10h4v4h-4zM9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4',
  production: 'M13 3a6 6 0 0 0-4 8L3 17a3 3 0 0 0 4 4l6-6a6 6 0 0 0 8-7l-4 4-5-5 4-4z',
  network: 'M2 8q10-9 20 0M5 12q7-6 14 0M8 16q4-3 8 0m-4 4h.1',
  pin: 'M12 22q8-8 8-13A8 8 0 0 0 4 9q0 5 8 13M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  save: 'M5 3h14v18l-7-5-7 5z',
};
export function icon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', lines[name as keyof typeof lines] ?? lines.pulse);
  svg.append(path);
  return svg;
}
