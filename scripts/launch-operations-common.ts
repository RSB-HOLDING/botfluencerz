import { constants } from "node:fs";
import { link, lstat, mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, resolve, join } from "node:path";
import { randomBytes } from "node:crypto";

export const LAUNCH_DUTY_ROLES = [
  "product_owner",
  "runtime_operations",
  "security_incident_commander",
  "community_support",
] as const;

export type LaunchDutyRole = (typeof LAUNCH_DUTY_ROLES)[number];
export type LaunchDutySlot = "primary" | "backup";

export type LaunchDutyMember = {
  operatorId: string;
  displayName: string;
  contactChannel: string;
};

export type LaunchDutyRoster = {
  schemaVersion: 1;
  effectiveAt: string;
  roles: Record<LaunchDutyRole, Record<LaunchDutySlot, LaunchDutyMember>>;
};

const OPERATOR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{2,95}$/;

export function expandUserPath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}

export async function readOwnerOnlyTextFile(
  rawPath: string,
  options: { maximumBytes?: number; label?: string } = {},
): Promise<{ path: string; text: string }> {
  const path = expandUserPath(rawPath);
  const maximumBytes = options.maximumBytes ?? 256 * 1024;
  const label = options.label ?? "private input";
  const metadata = await lstat(path).catch(() => null);
  if (!metadata || !metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`${label} must be an existing regular file (symlinks are refused)`);
  }
  if (metadata.size < 1 || metadata.size > maximumBytes) {
    throw new Error(`${label} must be between 1 and ${maximumBytes} bytes`);
  }
  const uid = process.getuid?.();
  if (typeof uid === "number" && metadata.uid !== uid) {
    throw new Error(`${label} must be owned by the current user`);
  }
  if ((metadata.mode & 0o077) !== 0) {
    throw new Error(`${label} must have mode 0600 or stricter`);
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const afterOpen = await handle.stat();
    if (
      !afterOpen.isFile()
      || afterOpen.dev !== metadata.dev
      || afterOpen.ino !== metadata.ino
      || afterOpen.size < 1
      || afterOpen.size > maximumBytes
    ) {
      throw new Error(`${label} changed while it was being opened`);
    }
    if (typeof uid === "number" && afterOpen.uid !== uid) {
      throw new Error(`${label} must be owned by the current user`);
    }
    if ((afterOpen.mode & 0o077) !== 0) {
      throw new Error(`${label} must have mode 0600 or stricter`);
    }
    return { path, text: await handle.readFile({ encoding: "utf8" }) };
  } finally {
    await handle.close();
  }
}

export async function readOwnerOnlyJsonFile(
  rawPath: string,
  options: { maximumBytes?: number; label?: string } = {},
): Promise<{ path: string; value: unknown }> {
  const result = await readOwnerOnlyTextFile(rawPath, options);
  try {
    return { path: result.path, value: JSON.parse(result.text) as unknown };
  } catch {
    throw new Error(`${options.label ?? "private input"} must contain valid JSON`);
  }
}

