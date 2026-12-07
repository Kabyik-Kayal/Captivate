import { describe, expect, it } from 'vitest';
import { chooseIp, escapeHtml, lobbyCardHtml, parseQrArgs, phoneUrl } from '../src/qr.js';
import { rankLanAddresses } from '../src/serve/cli.js';

describe('qr helpers', () => {
  it('builds the phone URL from an IP and port', () => {
    expect(phoneUrl('192.168.1.20', 8080)).toBe('http://192.168.1.20:8080/phone/');
    expect(phoneUrl('fe80::1', 9000)).toBe('http://[fe80::1]:9000/phone/');
  });

  it('chooses the first address and lists the rest, or honours --ip', () => {
    expect(chooseIp(['10.0.0.2', '192.168.1.5'])).toEqual({ ip: '10.0.0.2', alternatives: ['192.168.1.5'] });
    expect(chooseIp(['10.0.0.2'], '1.2.3.4')).toEqual({ ip: '1.2.3.4', alternatives: [] });
    expect(chooseIp([])).toBeUndefined();
  });

  it('parses arguments', () => {
    expect(parseQrArgs([])).toEqual({ port: 8080 });
    expect(parseQrArgs(['show.cue.txt', '--port', '9000', '--ip', '1.2.3.4', '--ssid', 'Hall', '-o', 'l.html'])).toEqual({
      show: 'show.cue.txt',
      port: 9000,
      ip: '1.2.3.4',
      ssid: 'Hall',
      out: 'l.html',
    });
    expect(typeof parseQrArgs(['--port', 'x'])).toBe('string');
    expect(typeof parseQrArgs(['--wat'])).toBe('string');
    expect(typeof parseQrArgs(['a', 'b'])).toBe('string');
  });

  it('escapes HTML', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('renders the lobby card with steps in order and escaped text', () => {
    const html = lobbyCardHtml({ url: 'http://10.0.0.2:8080/phone/', svg: '<svg id="qr"></svg>', ssid: 'Hall <5G>', showTitle: 'A & B' });
    expect(html).toContain('Live captions');
    expect(html).toContain('A &amp; B');
    expect(html).toContain('Hall &lt;5G&gt;');
    expect(html).not.toContain('Hall <5G>');
    expect(html).toContain('<svg id="qr"></svg>');
    const order = ['Join Wi-Fi', 'Turn mobile data', 'Scan the code or open', 'Tap to start'].map((s) => html.indexOf(s));
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).not.toMatch(/https?:\/\/(?!10\.0\.0\.2)/); // no external resources
  });

  it('omits the Wi-Fi step and title when not given', () => {
    const html = lobbyCardHtml({ url: 'http://10.0.0.2:8080/phone/', svg: '<svg></svg>' });
    expect(html).not.toContain('Join Wi-Fi');
    expect(html).not.toContain('<h2>');
    expect(html).toContain('Turn mobile data');
  });
});

describe('rankLanAddresses', () => {
  it('puts virtual adapters and link-local addresses after the real network', () => {
    const v4 = (address: string, internal = false) => ({ family: 'IPv4', internal, address });
    const ranked = rankLanAddresses({
      'vEthernet (WSL)': [v4('172.20.16.1')],
      'Ethernet 2': [v4('169.254.10.2')],
      'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)],
      VirtualBox: [v4('192.168.56.1')],
      'Wi-Fi': [v4('192.168.0.23'), { family: 'IPv6', internal: false, address: 'fe80::1' }],
    });
    expect(ranked).toEqual(['192.168.0.23', '172.20.16.1', '192.168.56.1', '169.254.10.2']);
  });
});
