import { describe, it, expect } from "vitest";
import { validateCreateProposal } from "./chat-create";

describe("validateCreateProposal", () => {
  const base = {
    templatePath: "template/residential_change.docx",
    folderPath: "Contoh Jaya",
    docName: "Residential Change — Dec 2026",
    fieldValues: { new_address: { value: "112 Seri Austin", alias: "New Address" } },
    unresolved: [],
  };

  it("accepts a valid proposal", () => {
    expect(validateCreateProposal(base)).toEqual({ ok: true });
  });

  it("rejects a templatePath outside template/", () => {
    expect(
      validateCreateProposal({ ...base, templatePath: "Contoh Jaya/x.docx" }).ok,
    ).toBe(false);
  });

  it("rejects a non-docx templatePath", () => {
    expect(
      validateCreateProposal({ ...base, templatePath: "template/x.pdf" }).ok,
    ).toBe(false);
  });

  it("rejects docName with a slash or empty", () => {
    expect(validateCreateProposal({ ...base, docName: "a/b" }).ok).toBe(false);
    expect(validateCreateProposal({ ...base, docName: "  " }).ok).toBe(false);
  });

  it("rejects folderPath traversal", () => {
    expect(validateCreateProposal({ ...base, folderPath: "../etc" }).ok).toBe(false);
  });

  it("rejects field values exceeding 300 chars", () => {
    expect(
      validateCreateProposal({ ...base, fieldValues: { new_address: { value: "x".repeat(301) } } }).ok,
    ).toBe(false);
  });
});
