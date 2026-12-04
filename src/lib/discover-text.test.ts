import { describe, expect, it } from "vitest";
import { htmlToDiscoveryText } from "./discover-text";

describe("htmlToDiscoveryText", () => {
  it("renders one line per table row with cells joined by ' | '", () => {
    const html = `<table><tr><td>Company Name</td><td>ACME PTE LTD</td></tr><tr><td>Registration No.</td><td>202501026104</td></tr></table>`;
    expect(htmlToDiscoveryText(html)).toBe(
      "Company Name | ACME PTE LTD\nRegistration No. | 202501026104",
    );
  });

  it("keeps paragraphs as their own lines and collapses inline tags", () => {
    const html = `<p><strong>Directors</strong></p><p>John Doe</p>`;
    expect(htmlToDiscoveryText(html)).toBe("Directors\nJohn Doe");
  });

  it("decodes HTML entities back to characters", () => {
    const html = `<p>ACME &amp; CO &lt;LTD&gt;</p>`;
    expect(htmlToDiscoveryText(html)).toBe("ACME & CO <LTD>");
  });

  it("skips empty rows and whitespace-only cells", () => {
    const html = `<table><tr><td></td><td> </td></tr><tr><td>GST No.</td><td>M1234567</td></tr></table>`;
    expect(htmlToDiscoveryText(html)).toBe("GST No. | M1234567");
  });

  it("decodes nbsp and numeric entities to real characters", () => {
    const html = `<p>ACME&nbsp;CO &#8211; Branch</p>`;
    expect(htmlToDiscoveryText(html)).toBe("ACME\u00a0CO – Branch");
  });
});
