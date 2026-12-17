import { describe, expect, test } from 'bun:test';
import { extractRunningConfig, runningConfigTarget } from '../src/services/node-config.ts';

describe('extractRunningConfig', () => {
  test('strips console noise around the config body', () => {
    const transcript =
      'r1#terminal length 0\r\nr1#show running-config\r\nBuilding configuration...\r\n\r\n' +
      'Current configuration : 123 bytes\r\n!\r\nversion 15.2\r\nhostname r1\r\n!\r\nend\r\nr1#';
    expect(extractRunningConfig(transcript)).toBe(
      '!\nversion 15.2\nhostname r1\n!\nend\n',
    );
  });

  test('trims trailing prompts when the device omits end', () => {
    const transcript = 'show running-config\nBuilding configuration...\nhostname r2\n!\nr2#';
    expect(extractRunningConfig(transcript)).toBe('hostname r2\n!\n');
  });

  test('rejects output that is not an IOS running config', () => {
    expect(() => extractRunningConfig('Linux pc 6.1.0\npc:~$ ')).toThrow(
      /did not return an IOS running configuration/,
    );
  });
});

describe('runningConfigTarget', () => {
  test('maps supported emulators to their config file names', () => {
    expect(runningConfigTarget({ nodeType: 'iou', consoleType: 'telnet' })).toBe(
      'startup-config.cfg',
    );
    expect(runningConfigTarget({ nodeType: 'dynamips', consoleType: 'telnet' })).toBe(
      'startup-config',
    );
    expect(runningConfigTarget({ nodeType: 'qemu', consoleType: 'telnet' })).toBe(
      'running-config.txt',
    );
  });

  test('rejects nodes without a command console', () => {
    expect(() => runningConfigTarget({ nodeType: 'qemu', consoleType: 'vnc' })).toThrow(
      /telnet or serial console/,
    );
    expect(() => runningConfigTarget({ nodeType: 'docker', consoleType: 'telnet' })).toThrow(
      /supported on IOU, Dynamips, and serial QEMU/,
    );
  });
});
