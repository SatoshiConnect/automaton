import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { getAutomatonDir } from "../identity/wallet.js";

const MANIFEST_FILENAME = "nsat-signer.enc";
const KEYCHAIN_ACCOUNT = "NSAT-AUTOMATON";
const KEYCHAIN_SERVICE = "NSAT_AUTOMATON_FILE_KEY";
const NSAT_SECRET_PATTERN = /^S[A-Z2-7]{55}$/;

export interface NsatSignerManifest {
  version: 1;
  kind: "nsat-keychain-encrypted";
  accountId: string;
  networkId: string;
  keychainAccount: string;
  keychainService: string;
  iv: string;
  authTag: string;
  ciphertext: string;
  createdAt: string;
}

function manifestPath(): string {
  return path.join(getAutomatonDir(), MANIFEST_FILENAME);
}

function runSecurity(args: string[], input?: string): string {
  const result = spawnSync("security", args, {
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || "security command failed").trim();
    throw new Error(`macOS Keychain operation failed: ${detail}`);
  }
  return String(result.stdout || "").trim();
}

function storeFileKey(fileKey: Buffer): void {
  // The value passed in argv is a random file-encryption key, never the
  // wallet secret. The wallet secret only enters the process through the
  // hidden macOS dialog and is written to disk as ciphertext.
  runSecurity([
    "add-generic-password",
    "-U",
    "-a",
    KEYCHAIN_ACCOUNT,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
    fileKey.toString("base64url"),
  ]);
}

function loadFileKey(): Buffer {
  const encoded = runSecurity([
    "find-generic-password",
    "-a",
    KEYCHAIN_ACCOUNT,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
  ]);
  const fileKey = Buffer.from(encoded, "base64url");
  if (fileKey.length !== 32) throw new Error("Invalid NSAT signer file key in Keychain");
  return fileKey;
}

function promptSecret(): string {
  if (process.platform !== "darwin") {
    throw new Error("NSAT signer provisioning requires macOS Keychain");
  }

  const script = [
    "text returned of (display dialog \"Enter the NEW NSAT private key. It will be encrypted locally; never paste it into chat.\" default answer \"\" with hidden answer buttons {\"Cancel\", \"Save\"} default button \"Save\")",
  ].join("\n");
  const result = spawnSync("osascript", ["-e", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) {
    throw new Error("NSAT signer provisioning was cancelled");
  }

  const secret = String(result.stdout || "").trim().toUpperCase();
  if (!NSAT_SECRET_PATTERN.test(secret)) {
    throw new Error("Invalid NSAT private key format");
  }
  return secret;
}

export function provisionNsatSigner(params: {
  accountId: string;
  networkId: string;
}): { manifestPath: string; keychainService: string; accountId: string } {
  if (!/^G[A-Z2-7]{55}$/.test(params.accountId)) {
    throw new Error("A valid NSAT public account ID is required before provisioning a signer");
  }

  const secret = promptSecret();
  const fileKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", fileKey, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  try {
    fs.mkdirSync(getAutomatonDir(), { recursive: true, mode: 0o700 });
    storeFileKey(fileKey);
    const manifest: NsatSignerManifest = {
      version: 1,
      kind: "nsat-keychain-encrypted",
      accountId: params.accountId,
      networkId: params.networkId,
      keychainAccount: KEYCHAIN_ACCOUNT,
      keychainService: KEYCHAIN_SERVICE,
      iv: iv.toString("base64url"),
      authTag: authTag.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(manifestPath(), `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.chmodSync(manifestPath(), 0o600);
  } finally {
    fileKey.fill(0);
  }

  return {
    manifestPath: manifestPath(),
    keychainService: KEYCHAIN_SERVICE,
    accountId: params.accountId,
  };
}

export function loadNsatSignerSecret(): string {
  const raw = fs.readFileSync(manifestPath(), "utf8");
  const manifest = JSON.parse(raw) as NsatSignerManifest;
  if (manifest.version !== 1 || manifest.kind !== "nsat-keychain-encrypted") {
    throw new Error("Invalid NSAT signer manifest");
  }

  const fileKey = loadFileKey();
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      fileKey,
      Buffer.from(manifest.iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(manifest.authTag, "base64url"));
    const secret = Buffer.concat([
      decipher.update(Buffer.from(manifest.ciphertext, "base64url")),
      decipher.final(),
    ]).toString("utf8");
    if (!NSAT_SECRET_PATTERN.test(secret)) throw new Error("Invalid NSAT signer secret");
    return secret;
  } finally {
    fileKey.fill(0);
  }
}

export function nsatSignerStatus(): {
  configured: boolean;
  manifestPath: string;
  accountId?: string;
  networkId?: string;
  keychainService: string;
} {
  const file = manifestPath();
  if (!fs.existsSync(file)) {
    return { configured: false, manifestPath: file, keychainService: KEYCHAIN_SERVICE };
  }
  const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as NsatSignerManifest;
  try {
    loadFileKey().fill(0);
  } catch {
    return {
      configured: false,
      manifestPath: file,
      accountId: manifest.accountId,
      networkId: manifest.networkId,
      keychainService: KEYCHAIN_SERVICE,
    };
  }
  return {
    configured: true,
    manifestPath: file,
    accountId: manifest.accountId,
    networkId: manifest.networkId,
    keychainService: KEYCHAIN_SERVICE,
  };
}

