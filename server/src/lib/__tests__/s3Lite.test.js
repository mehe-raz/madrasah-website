import { describe, it, expect } from "vitest";
import { signRequest, parseListResponse, sha256Hex, toAmzDate } from "../s3Lite";

// Worked examples from AWS's own SigV4 documentation ("Signature Calculations
// for the Authorization Header"): if these match, our signer matches S3.
const KEY = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", amzDate: "20130524T000000Z" };
const EMPTY = sha256Hex("");

describe("signRequest (AWS documented examples)", () => {
  it("GET object with Range header", () => {
    const r = signRequest({
      ...KEY, method: "GET", path: "/test.txt", payloadHash: EMPTY,
      headers: { host: "examplebucket.s3.amazonaws.com", range: "bytes=0-9", "x-amz-content-sha256": EMPTY, "x-amz-date": KEY.amzDate },
    });
    expect(r.signature).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });

  it("PUT object with body and special character in key", () => {
    const body = "Welcome to Amazon S3.";
    const r = signRequest({
      ...KEY, method: "PUT", path: "/test$file.text", payloadHash: sha256Hex(body),
      headers: {
        host: "examplebucket.s3.amazonaws.com", date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-date": KEY.amzDate,
        "x-amz-storage-class": "REDUCED_REDUNDANCY", "x-amz-content-sha256": sha256Hex(body),
      },
    });
    expect(r.signature).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("GET with a query string", () => {
    const r = signRequest({
      ...KEY, method: "GET", path: "/", query: { "max-keys": "2", prefix: "J" }, payloadHash: EMPTY,
      headers: { host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": EMPTY, "x-amz-date": KEY.amzDate },
    });
    expect(r.signature).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});

describe("helpers", () => {
  it("formats the x-amz-date stamp", () => {
    expect(toAmzDate(new Date("2026-12-12T09:05:07.123Z"))).toBe("20261212T090507Z");
  });

  it("parses a ListObjectsV2 response", () => {
    const xml = `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok&amp;1</NextContinuationToken>
      <Contents><Key>tenants/a/x.enc</Key><LastModified>2026-12-01T00:00:00.000Z</LastModified><Size>123</Size></Contents>
      <Contents><Key>tenants/a/y.enc</Key><LastModified>2026-12-02T00:00:00.000Z</LastModified><Size>456</Size></Contents></ListBucketResult>`;
    const out = parseListResponse(xml);
    expect(out.truncated).toBe(true);
    expect(out.nextToken).toBe("tok&1");
    expect(out.objects).toEqual([
      { key: "tenants/a/x.enc", size: 123, lastModified: "2026-12-01T00:00:00.000Z" },
      { key: "tenants/a/y.enc", size: 456, lastModified: "2026-12-02T00:00:00.000Z" },
    ]);
  });
});
