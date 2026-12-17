import { describe, expect, test } from 'bun:test';
import {
  frequencyDropCount,
  kernelFilterCommands,
  netemArgs,
  relayRateCommands,
} from '../src/dataplane/link.ts';

describe('netemArgs', () => {
  test('empty filters produce no qdisc', () => {
    expect(netemArgs({})).toEqual([]);
  });

  test('all parameters compose into one tc netem arg list', () => {
    expect(
      netemArgs({ delayMs: 100, jitterMs: 20, lossPct: 0.5, corruptPct: 1, rateKbps: 2048 }),
    ).toEqual([
      'delay',
      '100ms',
      'jitter',
      '20ms',
      'loss',
      '0.5%',
      'corrupt',
      '1%',
      'rate',
      '2048kbit',
    ]);
  });

  test('jitter without delay is dropped (tc netem requirement)', () => {
    expect(netemArgs({ jitterMs: 20 })).toEqual([]);
    expect(netemArgs({ delayMs: 0, jitterMs: 20 })).toEqual([]);
  });

  test('loss-only links work', () => {
    expect(netemArgs({ lossPct: 10 })).toEqual(['loss', '10%']);
  });
});

describe('kernel filter commands', () => {
  test('applies bpf_drop and nth_drop on an interface', () => {
    expect(
      kernelFilterCommands('t1', {
        delayMs: 50,
        rateKbps: 512,
        frequencyDrop: 5,
        bpf: 'icmp',
      }),
    ).toEqual(['tc bpf_drop add t1 10 "icmp"', 'tc nth_drop t1 5']);
  });

  test('frequency -1 drops every packet and 0 disables', () => {
    expect(frequencyDropCount({ frequencyDrop: -1 })).toBe(1);
    expect(frequencyDropCount({ frequencyDrop: 0 })).toBeNull();
    expect(kernelFilterCommands('t1', {})).toEqual([]);
  });
});

describe('relay rate commands', () => {
  test('resets stale qdiscs and caps bandwidth when set', () => {
    expect(relayRateCommands('tr1', { rateKbps: 1000 })).toEqual([
      'tc reset tr1',
      'tc netem set tr1 rate 1000kbit',
    ]);
    expect(relayRateCommands('tr1', {})).toEqual(['tc reset tr1']);
  });
});
