import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getDeviceIdentity} from '../server/device-identity';
import {computeDeviceIdentity, readWindowsMachineId} from '../skills/x-roll-studio/scripts/device-identity.mjs';

test('Windows retries the same registry source after a temporary failure', async () => {
  const guid = '12345678-9ABC-DEF0-1234-56789ABCDEF0';
  let attempts = 0;
  const result = await readWindowsMachineId(async (file, args) => {
    assert.match(file, /reg\.exe$/i);
    assert.ok(args.includes('/reg:64'));
    if (++attempts === 1) throw new Error('timeout');
    return {stdout: '    MachineGuid    REG_SZ    ' + guid + '\r\n'};
  });
  assert.equal(result, guid);
  assert.equal(attempts, 2);
});

test('Windows fails locally instead of generating a fallback when registry access fails', async () => {
  await assert.rejects(readWindowsMachineId(async () => { throw new Error('denied'); }), /已暂停连接/);
  await assert.rejects(readWindowsMachineId(async () => ({stdout: 'MachineGuid REG_SZ invalid'})), /已暂停连接/);
});

test('editor and CLI resolve the same Windows fingerprint', {skip: process.platform !== 'win32'}, async () => {
  const editor = await getDeviceIdentity();
  assert.deepEqual(await computeDeviceIdentity(), editor);
  assert.equal(editor.fingerprint, editor.id.slice(0, 8));
});
