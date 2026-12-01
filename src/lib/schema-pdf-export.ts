import type { DatasetScan } from "./fs-local";
import { isImagePath, isPdfPath, readFileAtPath } from "./fs-local";
import type { DatasetSchemaDefinition } from "./dataset-schema-types";
import { exportBlocksForSchema } from "./export-placement-editor";
import { fieldDefByKey } from "./meta-field-access";
import { displayLocId } from "./meta-schema";
import { formatObsoleteValue, listObsoleteFields } from "./meta-obsolete-fields";
import {
  filterExportFieldKeys,
  formatExportFieldValue,
  isEmptyExportValue,
  scansForSchemaExport,
} from "./schema-export-shared";

export type SchemaPdfExportOptions = {
  omitEmptyOptional?: boolean;
  includeCover?: boolean;
  /** PDF-Dateien aus dem Datensatz-Ordner nach dem Datenblatt anfügen (Exportformular → Dateien). */
  includeAttachedPdfs?: boolean;
};

type PdfPageInsert = { afterPageIndex: number; bytes: Uint8Array[] };

async function mergeAttachedPdfPages(jspdfBlob: Blob, inserts: PdfPageInsert[]): Promise<Blob> {
  if (!inserts.length) return jspdfBlob;
  const { PDFDocument } = await import("pdf-lib");
  const mainPdf = await PDFDocument.load(await jspdfBlob.arrayBuffer());
  const byAfter = new Map<number, Uint8Array[]>();
  for (const ins of inserts) {
    const list = byAfter.get(ins.afterPageIndex) ?? [];
    list.push(...ins.bytes);
    byAfter.set(ins.afterPageIndex, list);
  }

  const out = await PDFDocument.create();
  const pageCount = mainPdf.getPageCount();
  for (let i = 0; i < pageCount; i++) {
    const [copied] = await out.copyPages(mainPdf, [i]);
    out.addPage(copied);
    const attachments = byAfter.get(i);
    if (!attachments?.length) continue;
    for (const raw of attachments) {
      try {
        const att = await PDFDocument.load(raw);
        const indices = att.getPageIndices();
        if (!indices.length) continue;
        const pages = await out.copyPages(att, indices);
        for (const p of pages) out.addPage(p);
      } catch {
        /* Einzeldatei überspringen */
      }
    }
  }
  const saved = await out.save();
  return new Blob([new Uint8Array(saved)], { type: "application/pdf" });
}

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 17;
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_Y = PAGE_H - 11;
const BODY_BOTTOM = FOOTER_Y - 6;

type PdfTheme = {
  ink: [number, number, number];
  muted: [number, number, number];
  line: [number, number, number];
  accent: [number, number, number];
};

const THEME: PdfTheme = {
  ink: [24, 24, 27],
  muted: [113, 113, 122],
  line: [228, 228, 231],
  accent: [39, 39, 42],
};

type ImagePayload = { dataUrl: string; format: "JPEG" | "PNG"; w: number; h: number };

async function loadImagePayload(scan: DatasetScan, path: string): Promise<ImagePayload | null> {
  const file = await readFileAtPath(scan.handle, path);
  if (!file) return null;
  const mime = (file.type || "").toLowerCase();
  if (!mime.startsWith("image/") && !isImagePath(path)) return null;
  const format: "JPEG" | "PNG" = mime.includes("png") || path.toLowerCase().endsWith(".png") ? "PNG" : "JPEG";
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  let bin = "";
  for (const b of u8) bin += String.fromCharCode(b);
  const dataUrl = `data:${mime || "image/jpeg"};base64,${btoa(bin)}`;
  const dims = await measureImage(dataUrl);
  return { dataUrl, format, w: dims.w, h: dims.h };
}

function measureImage(dataUrl: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error("Bild konnte nicht gelesen werden"));
    img.src = dataUrl;
  });
}

