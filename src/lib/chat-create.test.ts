import { describe, it, expect } from "vitest";
import { validateCreateProposal, parseProposal } from "./chat-create";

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

describe("parseProposal", () => {
  const BLOCK = `Some intro text.
<<<PROPOSAL
{"templatePath":"template/r.docx","folderPath":"Contoh Jaya","docName":"D","fieldValues":{"a":{"value":"x","alias":"A"}},"unresolved":[]}
>>>PROPOSAL`;

  it("extracts the proposal JSON and strips it from the text", () => {
    const { text, proposal } = parseProposal(BLOCK)!;
    expect(text).toBe("Some intro text.");
    expect(proposal).toMatchObject({ templatePath: "template/r.docx", folderPath: "Contoh Jaya" });
  });

  it("returns null when there is no proposal block", () => {
    expect(parseProposal("just chat")).toBeNull();
    expect(parseProposal("<<<PROPOSAL not closed")).toBeNull();
  });

  it("tolerates the marker block missing a closing marker", () => {
    const { text, proposal } = parseProposal(`Hi
<<<PROPOSAL
{"templatePath":"template/r.docx","folderPath":"F","docName":"D","fieldValues":{},"unresolved":[]}`)!;
    expect(text).toBe("Hi");
    expect(proposal?.docName).toBe("D");
  });

  it("treats a repeated <<<PROPOSAL as the closing marker", () => {
    const { text, proposal } = parseProposal(`Hi
<<<PROPOSAL
{"templatePath":"template/r.docx","folderPath":"F","docName":"D","fieldValues":{},"unresolved":[]}
<<<PROPOSAL`)!;
    expect(text).toBe("Hi");
    expect(proposal?.docName).toBe("D");
  });

  it("extracts the first block when text follows the close marker", () => {
    const { proposal } = parseProposal(`<<<PROPOSAL
{"templatePath":"template/r.docx","folderPath":"F","docName":"D","fieldValues":{},"unresolved":[]}
>>>PROPOSAL
Hope that helps!`)!;
    expect(proposal?.docName).toBe("D");
  });
});
