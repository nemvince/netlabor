import { describe, expect, test } from 'bun:test';
import { canonicalCidr } from '../src/services/networks.ts';

describe('canonicalCidr', () => {
  test('normalizes host bits to the network address', () => {
    expect(canonicalCidr('10.0.0.130/24')).toBe('10.0.0.0/24');
    expect(canonicalCidr('192.168.1.77/32')).toBe('192.168.1.77/32');
    expect(canonicalCidr('0.0.0.0/0')).toBe('0.0.0.0/0');
  });

  test('rejects malformed addresses and prefixes', () => {
    expect(() => canonicalCidr('10.0.0.1')).toThrow(/address\/prefix/);
    expect(() => canonicalCidr('10.0.0.300/24')).toThrow(/between 0 and 255/);
    expect(() => canonicalCidr('10.0.0.0/33')).toThrow(/between 0 and 32/);
  });
});
