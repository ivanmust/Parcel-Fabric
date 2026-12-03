import type { GeoJsonPolygon } from "../../../common/utils/geojson.js";
import type { ParcelPreview, PreviewParcel, PreviewState } from "../models/parcel-preview.model.js";

/**
 * The picture LAIS shows next to a transaction: the parent parcel(s) before the change on the left, the resulting
 * parcels after it on the right, both at the same scale, with the UPIs and areas. Plain SVG (no dependencies),
 * built from the preview's GeoJSON. Shapes are drawn in a local metric plane (equirectangular around the centre),
 * which keeps their proportions at the size of a parcel.
 */

const W = 1000;
const PANEL_W = 470;
const PANEL_H = 400;
const GAP = 20;
const MARGIN = 20;
const HEADER_H = 74;
const PAD = 34;
const ROW_H = 20;

const CHILD_FILLS = ["#bfdbfe", "#bbf7d0", "#fecaca", "#e9d5ff", "#fef08a", "#fbcfe8", "#a5f3fc", "#fed7aa"];
const PARENT_FILL = "#fde7c3";
const INK = "#1f2937";
const MUTED = "#6b7280";
const FONT = "font-family=\"Segoe UI, Arial, sans-serif\"";

const STATE_TEXT: Record<PreviewState, string> = {
  awaiting_edit: "Waiting for the GIS editor: the subdivision is not saved yet",
  proposed: "Proposed by the GIS editor: awaiting the registrar's approval",
  posted: "Posted: official parcels in sde.DEFAULT",
  closed: "Closed: the version was removed without posting",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (n: number) => String(Math.round(n * 10) / 10);

type Ring = Array<[number, number]>;

/** GeoJSON → rings (outer and holes together; the SVG uses the even-odd rule). */
function ringsOf(geometry: GeoJsonPolygon | null): Ring[] {
  if (!geometry) return [];
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.flat().map((ring) => ring.map(([x, y]) => [x!, y!] as [number, number]));
}

function centroid(ring: Ring): [number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i]!;
    const [x1, y1] = ring[i + 1]!;
    const cross = x0 * y1 - x1 * y0;
    a += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(a) < 1e-12) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [cx / (3 * a), cy / (3 * a)];
}