export async function buildSchemaPdf(
  schema: DatasetSchemaDefinition,
  scans: DatasetScan[],
  options: SchemaPdfExportOptions = {},
): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const omitEmpty = options.omitEmptyOptional !== false;
  const includeCover = options.includeCover !== false;
  const includeAttachedPdfs = options.includeAttachedPdfs !== false;
  const datasets = scansForSchemaExport(scans, schema);
  const pdfInserts: PdfPageInsert[] = [];
  const exportStamp = new Date().toLocaleString("de-DE");
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });

  let pageNum = 0;
  let y = MARGIN;
  let sheetFooter = schema.name;

  const setInk = () => doc.setTextColor(...THEME.ink);
  const setMuted = () => doc.setTextColor(...THEME.muted);
  const setAccent = () => doc.setTextColor(...THEME.accent);

  const drawFooter = (context: string) => {
    doc.setDrawColor(...THEME.line);
    doc.setLineWidth(0.15);
    doc.line(MARGIN, FOOTER_Y - 3, PAGE_W - MARGIN, FOOTER_Y - 3);
    setMuted();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text(context, MARGIN, FOOTER_Y);
    doc.text(String(pageNum), PAGE_W / 2, FOOTER_Y, { align: "center" });
    doc.text(exportStamp.slice(0, 10), PAGE_W - MARGIN, FOOTER_Y, { align: "right" });
    setInk();
  };

  const newPage = (footerContext: string) => {
    if (pageNum > 0) doc.addPage();
    pageNum += 1;
    sheetFooter = footerContext;
    drawFooter(footerContext);
    return MARGIN;
  };

  const ensureSpace = (need: number) => {
    if (y + need <= BODY_BOTTOM) return;
    y = newPage(sheetFooter);
  };

  const drawFieldRow = (label: string, value: string, mono = false) => {
    const valueLines = doc.splitTextToSize(value, CONTENT_W - 48);
    const rowH = Math.max(7, valueLines.length * 4.2 + 3);
    ensureSpace(rowH + 2);

    setMuted();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(label.toUpperCase(), MARGIN, y + 3);

    setInk();
    doc.setFont(mono ? "courier" : "helvetica", "normal");
    doc.setFontSize(10);
    doc.text(valueLines, MARGIN + 48, y + 3.5);

    doc.setDrawColor(...THEME.line);
    doc.setLineWidth(0.12);
    doc.line(MARGIN, y + rowH, PAGE_W - MARGIN, y + rowH);
    y += rowH + 1.5;
  };

  const drawSectionTitle = (title: string) => {
    ensureSpace(10);
    setAccent();
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(title, MARGIN, y);
    y += 6;
    setInk();
  };

  if (includeCover) {
    y = newPage(schema.name);
    doc.setDrawColor(...THEME.accent);
    doc.setLineWidth(0.6);
    doc.line(MARGIN, MARGIN + 4, MARGIN + 28, MARGIN + 4);

    setMuted();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("R-Base · Datenblätter", MARGIN, MARGIN + 11);

    setInk();
    doc.setFont("helvetica", "bold");
    doc.setFontSize(26);
    doc.text(schema.name, MARGIN, MARGIN + 28);

    setAccent();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.text(`Schema ${schema.id} · Prefix ${schema.loxPrefix}`, MARGIN, MARGIN + 38);

    setMuted();
    doc.setFontSize(10);
    doc.text(`${datasets.length} Datensätze`, MARGIN, MARGIN + 48);
    doc.text(`Export: ${exportStamp}`, MARGIN, MARGIN + 56);
    doc.text("Layout: Exportformular", MARGIN, MARGIN + 64);
  }

  if (!datasets.length) {
    if (!includeCover) y = newPage(schema.name);
    setMuted();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.text("Keine Datensätze für dieses Schema im Stammordner.", MARGIN, MARGIN + 12);
    return doc.output("blob");
  }

  const blocks = exportBlocksForSchema(schema);
  const sheetPageByLoc = new Map<string, number>();

  for (const scan of datasets) {
    const meta = scan.meta;
    const title = meta.bezeichnung.trim() || "Ohne Bezeichnung";
    const locLabel = displayLocId(meta.locId);
    sheetFooter = locLabel;
    y = newPage(locLabel);
    sheetPageByLoc.set(scan.meta.locId, pageNum);

    setMuted();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text(schema.name, MARGIN, y);
    doc.text(locLabel, PAGE_W - MARGIN, y, { align: "right" });
    y += 4;

    doc.setDrawColor(...THEME.accent);
    doc.setLineWidth(0.35);
    doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    y += 8;

    setInk();
    doc.setFont("helvetica", "bold");
    doc.setFontSize(17);
    const titleLines = doc.splitTextToSize(title, CONTENT_W);
    doc.text(titleLines, MARGIN, y);
    y += titleLines.length * 7.2 + 4;

    let attachedPdfBytes: Uint8Array[] = [];

    for (const block of blocks) {
      if (block.kind === "fields") {
        const keys = filterExportFieldKeys(schema, meta, block.fieldKeys, omitEmpty);
        if (!keys.length) continue;
        if (block.title?.trim()) drawSectionTitle(block.title.trim());
        for (const key of keys) {
          if (key === "bezeichnung") continue;
          const def = fieldDefByKey(schema.fields, key);
          drawFieldRow(def?.label ?? key, formatExportFieldValue(def, meta, key), key === "locId");
        }
      } else if (block.kind === "unplaced") {
        const keys = filterExportFieldKeys(schema, meta, block.fieldKeys, omitEmpty);
        if (!keys.length) continue;
        drawSectionTitle("Nicht platziert");
        for (const key of keys) {
          const def = fieldDefByKey(schema.fields, key);
          drawFieldRow(def?.label ?? key, formatExportFieldValue(def, meta, key), key === "locId");
        }
      } else if (block.kind === "files") {
        const images = meta.files.filter((f) => isImagePath(f.path));
        const pdfs = meta.files.filter((f) => isPdfPath(f.path));
        if (!images.length && !pdfs.length) continue;

        const sectionFallback =
          images.length && pdfs.length ? "Dateien" : images.length ? "Bilder" : "PDF-Anlagen";
        if (block.title?.trim()) drawSectionTitle(block.title.trim());
        else if (images.length || pdfs.length) drawSectionTitle(sectionFallback);

        const cols = (block.colSpan ?? 12) >= 8 ? 3 : 2;
        const gap = 3;
        const cellW = (CONTENT_W - gap * (cols - 1)) / cols;
        const maxCellH = 52;
        let col = 0;
        let rowY = y;
        let rowMaxH = 0;

        for (const ref of images) {
          let payload: ImagePayload | null = null;
          try {
            payload = await loadImagePayload(scan, ref.path);
          } catch {
            payload = null;
          }
          if (!payload) continue;

          const scale = Math.min(cellW / payload.w, maxCellH / payload.h, 1);
          const drawW = payload.w * scale;
          const drawH = payload.h * scale;
          if (col === 0) {
            ensureSpace(maxCellH + 14);
            rowY = y;
            rowMaxH = 0;
          }

          const x = MARGIN + col * (cellW + gap) + (cellW - drawW) / 2;
          const imgY = rowY + 2;
          doc.addImage(payload.dataUrl, payload.format, x, imgY, drawW, drawH);

          setMuted();
          doc.setFontSize(6.5);
          const caption = ref.path.split("/").pop() ?? ref.path;
          doc.text(caption.slice(0, 28), MARGIN + col * (cellW + gap), rowY + drawH + 6, {
            maxWidth: cellW,
          });
          setInk();

          rowMaxH = Math.max(rowMaxH, drawH + 8);
          col += 1;
          if (col >= cols) {
            y = rowY + rowMaxH + 4;
            col = 0;
            rowMaxH = 0;
          }
        }
        if (col > 0) y = rowY + rowMaxH + 4;
        y += 2;

        if (includeAttachedPdfs && pdfs.length) {
          for (const ref of pdfs) {
            const file = await readFileAtPath(scan.handle, ref.path);
            if (!file) continue;
            attachedPdfBytes.push(new Uint8Array(await file.arrayBuffer()));
          }
          const pdfNames = pdfs
            .map((ref) => ref.path.split("/").pop() ?? ref.path)
            .filter((name) => name.length > 0);
          if (pdfNames.length) {
            ensureSpace(8);
            setMuted();
            doc.setFont("helvetica", "normal");
            doc.setFontSize(8);
            doc.text(
              pdfNames.length === 1
                ? `Anlage: „${pdfNames[0]}“ folgt auf den nächsten Seiten.`
                : `Anlagen (${pdfNames.length} PDFs) folgen auf den nächsten Seiten.`,
              MARGIN,
              y + 2,
              { maxWidth: CONTENT_W },
            );
            setInk();
            y += 10;
          }
        }
      } else if (block.kind === "obsolete") {
        const obsolete = listObsoleteFields(meta, schema).filter(
          (e) => !isEmptyExportValue(formatObsoleteValue(e.value)),
        );
        if (!obsolete.length) continue;
        const sectionTitle = block.title?.trim() || "Felder außerhalb des Schemas";
        drawSectionTitle(sectionTitle);
        for (const entry of obsolete) {
          drawFieldRow(entry.key, formatObsoleteValue(entry.value));
        }
      }
    }

    if (includeAttachedPdfs && attachedPdfBytes.length) {
      pdfInserts.push({ afterPageIndex: pageNum - 1, bytes: attachedPdfBytes });
    }

    y += 4;
  }

  if (includeCover && datasets.length) {
    const LINK_COLOR: [number, number, number] = [37, 99, 235];
    const lineAdvance = 4.2;
    doc.setPage(1);
    let tocY = MARGIN + 76;
    doc.setFontSize(8);
    doc.setFont("helvetica", "bold");
    setAccent();
    doc.text("Inhalt", MARGIN, tocY);
    tocY += 5;
    doc.setFont("helvetica", "normal");

    let listed = 0;
    for (const s of datasets) {
      if (tocY > BODY_BOTTOM - 8) break;
      const target = sheetPageByLoc.get(s.meta.locId);
      if (!target) continue;
      const bez = s.meta.bezeichnung.trim() || "—";
      const line = `${displayLocId(s.meta.locId)}  ·  ${bez}  (${target})`;
      const parts = doc.splitTextToSize(line, CONTENT_W) as string[];
      for (const part of parts) {
        if (tocY > BODY_BOTTOM - 8) break;
        doc.setTextColor(...LINK_COLOR);
        doc.textWithLink(part, MARGIN, tocY, { pageNumber: target, maxWidth: CONTENT_W });
        tocY += lineAdvance;
      }
      tocY += 1.2;
      listed += 1;
    }
    setMuted();
    if (listed < datasets.length) {
      doc.text(`… und ${datasets.length - listed} weitere (ohne Verknüpfung)`, MARGIN, tocY);
    }
    setInk();
  }

  const jspdfBlob = doc.output("blob");
  if (!includeAttachedPdfs || !pdfInserts.length) return jspdfBlob;
  return mergeAttachedPdfPages(jspdfBlob, pdfInserts);
}

export function schemaPdfFilename(schema: DatasetSchemaDefinition): string {
  const date = new Date().toISOString().slice(0, 10);
  const slug = schema.id.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 32);
  return `r-base-${slug}-datenblaetter-${date}.pdf`;
}