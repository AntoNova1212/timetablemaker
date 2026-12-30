import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';
import type { MasterPlacement, TimetableInput } from '../types/timetable';
import {
  buildMasterGridDocDef,
  buildTeachersDocDef,
  type PdfColorMode,
  type PdfExportOptions,
} from './pdfDocBuilder';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const vfs = (pdfFonts as any).pdfMake?.vfs ?? (pdfFonts as any).vfs;
if (vfs) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (pdfMake as any).vfs = vfs;
}

export type { PdfColorMode, PdfExportOptions };
export { buildMasterGridDocDef, buildTeachersDocDef };

/**
 * Exports one or all shifts as Light-Mode Master Grid PDF (Landscape A4).
 * Stretches to fill full page width & height and balances classes evenly across pages.
 */
export function exportMasterGridPdf(
  input: TimetableInput,
  placements: MasterPlacement[],
  shiftIds: string[],
  opts: PdfExportOptions,
): void {
  const docDef = buildMasterGridDocDef(input, placements, shiftIds, opts);
  const safeName = (input.schoolName || 'slotify').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  pdfMake.createPdf(docDef).download(`${safeName}_master_grid.pdf`);
}

/**
 * Exports one or all teachers as a full-page Light-Mode Teacher-Wise PDF (Landscape A4).
 */
export function exportTeachersPdf(
  input: TimetableInput,
  placements: MasterPlacement[],
  teacherIds: string[],
  opts: PdfExportOptions,
): void {
  const docDef = buildTeachersDocDef(input, placements, teacherIds, opts);
  const safeName = (input.schoolName || 'slotify').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  pdfMake.createPdf(docDef).download(`${safeName}_teachers.pdf`);
}
