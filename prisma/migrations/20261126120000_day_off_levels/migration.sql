-- CreateTable
CREATE TABLE "_DayOffLevels" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,
    CONSTRAINT "_DayOffLevels_A_fkey" FOREIGN KEY ("A") REFERENCES "AcademicLevel" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "_DayOffLevels_B_fkey" FOREIGN KEY ("B") REFERENCES "DayOff" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "_DayOffLevels_AB_unique" ON "_DayOffLevels"("A", "B");

-- CreateIndex
CREATE INDEX "_DayOffLevels_B_index" ON "_DayOffLevels"("B");

