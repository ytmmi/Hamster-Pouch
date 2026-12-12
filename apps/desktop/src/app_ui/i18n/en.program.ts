/** English · Program domain supplementary strings (drag-drop import & refresh). */
import type { DictZhCNProgram } from "./zh-CN.program";

export const enProgram: Record<keyof DictZhCNProgram, string> = {
  "program.drop.title": "Drop to import program",
  "program.drop.hint": "Folder will be inferred and registered with this .exe as main launch",
  "program.drop.emptyHint": "You can also drag .exe files from Explorer here to import programs",
  "program.drop.onlyExe": "Please drop .exe executable files",
  "program.drop.imported": "Imported program: {name}",
  "program.drop.importedWithSource": "Imported \"{name}\" (parent folder mounted as source)",
  "program.drop.importedMany": "Imported {count} programs",
  "program.drop.alreadyExists": "Program already exists: {name}",
  "program.drop.failed": "Failed to import program: {err}",
  "program.drop.unavailable": "Cannot read local file paths from drop in this environment",
  "program.preview.refreshIcons": "Refresh icons",
};
