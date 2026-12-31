import assert from "node:assert/strict";
import test from "node:test";
import { DeviceIdentityError, readWindowsMachineIdentity } from "./deviceIdentity.js";

const sample = "ABCDEF01-2345-6789-ABCD-EF0123456789";
const expected = "win32:abcdef01-2345-6789-abcd-ef0123456789";
const legacy = "    MachineGuid    REG_SZ    " + sample + "\r\n";
type Read = NonNullable<ReturnType<Parameters<typeof readWindowsMachineIdentity>[0]>>;

function unavailable(run: () => string) {
  assert.throws(run, (error: unknown) => error instanceof DeviceIdentityError &&
    error.code === "identity_machine_owner_unavailable" && !error.message.includes(sample));
}

test("Windows reads exactly the original 64-bit MachineGuid value without launching a child", () => {
  let calls = 0, children = 0;
  const native: Read = (key, subkey, name, flags, type, value, size) => {
    calls++;
    assert.equal(key, -2147483646);
    assert.equal(subkey, "SOFTWARE\\Microsoft\\Cryptography");
    assert.equal(name, "MachineGuid");
    assert.equal(flags, 0x10010002);
    assert.equal(size.readUInt32LE(), 74);
    assert.equal(value.length, 74);
    type.writeUInt32LE(1);
    size.writeUInt32LE(value.write(sample + "\0", "utf16le"));
    return 0;
  };
  const identity = readWindowsMachineIdentity(() => native, () => { children++; return legacy; });
  assert.equal(identity, expected);
  assert.equal(calls, 1);
  assert.equal(children, 0);
});

test("Windows rejects native failures and malformed identity values without invoking the compatibility query", () => {
  let children = 0;
  const fallback = () => { children++; return legacy; };
  unavailable(() => readWindowsMachineIdentity(() => { throw Error(sample); }, fallback));
  for (const { status = 0, kind = 1, bytes = 74, guid = sample, terminator = 0 } of [
    { status: 2 }, { status: 5 }, { status: 234 }, { kind: 2 }, { kind: 3 },
    { bytes: 0 }, { bytes: 72 }, { bytes: 73 }, { bytes: 76 }, { terminator: 65 },
    { guid: sample.replace("-", "\0") }, { guid: sample.replace("-", "0") },
    { guid: sample.replace("A", "Z") }, { guid: "" },
  ]) {
    const read: Read = (_key, _path, _name, _flags, type, value, size) => {
      type.writeUInt32LE(kind);
      value.write(guid, "utf16le");
      value.writeUInt16LE(terminator, 72);
      size.writeUInt32LE(bytes);
      return status;
    };
    unavailable(() => readWindowsMachineIdentity(() => read, fallback));
  }
  assert.equal(children, 0);
});

test("only an absent native reader uses the old query and its result must still be a complete REG_SZ GUID", () => {
  let calls = 0;
  assert.equal(readWindowsMachineIdentity(() => undefined, () => { calls++; return legacy; }), expected);
  assert.equal(calls, 1);
  for (const output of ["", legacy.replace("REG_SZ", "REG_BINARY"), legacy.replace(sample, sample + "x"),
    legacy.replace("MachineGuid", "Other"), legacy.replace(sample, sample.slice(1))]) {
    unavailable(() => readWindowsMachineIdentity(() => undefined, () => output));
  }
  unavailable(() => readWindowsMachineIdentity(() => undefined, () => { throw Error(sample); }));
});