export async function atomicWriteOwnerOnlyFile(
  rawPath: string,
  contents: string,
): Promise<string> {
  const path = expandUserPath(rawPath);
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = join(
    directory,
    `.${basename(path)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(
      temporaryPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(contents, { encoding: "utf8" });
    await handle.sync();
    await handle.close();
    handle = null;
    await link(temporaryPath, path);
    await unlink(temporaryPath);
    return path;
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("output file already exists; refusing to overwrite");
    }
    throw error;
  }
}

export async function appendOwnerOnlyJsonLine(
  rawPath: string,
  value: unknown,
): Promise<string> {
  const path = expandUserPath(rawPath);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const line = `${JSON.stringify(value)}\n`;
  if (Buffer.byteLength(line, "utf8") > 64 * 1024) {
    throw new Error("ledger record exceeds the 64 KiB append limit");
  }
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const metadata = await handle.stat();
    const uid = process.getuid?.();
    if (!metadata.isFile() || (typeof uid === "number" && metadata.uid !== uid)) {
      throw new Error("ledger must be a regular file owned by the current user");
    }
    if ((metadata.mode & 0o077) !== 0) {
      throw new Error("ledger must have mode 0600 or stricter");
    }
    await handle.writeFile(line, { encoding: "utf8" });
    await handle.sync();
    return path;
  } finally {
    await handle.close();
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string, maximum = 160): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  const text = value.trim();
  if (!text || text.length > maximum || /[\r\n\t]/.test(text)) {
    throw new Error(`${label} must be a single line between 1 and ${maximum} characters`);
  }
  return text;
}

export function parseLaunchDutyRoster(value: unknown): LaunchDutyRoster {
  const root = record(value, "launch duty roster");
  if (root.schema_version !== 1) throw new Error("launch duty roster schema_version must be 1");
  const effectiveAt = requiredText(root.effective_at, "launch duty roster effective_at", 40);
  if (Number.isNaN(new Date(effectiveAt).getTime())) {
    throw new Error("launch duty roster effective_at must be an ISO timestamp");
  }
  const rolesInput = record(root.roles, "launch duty roster roles");
  const roles = {} as LaunchDutyRoster["roles"];

  for (const role of LAUNCH_DUTY_ROLES) {
    const assignment = record(rolesInput[role], `launch duty roster ${role}`);
    const parsed = {} as Record<LaunchDutySlot, LaunchDutyMember>;
    for (const slot of ["primary", "backup"] as const) {
      const member = record(assignment[slot], `launch duty roster ${role}.${slot}`);
      const operatorId = requiredText(
        member.operator_id,
        `launch duty roster ${role}.${slot}.operator_id`,
        96,
      );
      if (!OPERATOR_ID_PATTERN.test(operatorId)) {
        throw new Error(`launch duty roster ${role}.${slot}.operator_id has an invalid format`);
      }
      const displayName = requiredText(
        member.display_name,
        `launch duty roster ${role}.${slot}.display_name`,
        120,
      );
      const contactChannel = requiredText(
        member.contact_channel,
        `launch duty roster ${role}.${slot}.contact_channel`,
        160,
      );
      if ([operatorId, displayName, contactChannel].some((field) => /replace_with|placeholder/i.test(field))) {
        throw new Error(`launch duty roster ${role}.${slot} still contains a template placeholder`);
      }
      parsed[slot] = {
        operatorId,
        displayName,
        contactChannel,
      };
    }
    if (parsed.primary.operatorId === parsed.backup.operatorId) {
      throw new Error(`launch duty roster ${role} primary and backup must be different people`);
    }
    roles[role] = parsed;
  }

  return { schemaVersion: 1, effectiveAt, roles };
}

export async function loadLaunchDutyRoster(
  rawPath = process.env.BOTFLUENCERZ_LAUNCH_DUTY_ROSTER_PATH
    || join(homedir(), ".config", "botfluencerz", "launch-duty-roster.json"),
): Promise<LaunchDutyRoster> {
  const { value } = await readOwnerOnlyJsonFile(rawPath, {
    label: "launch duty roster",
    maximumBytes: 64 * 1024,
  });
  return parseLaunchDutyRoster(value);
}

export function findLaunchDutyMember(
  roster: LaunchDutyRoster,
  operatorId: string,
  allowedRoles: readonly LaunchDutyRole[] = LAUNCH_DUTY_ROLES,
): { role: LaunchDutyRole; slot: LaunchDutySlot; member: LaunchDutyMember } | null {
  for (const role of allowedRoles) {
    for (const slot of ["primary", "backup"] as const) {
      const member = roster.roles[role][slot];
      if (member.operatorId === operatorId) return { role, slot, member };
    }
  }
  return null;
}

export function safeIsoTimestamp(value: unknown, label: string): string {
  const text = requiredText(value, label, 40);
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error(`${label} must be an ISO timestamp`);
  return date.toISOString();
}
