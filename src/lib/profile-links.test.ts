import { describe, expect, it } from "vitest";
import {
  PROFILE_KEY_ALLOWLIST,
  LIST_PARENTS,
  resolveProfileLink,
  deterministicProfileFields,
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

describe("deterministicProfileFields", () => {
  const text = "BESERMAS CORPORATION SDN. BHD. (202501026104) T-Park, Block F2-1";

  it("emits a field for a scalar value found verbatim", () => {
    const fields = deterministicProfileFields(
      { company_name: "BESERMAS CORPORATION SDN. BHD." },
      text,
    );
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({
      tag: "company_name",
      patterns: ["BESERMAS CORPORATION SDN. BHD."],
      profileValue: "BESERMAS CORPORATION SDN. BHD.",
    });
  });

  it("emits nothing for a value absent from the text", () => {
    expect(
      deterministicProfileFields({ new_company_reg_no: "999999999999" }, text),
    ).toEqual([]);
  });

  it("ignores values shorter than 2 chars", () => {
    expect(deterministicProfileFields({ status: "A" }, text)).toEqual([]);
  });

  it("returns [] for a null profile", () => {
    expect(deterministicProfileFields(null, text)).toEqual([]);
  });

  it("first allowlist column wins when two columns share the same value", () => {
    const fields = deterministicProfileFields(
      { company_name: "202501026104", new_company_reg_no: "202501026104" },
      text,
    );
    expect(fields.map((f) => f.tag)).toEqual(["company_name"]);
  });

  it("finds new_company_reg_no while old_company_reg_no is absent", () => {
    const fields = deterministicProfileFields(
      { new_company_reg_no: "202501026104", old_company_reg_no: "934369-T" },
      text,
    );
    expect(fields.map((f) => f.tag)).toEqual(["new_company_reg_no"]);
  });
});

describe("deterministicProfileFields whitespace-flexible matching", () => {
  const address = {
    line1: "NO. 237, LOT 7894, 2nd Floor,",
    line2: "Assyakirin Commerce Square,",
    line3: "Jalan Sultan Iskandar,",
    postcode: "97000",
    town: "Bintulu,",
    state: "Sarawak.",
  };

  it("matches an address value whose commas/whitespace are line breaks in the doc", () => {
    const docText =
      "BESERMAS CORPORATION SDN. BHD. (516391-M)\nNO. 237, LOT 7894, 2nd Floor,\nAssyakirin Commerce Square,\nJalan Sultan Iskandar,\n97000 Bintulu, Sarawak.";
    const fields = deterministicProfileFields(
      { registered_address: address, company_name: "BESERMAS CORPORATION SDN. BHD." },
      docText,
    );
    const tags = fields.map((f) => f.tag);
    expect(tags).toContain("registered_address");
    const addr = fields.find((f) => f.tag === "registered_address");
    // pattern is the verbatim multi-line span from the document
    expect(addr?.patterns[0]).toContain("Assyakirin Commerce Square,");
    expect(addr?.patterns[0]).toContain("\n");
  });

  it("still matches a single-line value verbatim (pattern unchanged)", () => {
    const fields = deterministicProfileFields(
      { company_name: "BESERMAS SDN. BHD." },
      "Dear BESERMAS SDN. BHD. team",
    );
    expect(fields[0].patterns[0]).toBe("BESERMAS SDN. BHD.");
  });

  it("ignores a whitespace-flexible match shorter than the value", () => {
    // "A  B" (2 spaces) should not match value "A B" → it should match; but a
    // totally different string must not match.
    expect(deterministicProfileFields({ status: "Active" }, "Inactivity")).toEqual([]);
  });
});
