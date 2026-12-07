import { z } from "zod";

const fact = <T extends z.ZodTypeAny>(schema: T) =>
  z.object({ value: schema.nullable(), source: z.string().nullable() });

/**
 * The company-profile extraction schema: the closed set of facts the
 * LLM extracts into company_profiles. Shared by the extraction route
 * (prompt + merge) and template-field profile-linking (allowlist +
 * element-shape validation).
 */
export const extractionSchema = z.object({
  // Relevance gate: true only when the document actually states company
  // profile facts (e.g. an SSM company profile, annual return, profile sheet).
  // Everything else (contracts, letters, receipts…) is noise — skip it.
  is_profile_document: z
    .boolean()
    .describe(
      "True only if the document is ABOUT the company itself (any SSM/registry filing, certificate, notice, extract, profile sheet) — even if it states only one or two facts. Contracts, letters, invoices and unrelated documents are noise: set false and leave everything else null/empty.",
    ),
  company_name: fact(
    z
      .string()
      .describe(
        "Current full registered company name as printed on the document, verbatim (no abbreviations added).",
      ),
  ),
  former_name: fact(
    z
      .string()
      .describe(
        "The company's previous/former name ONLY if the document itself mentions a name change — not a name that merely appears in passing.",
      ),
  ),
  name_change_date: fact(
    z
      .string()
      .describe("The date the name change took effect, converted to YYYY-MM-DD. Null if not stated."),
  ),
  old_company_reg_no: fact(
    z
      .string()
      .describe(
        "The company's OLD/previous registration number (e.g. the bracketed 934369-T in \"201101006232(934369-T)\"). Only if the document distinguishes it from the current one.",
      ),
  ),
  new_company_reg_no: fact(
    z
      .string()
      .describe(
        "The company's CURRENT registration number — in SSM printouts the bracketed suffix after the number is the OLD one, not part of it (\"201101006232(934369-T)\" means current 201101006232, old 934369-T); also do not include any other company's number printed here.",
      ),
  ),
  incorporation_date: fact(
    z
      .string()
      .describe(
        "The date the company was incorporated/registered, converted to YYYY-MM-DD. Not the annual return date or any other date.",
      ),
  ),
  company_type: fact(
    z
      .string()
      .describe(
        'Legal entity type as stated, e.g. "Private Company Limited by Shares", "Sdn. Bhd.". Do not infer from the name suffix alone.',
      ),
  ),
  status: fact(
    z
      .string()
      .describe(
        'The company\'s registration status as stated, e.g. "Active", "Struck Off", "Wound Up". Copy the printed status verbatim.',
      ),
  ),
  registered_address: fact(
    z
      .array(z.string())
      .describe(
        "The REGISTERED office address (the one registered with the registrar) as an array of LINES, e.g. [\"NO. 21 TAMAN CONTOH JAYA\", \"JALAN CONTOH 5\", \"97000 BINTULU, SARAWAK.\"]. One string per printed line when the document lays it out multi-line. If the document prints it as ONE run-on line, still split it into 2-4 LOGICAL lines: building/unit, street/lot, postcode + town + state. Not the business/operating address, not an auditor's or officer's address.",
      ),
  ),
  business_address: fact(
    z
      .array(z.string())
      .describe(
        "The principal/BUSINESS (operating) address as an array of LINES, same splitting rules as registered_address (per printed line, or 2-4 logical lines when the document prints one run-on line). Only when the document distinguishes it from the registered address; otherwise null.",
      ),
  ),
  place_of_incorporation: fact(
    z
      .string()
      .describe(
        "Country/place where the company was incorporated (e.g. Malaysia). Null for local documents that don't state it.",
      ),
  ),
  issued_capital_cash: fact(
    z
      .number()
      .describe(
        "Issued capital paid in CASH as a plain number, no currency symbols or commas. From annual returns / capital statements only.",
      ),
  ),
  issued_capital_non_cash: fact(
    z
      .number()
      .describe(
        "Issued capital paid other than in cash as a plain number. Null unless the document shows a non-cash component separately.",
      ),
  ),
  gst_no: fact(
    z
      .string()
      .describe(
        'GST / tax registration number as printed. If the field shows "NIL" or "-", return null — never the literal string "NIL".',
      ),
  ),
  date_of_annual_return: fact(
    z
      .string()
      .describe(
        "The date the ANNUAL RETURN was made/lodged, converted to YYYY-MM-DD. Only annual returns state this; null on every other document type.",
      ),
  ),
  shares_fully_paid: fact(
    z
      .number()
      .describe(
        "Number of shares issued as fully paid (annual return Section B) as a plain number. Not the total capital amount.",
      ),
  ),
  business_nature: z
    .array(
      z.object({
        no: z.string().nullable().describe("Activity code/number (e.g. MSIC code), null if none."),
        description: z
          .string()
          .nullable()
          .describe(
            "The business activity description verbatim, null if the row has none. Never copy field names or descriptions from the extraction instructions into this list.",
          ),
        source: z.string().nullable(),
      }),
    )
    .describe(
      "The list of stated business activities found in a 'nature of business' / 'business activities' section — one entry per activity, each with its own MSIC code if shown. Empty if the document has no such section. Do NOT put field names or descriptions from the extraction instructions here, do NOT put section headings or table headers here, and do NOT use the source field for reasoning.",
    ),
  officers: z
    .array(
      z.object({
        name: z
          .string()
          .nullable()
          .describe(
            "Full name of the officer (director, secretary, manager) verbatim, null if the row has no name. Skip rows whose name is NONE or blank — they mean no officer is stated.",
          ),
        ic_no: z
          .string()
          .nullable()
          .describe("NRIC/IC or passport number of THIS officer. Never put an auditor's or another party's ID here."),
        position: z.string().nullable().describe('Post held, e.g. "Director", "Company Secretary".'),
        appointed_date: z
          .string()
          .nullable()
          .describe("Date this officer was appointed, converted to YYYY-MM-DD, null if not stated."),
        source: z.string().nullable(),
      }),
    )
    .describe(
      "Directors, company secretaries and other officers stated on the document — one entry per person. Auditors are NOT officers; put audit firms in auditors.",
    ),
  shareholders: z
    .array(
      z.object({
        name: z
          .string()
          .nullable()
          .describe(
            "Shareholder's full name verbatim, null if the row has no name. Skip rows whose name is NONE or blank — they mean no shareholder is stated.",
          ),
        id_no: z.string().nullable().describe("NRIC/IC or company registration number of THIS shareholder."),
        shares: z
          .number()
          .nullable()
          .describe("Number of shares held by THIS shareholder as a plain number (no commas). Not the total."),
        source: z.string().nullable(),
      }),
    )
    .describe(
      "Persons or corporate entities holding shares per the document's shareholding table — one entry per holder, matching each name to its own row.",
    ),
  auditors: z
    .array(
      z.object({
        firm_no: z.string().nullable().describe("Audit firm's registration number, null if not stated."),
        name: z
          .string()
          .nullable()
          .describe(
            "Audit firm's name verbatim, null if the row has no name. Skip rows whose name is NONE or blank — they mean no auditor is stated.",
          ),
        address: z.string().nullable().describe("Audit firm's address, null if not stated."),
        source: z.string().nullable(),
      }),
    )
    .describe(
      "Audit firm(s) for the current financial year (annual return Section D) — one entry per firm. Never also list them in officers. A document without an auditors section (e.g. a Section 14 application for registration) must return an EMPTY auditors array: the lodger, the prescribed body that lodged the filing, and persons named only in a declaration are NOT auditors.",
    ),
  // BO annexure of an annual return: legal owner == BO when the natural
  // person holds shares directly.
  beneficial_owners: z
    .array(
      z.object({
        name: z
          .string()
          .nullable()
          .describe(
            "Beneficial owner's full name verbatim, null if the row has no name. Skip rows whose name is NONE or blank — they mean no beneficial owner is stated.",
          ),
        nric: z.string().nullable().describe("NRIC/IC or passport number of THIS beneficial owner."),
        nationality: z.string().nullable().describe("Nationality as stated."),
        dob: z.string().nullable().describe("Date of birth, converted to YYYY-MM-DD."),
        address: z.string().nullable().describe("Beneficial owner's residential address."),
        position: z.string().nullable().describe("Position in the company, if stated."),
        ownership_pct: z
          .number()
          .nullable()
          .describe("Ownership percentage as a plain number (25 not 0.25, no % sign)."),
        type: z.string().nullable().describe("Type of ownership/interest as stated."),
        criteria: z
          .string()
          .nullable()
          .describe('BO criteria letters exactly as given, e.g. "A & B". Null for "NIL".'),
        date_became_bo: z
          .string()
          .nullable()
          .describe("Date this person became a beneficial owner, converted to YYYY-MM-DD."),
        source: z.string().nullable(),
      }),
    )
    .describe(
      "Beneficial owners from the beneficial-ownership annexure of an annual return — one entry per BO row. Do not copy officers or shareholders into this list unless the document names them as BOs.",
    ),
});

export type Extraction = z.infer<typeof extractionSchema>;
