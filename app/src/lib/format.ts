export function shortAddress(address: string, size = 4): string {
  if (!address || address.length <= size * 2 + 3) return address;
  return `${address.slice(0, size + 1)}...${address.slice(-size)}`;
}

export function toHex(bytes: Uint8Array | number[] | undefined): string {
  if (!bytes) return '';
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function xlm(amount: bigint | number): string {
  const value = Number(amount) / 1e7;
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} XLM`;
}

export function dateTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function countdown(unixSeconds: number): string {
  const diff = unixSeconds - Math.floor(Date.now() / 1000);
  if (diff <= 0) return 'passed';
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const minutes = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(new Uint8Array(digest));
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/, '');
  if (clean.length !== 64 || /[^0-9a-fA-F]/.test(clean)) {
    throw new Error('Expected a 32-byte hex string (64 hex characters)');
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
