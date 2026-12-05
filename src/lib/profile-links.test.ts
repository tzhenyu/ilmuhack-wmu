import { describe, expect, it } from "vitest";
import {
  PROFILE_KEY_ALLOWLIST,
  LIST_PARENTS,
  resolveProfileLink,
  serializeProfileForPrompt,
} from "./profile-links";

const OFFICER = {
  name: "Ting Hie Ping",
  ic_no: "581212-13-5360",
  position: "Director",
  appointed_date: null,
  source: null,
};

describe("resolveProfileLink", () => {
  it("returns null for null profile", () => {
    expect(resolveProfileLink(null, "company_name", null)).toBeNull();
  });

  it("returns null for a key not in the schema", () => {
    expect(resolveProfileLink({}, "made_up_key", null)).toBeNull();
  });

  it("resolves a scalar key", () => {
    expect(
      resolveProfileLink({ company_name: "BESERMAS CORPORATION SDN. BHD." }, "company_name", null),
    ).toBe("BESERMAS CORPORATION SDN. BHD.");
  });

  it("returns null for the relevance gate key", () => {
    expect(resolveProfileLink({ is_profile_document: true }, "is_profile_document", null)).toBeNull();
  });

  it("returns null for a scalar fact whose value is null", () => {
    expect(resolveProfileLink({ gst_no: null }, "gst_no", null)).toBeNull();
  });

  it("flattens a jsonb object address to comma-joined subfields", () => {
    const profile = {
      registered_address: { line1: "T-Park", line2: "Block F2-1", postcode: "93600", state: "Sarawak" },
    };
    expect(resolveProfileLink(profile, "registered_address", null)).toBe(
      "T-Park, Block F2-1, 93600, Sarawak",
    );
  });

  it("resolves officers.name by name hint case-insensitively", () => {
    expect(
      resolveProfileLink({ officers: [OFFICER] }, "officers.name", "ting hie ping"),
    ).toBe("Ting Hie Ping");
  });

  it("resolves officers.ic_no by name hint", () => {
    expect(resolveProfileLink({ officers: [OFFICER] }, "officers.ic_no", "Ting Hie Ping")).toBe(
      "581212-13-5360",
    );
  });

  it("returns null when the hint matches nobody", () => {
    expect(resolveProfileLink({ officers: [OFFICER] }, "officers.ic_no", "Ali Abu")).toBeNull();
  });

  it("resolves a single-entry list without a hint", () => {
    expect(resolveProfileLink({ shareholders: [{ name: "Siew Ling", id_no: null, shares: 1, source: null }] }, "shareholders.name", null)).toBe(
      "Siew Ling",
    );
  });

  it("returns null for a multi-entry list without a hint", () => {
    expect(
      resolveProfileLink(
        { officers: [OFFICER, { ...OFFICER, name: "Other Person" }] },
        "officers.name",
        null,
      ),
    ).toBeNull();
  });

  it("returns null for a parent.field whose parent is unknown", () => {
    expect(resolveProfileLink({}, "vehicles.name", "x")).toBeNull();
  });

  it("returns null for a parent.field whose field is not in the element schema", () => {
    expect(resolveProfileLink({ officers: [OFFICER] }, "officers.salary", "Ting Hie Ping")).toBeNull();
  });
});

describe("serializeProfileForPrompt", () => {
  it("renders scalars as key: value lines", () => {
    const text = serializeProfileForPrompt({ company_name: "ACME SDN BHD", status: null });
    expect(text).toContain("company_name: ACME SDN BHD");
    expect(text).toContain("status: null");
  });

  it("renders lists as JSON lines", () => {
    const text = serializeProfileForPrompt({ officers: [OFFICER] });
    expect(text).toContain("officers:");
    expect(text).toContain('"Ting Hie Ping"');
  });
});

describe("allowlists", () => {
  it("scalar allowlist excludes the gate key and list parents", () => {
    expect(PROFILE_KEY_ALLOWLIST).not.toContain("is_profile_document");
    for (const p of LIST_PARENTS) expect(PROFILE_KEY_ALLOWLIST).not.toContain(p);
    expect(PROFILE_KEY_ALLOWLIST).toContain("company_name");
    expect(LIST_PARENTS).toContain("officers");
  });
});
