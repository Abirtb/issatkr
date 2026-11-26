// Features that can be switched off per installation (read at run time, so a
// change in .env.production only needs a restart).

// Teachers' timetable PDF import: off in production for now, on elsewhere.
// TIMETABLE_PDF_IMPORT=on (or off) overrides the default.
export function timetablePdfImportEnabled() {
  const setting = process.env.TIMETABLE_PDF_IMPORT?.trim().toLowerCase();
  if (setting === "on") return true;
  if (setting === "off") return false;
  return process.env.NODE_ENV !== "production";
}