/** 1, 2 or 5 × 10^n metres: the longest such length that fits in `maxMetres`. */
function niceLength(maxMetres: number): number {
  if (!(maxMetres > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(maxMetres));
  for (const step of [5, 2, 1]) if (step * power <= maxMetres) return step * power;
  return power;
}

interface Shape {
  /** Pixel rings, y pointing down. */
  rings: Ring[];
  /** Label position in pixels. */
  at: [number, number] | null;
  /** The shape's pixel size, to decide how much to write inside it. */
  width: number;
}

interface Layout {
  shapes: (parcels: PreviewParcel[]) => Shape[];
  metresToPx: number;
}

function layoutFor(preview: ParcelPreview): Layout | null {
  const all = [...preview.parent_parcels, ...preview.child_parcels].flatMap((p) => ringsOf(p.geometry));
  if (!all.length) return null;
  const pts = all.flat();
  // Latitudes are clamped so a test plane (not degrees) cannot flip the horizontal scale.
  const lat0 = Math.max(-85, Math.min(85, pts.reduce((s, p) => s + p[1], 0) / pts.length));
  const lon0 = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110_574;
  const metric = (p: [number, number]): [number, number] => [(p[0] - lon0) * kx, (p[1] - Math.max(-85, lat0)) * ky];
  const m = pts.map(metric);
  const xs = m.map((p) => p[0]);
  const ys = m.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const w = Math.max(maxX - minX, 1e-6);
  const h = Math.max(maxY - minY, 1e-6);
  const scale = Math.min((PANEL_W - 2 * PAD) / w, (PANEL_H - 2 * PAD - 22) / h);
  const ox = (PANEL_W - w * scale) / 2;
  const oy = (PANEL_H - h * scale) / 2 + 12;
  const px = (p: [number, number]): [number, number] => {
    const [x, y] = metric(p);
    return [ox + (x - minX) * scale, oy + (maxY - y) * scale];
  };
  return {
    metresToPx: scale,
    shapes: (parcels) =>
      parcels.map((p) => {
        const rings = ringsOf(p.geometry).map((r) => r.map(px));
        const outer = rings.reduce<Ring | null>((best, r) => (!best || r.length > best.length ? r : best), null);
        const xsPx = outer?.map((q) => q[0]) ?? [0];
        return { rings, at: outer ? centroid(outer) : null, width: Math.max(...xsPx) - Math.min(...xsPx) };
      }),
  };
}

const pathOf = (rings: Ring[]) => rings.map((r) => `M${r.map(([x, y]) => `${num(x)},${num(y)}`).join("L")}Z`).join("");

function parcelText(p: PreviewParcel, tag: string): string {
  if (p.UPI) return p.UPI;
  return p.upi_status === "pending" ? `${tag} · UPI at approval` : tag;
}

/** One panel: the parcels at the shared scale, with labels, a scale bar and (optionally) the parent's outline. */
function panel(opts: { x: number; y: number; title: string; layout: Layout | null; parcels: PreviewParcel[]; fills: string[]; tags: string[]; outline?: PreviewParcel[]; empty: string }): string {
  const { x, y, title, layout, parcels, fills, tags, outline, empty } = opts;
  const out: string[] = [`<g transform="translate(${x},${y})">`, `<rect width="${PANEL_W}" height="${PANEL_H}" rx="8" fill="#ffffff" stroke="#d1d5db"/>`];
  out.push(`<text x="16" y="26" ${FONT} font-size="14" font-weight="700" fill="${INK}">${esc(title)}</text>`);
  if (!layout || !parcels.length) {
    out.push(`<text x="${PANEL_W / 2}" y="${PANEL_H / 2}" text-anchor="middle" ${FONT} font-size="13" fill="${MUTED}">${esc(empty)}</text>`);
  } else {
    const shapes = layout.shapes(parcels);
    shapes.forEach((s, i) => out.push(`<path d="${pathOf(s.rings)}" fill="${fills[i % fills.length]}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round" fill-rule="evenodd"/>`));
    // the original boundary on top of the new parcels
    if (outline?.length) {
      for (const s of layout.shapes(outline)) out.push(`<path d="${pathOf(s.rings)}" fill="none" stroke="#b45309" stroke-width="2" stroke-dasharray="7 4"/>`);
    }
    shapes.forEach((s, i) => {
      if (!s.at) return;
      const p = parcels[i]!;
      const room = s.width > 120;
      const lines = [`<tspan x="${num(s.at[0])}" dy="0" font-weight="700">${esc(room || p.UPI ? parcelText(p, tags[i]!) : tags[i]!)}</tspan>`];
      if (p.area_sqm !== null) lines.push(`<tspan x="${num(s.at[0])}" dy="14">${esc(fmt(p.area_sqm))} m²</tspan>`);
      out.push(`<text x="${num(s.at[0])}" y="${num(s.at[1] - 3)}" text-anchor="middle" ${FONT} font-size="${room ? 12 : 11}" fill="${INK}" stroke="#ffffff" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${lines.join("")}</text>`);
    });
    // scale bar, bottom left
    const metres = niceLength(((PANEL_W - 2 * PAD) * 0.3) / layout.metresToPx);
    const bar = metres * layout.metresToPx;
    out.push(`<g transform="translate(16,${PANEL_H - 18})"><path d="M0,0H${num(bar)}M0,-4V4M${num(bar)},-4V4" stroke="${INK}" stroke-width="1.5" fill="none"/><text x="${num(bar + 8)}" y="4" ${FONT} font-size="11" fill="${INK}">${metres} m</text></g>`);
  }
  out.push("</g>");
  return out.join("");
}

function legendRows(preview: ParcelPreview): Array<{ left: string; right: string }> {
  const parents = preview.parent_parcels.map((p, i) => ({ left: parcelText(p, preview.parent_parcels.length > 1 ? `Parent ${i + 1}` : "Parent"), area: p.area_sqm }));
  const children = preview.child_parcels.map((p, i) => ({
    left: `${String.fromCharCode(65 + (i % 26))}  ${p.UPI ?? "UPI assigned at approval"}${p.upi_status === "planned" ? " (reserved)" : ""}`,
    area: p.area_sqm,
  }));
  const rows = Math.max(parents.length, children.length);
  return Array.from({ length: rows }, (_, i) => ({
    left: parents[i] ? `${parents[i]!.left}${parents[i]!.area !== null ? `  ·  ${fmt(parents[i]!.area!)} m²` : ""}` : "",
    right: children[i] ? `${children[i]!.left}${children[i]!.area !== null ? `  ·  ${fmt(children[i]!.area!)} m²` : ""}` : "",
  }));
}

export function renderParcelPreviewSvg(preview: ParcelPreview): string {
  const layout = layoutFor(preview);
  const rows = legendRows(preview);
  const legendTop = MARGIN + HEADER_H + PANEL_H + 14;
  const legendH = 30 + rows.length * ROW_H + 26;
  const height = legendTop + legendH + MARGIN;
  const leftX = MARGIN;
  const rightX = MARGIN + PANEL_W + GAP + 20;
  const panelsX = [MARGIN, W - MARGIN - PANEL_W];
  const parentTags = preview.parent_parcels.map((_, i) => (preview.parent_parcels.length > 1 ? `Parent ${i + 1}` : "Parent"));
  const childTags = preview.child_parcels.map((_, i) => String.fromCharCode(65 + (i % 26)));
  const noun = preview.Transaction_Type === "Subdivision" ? { before: "BEFORE · Parent parcel", after: "AFTER · Child parcels" } : { before: "BEFORE · Current parcel(s)", after: "AFTER · Resulting parcel(s)" };
  const difference = preview.totals.difference_sqm;

  const title = `${preview.Transaction_Type} ${preview.Transaction_ID}: parcel preview`;
  const description = `${STATE_TEXT[preview.state]}. Parent: ${preview.parent_parcels.map((p) => p.UPI ?? "no UPI").join(", ") || "none"}. Result: ${preview.child_parcels.map((p) => p.UPI ?? "UPI at approval").join(", ") || "none yet"}.`;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" style="max-width:100%;height:auto" role="img" aria-labelledby="t d">`,
    `<title id="t">${esc(title)}</title><desc id="d">${esc(description)}</desc>`,
    `<rect width="${W}" height="${height}" fill="#f3f4f6"/>`,
    `<text x="${MARGIN}" y="${MARGIN + 18}" ${FONT} font-size="18" font-weight="700" fill="${INK}">${esc(preview.Transaction_Type)} · ${esc(preview.Transaction_ID)}</text>`,
    `<text x="${MARGIN}" y="${MARGIN + 38}" ${FONT} font-size="12" fill="${MUTED}">${esc(STATE_TEXT[preview.state])}</text>`,
    `<text x="${MARGIN}" y="${MARGIN + 56}" ${FONT} font-size="12" fill="${MUTED}">Stage ${esc(preview.stage)}${preview.version_name ? ` · version ${esc(preview.version_name)}` : ""}</text>`,
    panel({ x: panelsX[0]!, y: MARGIN + HEADER_H, title: noun.before, layout, parcels: preview.parent_parcels, fills: [PARENT_FILL], tags: parentTags, empty: "No existing parcel (new plot)" }),
    panel({
      x: panelsX[1]!,
      y: MARGIN + HEADER_H,
      title: noun.after,
      layout,
      parcels: preview.child_parcels,
      fills: CHILD_FILLS,
      tags: childTags,
      outline: preview.parent_parcels,
      empty: preview.state === "closed" ? "The version was closed without posting" : "Nothing saved in the GIS version yet",
    }),
    `<text x="${W / 2}" y="${MARGIN + HEADER_H + PANEL_H / 2 + 4}" text-anchor="middle" ${FONT} font-size="22" fill="${MUTED}">→</text>`,
    // legend
    `<rect x="${MARGIN}" y="${legendTop}" width="${W - 2 * MARGIN}" height="${legendH}" rx="8" fill="#ffffff" stroke="#d1d5db"/>`,
    `<text x="${leftX + 16}" y="${legendTop + 22}" ${FONT} font-size="12" font-weight="700" fill="${INK}">Before</text>`,
    `<text x="${rightX + 16}" y="${legendTop + 22}" ${FONT} font-size="12" font-weight="700" fill="${INK}">After</text>`,
  ];
  rows.forEach((row, i) => {
    const y = legendTop + 30 + (i + 1) * ROW_H - 6;
    if (row.left) parts.push(`<rect x="${leftX + 16}" y="${y - 11}" width="12" height="12" rx="2" fill="${PARENT_FILL}" stroke="${INK}"/><text x="${leftX + 36}" y="${y}" ${FONT} font-size="12" fill="${INK}">${esc(row.left)}</text>`);
    if (row.right) parts.push(`<rect x="${rightX + 16}" y="${y - 11}" width="12" height="12" rx="2" fill="${CHILD_FILLS[i % CHILD_FILLS.length]}" stroke="${INK}"/><text x="${rightX + 36}" y="${y}" ${FONT} font-size="12" fill="${INK}">${esc(row.right)}</text>`);
  });
  const sum = preview.child_parcels.length
    ? `Total before ${fmt(preview.totals.parent_area_sqm)} m² · after ${fmt(preview.totals.child_area_sqm)} m² · difference ${difference > 0 ? "+" : ""}${fmt(difference)} m²`
    : `Total before ${fmt(preview.totals.parent_area_sqm)} m²`;
  parts.push(
    `<text x="${leftX + 16}" y="${legendTop + legendH - 10}" ${FONT} font-size="11" fill="${MUTED}">${esc(sum)}  ·  dashed line = the original parcel boundary  ·  generated ${esc(preview.generated_at)}</text>`,
    "</svg>",
  );
  return parts.join("");
}
