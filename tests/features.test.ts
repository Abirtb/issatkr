import assert from "node:assert/strict";
import test from "node:test";
import { timetablePdfImportEnabled } from "../src/lib/features";

function withEnv(env: Record<string, string | undefined>, run: () => void) {
  const saved = { NODE_ENV: process.env.NODE_ENV, TIMETABLE_PDF_IMPORT: process.env.TIMETABLE_PDF_IMPORT };
  const target = process.env as Record<string, string | undefined>;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete target[key];
      else target[key] = value;
    }
  }
}

test("timetable PDF import: off in production unless switched on", () => {
  withEnv({ NODE_ENV: "production", TIMETABLE_PDF_IMPORT: undefined }, () => assert.equal(timetablePdfImportEnabled(), false));
  withEnv({ NODE_ENV: "production", TIMETABLE_PDF_IMPORT: "on" }, () => assert.equal(timetablePdfImportEnabled(), true));
  withEnv({ NODE_ENV: "production", TIMETABLE_PDF_IMPORT: " ON " }, () => assert.equal(timetablePdfImportEnabled(), true));
  withEnv({ NODE_ENV: "development", TIMETABLE_PDF_IMPORT: undefined }, () => assert.equal(timetablePdfImportEnabled(), true));
  withEnv({ NODE_ENV: "development", TIMETABLE_PDF_IMPORT: "off" }, () => assert.equal(timetablePdfImportEnabled(), false));
});
