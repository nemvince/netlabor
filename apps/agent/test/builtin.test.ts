import { describe, expect, test } from 'bun:test';
import { parseCloudUdpEndpoint } from '../src/emulators/builtin.ts';

describe('parseCloudUdpEndpoint', () => {
  test('parses localPort:remoteHost:remotePort', () => {
    expect(parseCloudUdpEndpoint('5000:10.0.0.1:6000')).toEqual({
      localPort: 5000,
      remoteHost: '10.0.0.1',
      remotePort: 6000,
    });
  });

  test('remoteHost:remotePort reuses the port locally', () => {
    expect(parseCloudUdpEndpoint('10.0.0.1:5000')).toEqual({
      localPort: 5000,
      remoteHost: '10.0.0.1',
      remotePort: 5000,
    });
  });

  test('rejects malformed or out-of-range values', () => {
    expect(() => parseCloudUdpEndpoint('')).toThrow(/endpoint/);
    expect(() => parseCloudUdpEndpoint('10.0.0.1')).toThrow(/endpoint/);
    expect(() => parseCloudUdpEndpoint('0:10.0.0.1:5000')).toThrow(/local port/);
    expect(() => parseCloudUdpEndpoint('5000::5000')).toThrow(/remote host/);
    expect(() => parseCloudUdpEndpoint('5000:10.0.0.1:99999')).toThrow(/remote port/);
  });
});
