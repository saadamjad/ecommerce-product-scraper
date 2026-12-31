import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";

export interface Row {
  sku: string;
  title: string;
  descriptionHtml: string;
  descriptionText: string;
  price: number | null;
  currency: string | null;
  images: string[];
  /** Path of a JPEG on disk. */
  thumbnail: string | null;
}

/** A file for WooCommerce > Products > Import. Products arrive as drafts. */
export function toWooCommerceCsv(rows: Row[]): string {
  const lines = rows.map((r) =>
    [
      "simple",
      csvText(r.sku),
      csvText(r.title),
      "-1", // draft
      csvText(r.descriptionHtml),
      r.price === null ? "" : String(r.price),
      csvText(r.images.join(", ")),
    ].join(","),
  );
  const header = "Type,SKU,Name,Published,Description,Regular price,Images";
  return "\ufeff" + [header, ...lines].join("\r\n") + "\r\n";
}

function csvText(value: string): string {
  // Stop spreadsheets from running scraped text as a formula.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

const COLUMNS = [
  { title: "Photo", width: 17 },
  { title: "Title", width: 38 },
  { title: "Description", width: 70 },
  { title: "Price", width: 11 },
  { title: "Currency", width: 10 },
  { title: "Image files", width: 55 },
];
const EMU_PER_PIXEL = 9525;
const EMU_PER_POINT = 12_700;
const PHOTO_PIXELS = 108;
const HEADER_POINTS = 18;
const ROW_POINTS = 88;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DOC_RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006";

/** Writes an Excel workbook with each product's photo in its row. */
export async function writeWorkbook(path: string, rows: Row[]): Promise<void> {
  const zip = new yazl.ZipFile();
  const add = (name: string, xml: string) => zip.addBuffer(Buffer.from(XML + xml), name);
  const photos = rows.flatMap((r, i) => (r.thumbnail ? [{ row: i + 1, path: r.thumbnail }] : []));
  const rels = (items: [type: string, target: string][]) =>
    `<Relationships xmlns="${PACKAGE}/relationships">${items
      .map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${DOC_RELS}/${type}" Target="${target}"/>`)
      .join("")}</Relationships>`;
  const part = (name: string, type: string) =>
    `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;

  add("[Content_Types].xml",
    `<Types xmlns="${PACKAGE}/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>` +
    part("/xl/workbook.xml", "spreadsheetml.sheet.main") +
    part("/xl/worksheets/sheet1.xml", "spreadsheetml.worksheet") +
    part("/xl/styles.xml", "spreadsheetml.styles") +
    part("/xl/drawings/drawing1.xml", "drawing") + `</Types>`);
  add("_rels/.rels", rels([["officeDocument", "xl/workbook.xml"]]));
  add("xl/workbook.xml",
    `<workbook xmlns="${MAIN}" xmlns:r="${DOC_RELS}"><sheets><sheet name="Products" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  add("xl/_rels/workbook.xml.rels", rels([["worksheet", "worksheets/sheet1.xml"], ["styles", "styles.xml"]]));
  add("xl/styles.xml", STYLES);
  add("xl/worksheets/sheet1.xml", sheetXml(rows));
  add("xl/worksheets/_rels/sheet1.xml.rels", rels([["drawing", "../drawings/drawing1.xml"]]));
  add("xl/drawings/drawing1.xml",
    `<xdr:wsDr xmlns:xdr="${DRAWING}/spreadsheetDrawing" xmlns:a="${DRAWING}/main" xmlns:r="${DOC_RELS}">` +
    photos.map((p, i) => photoXml(p.row, i + 1)).join("") + `</xdr:wsDr>`);
  add("xl/drawings/_rels/drawing1.xml.rels",
    rels(photos.map((_, i) => ["image", `../media/photo${i + 1}.jpg`])));
  photos.forEach((p, i) => zip.addFile(p.path, `xl/media/photo${i + 1}.jpg`, { compress: false }));
  await finishZip(zip, path);
}

export async function finishZip(zip: yazl.ZipFile, path: string): Promise<void> {
  const failed = new Promise<never>((_, reject) => zip.on("error", reject));
  zip.end();
  await Promise.race([pipeline(zip.outputStream, createWriteStream(path)), failed]);
}

// Styles: 0 default, 1 header, 2 wrapped text, 3 price.
const STYLES =
  `<styleSheet xmlns="${MAIN}">` +
  `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
  `<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>` +
  `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function sheetXml(rows: Row[]): string {
  const text = (column: number, row: number, value: string, style: number) =>
    `<c r="${"ABCDEF"[column]}${row}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
  const header = COLUMNS.map((c, i) => text(i, 1, c.title, 1)).join("");
  const body = rows.map((r, i) => {
    const n = i + 2;
    const price = r.price === null ? "" : `<c r="D${n}" s="3"><v>${r.price}</v></c>`;
    return (
      `<row r="${n}" ht="${ROW_POINTS}" customHeight="1">` +
      text(1, n, r.title, 2) + text(2, n, r.descriptionText, 2) + price +
      text(4, n, r.currency ?? "", 2) + text(5, n, r.images.join("\n"), 2) + `</row>`
    );
  });
  return (
    `<worksheet xmlns="${MAIN}" xmlns:r="${DOC_RELS}">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${COLUMNS.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData><row r="1" ht="${HEADER_POINTS}" customHeight="1">${header}</row>${body.join("")}</sheetData><drawing r:id="rId1"/></worksheet>`
  );
}

function photoXml(row: number, n: number): string {
  const size = PHOTO_PIXELS * EMU_PER_PIXEL;
  const offset = 4 * EMU_PER_PIXEL;
  // Some viewers ignore the cell and use this absolute position instead.
  const top = (HEADER_POINTS + (row - 1) * ROW_POINTS) * EMU_PER_POINT + offset;
  const corner = (at: number) =>
    `<xdr:col>0</xdr:col><xdr:colOff>${at}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${at}</xdr:rowOff>`;
  return (
    `<xdr:twoCellAnchor editAs="oneCell"><xdr:from>${corner(offset)}</xdr:from><xdr:to>${corner(offset + size)}</xdr:to>` +
    `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${n + 1}" name="Photo ${n}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip r:embed="rId${n}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:xfrm><a:off x="${offset}" y="${top}"/><a:ext cx="${size}" cy="${size}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`
  );
}

function xmlText(value: string): string {
  return value
    .slice(0, 32_000) // Excel's limit is 32,767 characters per cell.
    .toWellFormed()
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
