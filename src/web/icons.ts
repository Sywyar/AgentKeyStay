import { html, type Html } from "./html.ts";

const shapes = {
  repository: html`<path d="M5 19V5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12"/>`,
  branch: html`<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="7" r="2.2"/><path d="M6 7.2v9.6M18 9.2c0 4-6 3.3-10.5 5.3"/>`,
  commit: html`<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>`,
  tag: html`<path d="M4 4h8l8 8-8 8-8-8z"/><circle cx="8.5" cy="8.5" r="1.2"/>`,
  computer: html`<path d="M5 5h14v10H5zM2 19h20"/>`,
  cloud: html`<path d="M7 18a4 4 0 0 1-.5-8 6 6 0 0 1 11.5 1.5A3.3 3.3 0 0 1 17.5 18z"/>`,
  clock: html`<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>`,
  sign: html`<path d="M4 20l1-4L16 5l3 3L8 19zM13 20h7"/>`,
  push: html`<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>`,
  workflow: html`<path d="M4 4h6v6H4zM14 14h6v6h-6zM7 10v4a3 3 0 0 0 3 3h4"/>`,
  key: html`<circle cx="8" cy="12" r="4"/><path d="M12 12h9M17 12v4M21 12v3"/>`,
  release: html`<path d="M12 3v11M8 10l4 4 4-4M4 15v5h16v-5"/>`,
  phone: html`<path d="M7 3h10v18H7zM11 18h2"/>`,
  finger: html`<path d="M6 16v-4a6 6 0 0 1 12 0v3M9 19v-7a3 3 0 0 1 6 0v6M12 12v9"/>`,
  bell: html`<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4"/>`,
  note: html`<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7"/>`,
  pencil: html`<path d="M4 20l1-4L16 5l3 3L8 19zM13.5 7.5l3 3"/>`,
  check: html`<path d="M4 12.5l5.5 5.5L20 7"/>`,
  plus: html`<path d="M12 5v14M5 12h14"/>`,
  person: html`<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>`,
};
export type Icon = keyof typeof shapes;

/** Always next to a word, or to one that only screen readers get. */
export const icon = (name: Icon): Html => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${shapes[name]}</svg>`;
