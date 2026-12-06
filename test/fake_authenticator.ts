/**
 * A software passkey for tests: produces the JSON that @simplewebauthn/browser
 * posts after `startRegistration()` / `startAuthentication()`, signed with a
 * real key, so sign-in is exercised end to end without a browser.
 */

import { isoBase64URL } from "@simplewebauthn/server/helpers";

const encodeBase64Url = (bytes: Uint8Array<ArrayBuffer>) => isoBase64URL.fromBuffer(bytes);
const decodeBase64Url = (text: string) => isoBase64URL.toBuffer(text);

type Bytes = Uint8Array<ArrayBuffer>;
type Algorithm = "ES256" | "RS256";

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function sha256(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

// --- Minimal CBOR encoder (ints, bytes, text, maps) ---------------------------

function head(major: number, value: number): Bytes {
  const m = major << 5;
  if (value < 24) return new Uint8Array([m | value]);
  if (value < 0x100) return new Uint8Array([m | 24, value]);
  return new Uint8Array([m | 25, value >> 8, value & 0xff]);
}

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function cbor(value: Cbor): Bytes {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const text = encoder.encode(value);
    return concat(head(3, text.length), text);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  return concat(head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]));
}

/** WebCrypto's raw `r || s` → the ASN.1 DER an authenticator emits. */
function ecdsaRawToDer(raw: Bytes): Bytes {
  const integer = (bytes: Uint8Array): Bytes => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    let body = bytes.subarray(start);
    if (body[0] & 0x80) body = concat(new Uint8Array([0]), body);
    return concat(new Uint8Array([0x02, body.length]), body);
  };
  const r = integer(raw.subarray(0, 32));
  const s = integer(raw.subarray(32));
  return concat(new Uint8Array([0x30, r.length + s.length]), r, s);
}

export interface CeremonyContext {
  challenge: string;
  origin: string;
  rpId: string;
}

export class FakeAuthenticator {
  /** Credential ID, base64url. */
  readonly id: string;
  #algorithm: Algorithm;
  #keys: CryptoKeyPair;

  private constructor(id: string, algorithm: Algorithm, keys: CryptoKeyPair) {
    this.id = id;
    this.#algorithm = algorithm;
    this.#keys = keys;
  }

  static async create(algorithm: Algorithm = "ES256"): Promise<FakeAuthenticator> {
    const keys = algorithm === "ES256"
      ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])
      : await crypto.subtle.generateKey(
        {
          name: "RSASSA-PKCS1-v1_5",
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: "SHA-256",
        },
        true,
        ["sign"],
      );
    const id = encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    return new FakeAuthenticator(id, algorithm, keys);
  }

  async #coseKey(): Promise<Bytes> {
    const jwk = await crypto.subtle.exportKey("jwk", this.#keys.publicKey);
    const part = (name: "x" | "y" | "n" | "e") => decodeBase64Url(jwk[name]!);
    return this.#algorithm === "ES256"
      ? cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, part("x")], [-3, part("y")]]))
      : cbor(new Map<Cbor, Cbor>([[1, 3], [3, -257], [-1, part("n")], [-2, part("e")]]));
  }

  #clientData(type: string, context: CeremonyContext): Bytes {
    return encoder.encode(JSON.stringify({
      type,
      challenge: context.challenge,
      origin: context.origin,
      crossOrigin: false,
    }));
  }

  /** What `startRegistration()` resolves to after creating a passkey. */
  async register(context: CeremonyContext) {
    const id = decodeBase64Url(this.id);
    const authData = concat(
      await sha256(encoder.encode(context.rpId)),
      new Uint8Array([0x45]), // user present + verified, attested credential data
      new Uint8Array(4), // signCount
      new Uint8Array(16), // aaguid
      new Uint8Array([id.length >> 8, id.length & 0xff]),
      id,
      await this.#coseKey(),
    );
    const attestationObject = cbor(
      new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]),
    );
    return this.#credential({
      clientDataJSON: encodeBase64Url(this.#clientData("webauthn.create", context)),
      attestationObject: encodeBase64Url(attestationObject),
      transports: ["internal", "hybrid"],
    });
  }

  /** What `startAuthentication()` resolves to after a passkey prompt. */
  async assert(context: CeremonyContext) {
    const clientDataJSON = this.#clientData("webauthn.get", context);
    const authenticatorData = concat(
      await sha256(encoder.encode(context.rpId)),
      new Uint8Array([0x05]), // user present + verified
      new Uint8Array(4),
    );
    const signed = concat(authenticatorData, await sha256(clientDataJSON));
    const signature = this.#algorithm === "ES256"
      ? ecdsaRawToDer(
        new Uint8Array(
          await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            this.#keys.privateKey,
            signed,
          ),
        ),
      )
      : new Uint8Array(
        await crypto.subtle.sign("RSASSA-PKCS1-v1_5", this.#keys.privateKey, signed),
      );
    return this.#credential({
      clientDataJSON: encodeBase64Url(clientDataJSON),
      authenticatorData: encodeBase64Url(authenticatorData),
      signature: encodeBase64Url(signature),
    });
  }

  #credential<T>(response: T) {
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      clientExtensionResults: {},
      response,
    };
  }
}
