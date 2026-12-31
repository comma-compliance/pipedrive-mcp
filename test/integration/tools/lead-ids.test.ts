import { describe, it, expect, beforeAll, afterEach } from "vitest";
import nock from "nock";
import { setupTestContext, callTool, BASE_URL } from "../../helpers/setup.js";
import { createHttpClient } from "../../../src/pipedrive/http-client.js";
import type { Config } from "../../../src/config.js";

const LEAD_ID = "7d3f1c52-90ab-4e6d-8c21-5b0f6a7e8d94";

// Values that are not a lead UUID. Each one must be refused before any
// request is made, because the lead ID becomes part of the request path.
const NOT_LEAD_IDS = ["", "42", "abc/def", "../deals/9", "%2e%2e", `${LEAD_ID}/x`, `${LEAD_ID}?a=b`];

beforeAll(async () => {
  await setupTestContext();
});

afterEach(() => {
  nock.cleanAll();
});

// Answers every request to the API and counts them.
function countRequests(): () => number {
  let seen = 0;
  for (const method of ["GET", "PATCH", "DELETE"]) {
    nock(BASE_URL)
      .persist()
      .intercept(/.*/, method)
      .query(true)
      .reply(200, () => {
        seen++;
        return { success: true, data: { id: LEAD_ID, title: "Example" } };
      });
  }
  return () => seen;
}

describe("lead_id", () => {
  const calls: Array<[string, Record<string, unknown>]> = [
    ["pipedrive_leads_get", {}],
    ["pipedrive_leads_update", { title: "New title" }],
    ["pipedrive_leads_delete", { confirm: "DELETE" }],
  ];

  for (const [tool, args] of calls) {
    it(`${tool} accepts a UUID`, async () => {
      const seen = countRequests();
      const { result } = await callTool(tool, { ...args, lead_id: LEAD_ID });
      expect(result.isError).toBeFalsy();
      expect(seen()).toBe(1);
    });

    it.each(NOT_LEAD_IDS)(`${tool} refuses %j without a request`, async (lead_id) => {
      const seen = countRequests();
      const { result } = await callTool(tool, { ...args, lead_id });
      expect(result.isError).toBe(true);
      expect(seen()).toBe(0);
    });
  }
});

describe("HTTP client", () => {
  const client = createHttpClient({ apiToken: "test-token", requestTimeoutMs: 1000 } as Config);

  it.each(["/v1/leads/../deals/9", "/v1/leads/../../deals/9", "/v1/leads/%2e%2e/deals", "/v1/leads/a?b=c", "/v1/leads/a#b", "/v1/leads\\a"])(
    "refuses the path %j",
    async (path) => {
      const seen = countRequests();
      await expect(client.request({ method: "GET", url: `${BASE_URL}${path}` })).rejects.toThrow("Refused request path");
      expect(seen()).toBe(0);
    },
  );
});

describe("pipedrive_files_upload", () => {
  it("keeps file name and type inside their own part", async () => {
    let sent = "";
    nock(BASE_URL)
      .post("/v1/files", (body: string) => {
        sent = String(body);
        return true;
      })
      .query(true)
      .reply(200, { success: true, data: { id: 7, name: "note.txt" } });

    const { result } = await callTool("pipedrive_files_upload", {
      file_name: 'a"\r\nX-Extra: 1\r\n.txt',
      mime_type: "text/plain\r\nX-Extra: 2",
      content_base64: Buffer.from("hello").toString("base64"),
      deal_id: 5,
    });

    expect(result.isError).toBeFalsy();
    expect(sent).toContain("hello");
    expect(sent).toMatch(/name="deal_id"\r\n\r\n5\r\n/);
    expect(sent).not.toMatch(/^X-Extra/m);
  });
});
