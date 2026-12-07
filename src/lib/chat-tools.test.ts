import { describe, it, expect, vi, beforeEach } from "vitest";

const listMock = vi.fn();
const authUser = vi.fn(async (): Promise<{ data: { user: { id: string } | null } }> => ({
  data: { user: { id: "u1" } },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: authUser },
    storage: { from: () => ({ list: listMock }) },
  }),
}));

import { listWorkspaceFolders, listWorkspaceTemplates } from "./chat-tools";

describe("chat tools", () => {
  beforeEach(() => {
    listMock.mockReset();
    authUser.mockImplementation(async () => ({ data: { user: { id: "u1" } } }));
  });

  it("lists folders and templates from the documents bucket", async () => {
    listMock.mockImplementation(async (prefix: string) =>
      prefix === "u1/"
        ? { data: [
            { name: "Contoh Jaya", id: "a" },
            { name: "template", id: "b" },
            { name: ".placeholder", id: "c" },
          ] }
        : { data: [
            { name: "residential_change.docx", id: "d" },
            { name: ".placeholder", id: "e" },
          ] },
    );
    const folders = await listWorkspaceFolders();
    const templates = await listWorkspaceTemplates();
    expect(folders).toEqual([{ name: "Contoh Jaya", path: "Contoh Jaya" }]);
    expect(templates).toEqual([
      {
        name: "residential_change.docx",
        path: "template/residential_change.docx",
      },
    ]);
  });

  it("throws a friendly error when not signed in", async () => {
    authUser.mockImplementation(async () => ({ data: { user: null } }));
    await expect(listWorkspaceFolders()).rejects.toThrow(/sign in/i);
    await expect(listWorkspaceTemplates()).rejects.toThrow(/sign in/i);
  });
});
