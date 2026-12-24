import {
  ConsoleEmailSender,
  EmailRefusedError,
  getEmailSender,
  ResendEmailSender,
} from "../lib/email.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";

/** Capture the request a sender makes by stubbing global fetch. */
function withStubbedFetch(
  respond: (req: Request) => Response,
): { calls: Request[]; restore: () => void } {
  const calls: Request[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req);
    return Promise.resolve(respond(req));
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}

Deno.test("ResendEmailSender posts to /emails with auth and JSON body", async () => {
  const stub = withStubbedFetch(() => new Response('{"id":"abc"}', { status: 200 }));
  try {
    const sender = new ResendEmailSender({
      apiKey: "re_test",
      from: "Familiekalender <noreply@updates.example.com>",
      baseUrl: "https://api.resend.com/",
    });
    await sender.send({
      to: "admin@example.com",
      subject: "Hello World",
      text: "plain",
      html: "<p>hi</p>",
      headers: { "List-Unsubscribe": "<https://example.com/u>" },
    });

    assertEquals(stub.calls.length, 1);
    const req = stub.calls[0];
    // Trailing slash on baseUrl is trimmed, not doubled.
    assertEquals(req.url, "https://api.resend.com/emails");
    assertEquals(req.method, "POST");
    assertEquals(req.headers.get("authorization"), "Bearer re_test");
    const body = await req.json();
    assertEquals(body.from, "Familiekalender <noreply@updates.example.com>");
    assertEquals(body.to, "admin@example.com");
    assertEquals(body.subject, "Hello World");
    assertEquals(body.text, "plain");
    assertEquals(body.html, "<p>hi</p>");
    assertEquals(body.headers["List-Unsubscribe"], "<https://example.com/u>");
  } finally {
    stub.restore();
  }
});

Deno.test("ResendEmailSender throws on a non-2xx response", async () => {
  const stub = withStubbedFetch(() => new Response("bad key", { status: 401 }));
  try {
    const sender = new ResendEmailSender({ apiKey: "re_test", from: "x@updates.example.com" });
    await assertRejects(() => sender.send({ to: "a@b.com", subject: "s", text: "t" }));
  } finally {
    stub.restore();
  }
});

Deno.test("getEmailSender never returns Resend in DEV, even fully configured", () => {
  const saved = {
    ENVIRONMENT: Deno.env.get("ENVIRONMENT"),
    RESEND_API_KEY: Deno.env.get("RESEND_API_KEY"),
    RESEND_FROM: Deno.env.get("RESEND_FROM"),
  };
  try {
    Deno.env.set("RESEND_API_KEY", "re_test");
    Deno.env.set("RESEND_FROM", "x@updates.example.com");

    Deno.env.set("ENVIRONMENT", "DEV");
    assert(getEmailSender() instanceof ConsoleEmailSender);

    Deno.env.set("ENVIRONMENT", "PROD");
    assert(getEmailSender() instanceof ResendEmailSender);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});

Deno.test("ResendEmailSender omits html when not provided", async () => {
  const stub = withStubbedFetch(() => new Response("{}", { status: 200 }));
  try {
    const sender = new ResendEmailSender({ apiKey: "re_test", from: "x@updates.example.com" });
    await sender.send({ to: "a@b.com", subject: "s", text: "t" });
    const body = await stub.calls[0].json();
    assertEquals("html" in body, false);
    assertStringIncludes(stub.calls[0].url, "api.resend.com/emails");
  } finally {
    stub.restore();
  }
});

const sender = new ResendEmailSender({ apiKey: "re_test", from: "x@updates.example.com" });
const mail = { to: "astrid@example.com", subject: "s", text: "t", idempotencyKey: "issue/1" };

Deno.test("Resend gets the idempotency key as a header", async () => {
  const stub = withStubbedFetch(() => new Response("{}", { status: 200 }));
  try {
    await sender.send(mail);
    assertEquals(stub.calls[0].headers.get("idempotency-key"), "issue/1");
  } finally {
    stub.restore();
  }
});

Deno.test("a rate-limited mail waits and tries again", async () => {
  let tries = 0;
  const stub = withStubbedFetch(() =>
    ++tries < 3
      ? new Response("slow down", { status: 429, headers: { "retry-after": "0" } })
      : new Response("{}", { status: 200 })
  );
  try {
    await sender.send(mail);
    assertEquals(stub.calls.length, 3);
  } finally {
    stub.restore();
  }
});

Deno.test("only a clear no from Resend counts as refused", async () => {
  // 409 means an earlier request used the key, and that one may have been accepted.
  for (const [status, refused] of [[401, true], [422, true], [409, false], [500, false]] as const) {
    const stub = withStubbedFetch(() => new Response("no", { status }));
    try {
      const error = await sender.send(mail).then(() => null, (error) => error);
      assert(error instanceof Error, `${status} must throw`);
      assertEquals(error instanceof EmailRefusedError, refused, `wrong verdict on ${status}`);
    } finally {
      stub.restore();
    }
  }
});
