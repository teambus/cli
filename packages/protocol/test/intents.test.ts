import { expect, test } from 'vitest';
import { intentSchema, isSameTicket, overlaps } from '../src/agent.js';

const pathsOf = (...paths: string[]) => intentSchema.safeParse({ goal: 'x', paths }).data?.paths;

test('a path is a file or folder inside the repository, however it was written', () => {
  expect(pathsOf('./src/pay/', 'src\\pay\\checkout.ts', 'src//pay', '././a', 'app/[id]/page.tsx', '.github', 'a file.md')).toEqual(['src/pay', 'src/pay/checkout.ts', 'src/pay', 'a', 'app/[id]/page.tsx', '.github', 'a file.md']);
  for (const path of ['/etc/passwd', 'C:\\work\\a.ts', 'c:/a', '../other', 'src/../../a', 'a/./b', '.', './', '/', '', 'src/*.ts', 'src/**', 'a?.ts', 'a\nb']) expect(pathsOf(path), JSON.stringify(path)).toBeUndefined();
});

test('the same file, or one inside the other, overlaps. A similar name does not', () => {
  for (const [one, other] of [['src/pay', 'src/pay'], ['src/pay', 'src/pay/checkout.ts'], ['src', 'src/pay/a/b.ts'], ['SRC/Pay.ts', 'src/pay.ts'], ['caf\u00e9.ts', 'cafe\u0301.ts']] as const) {
    expect(overlaps(one, other), `${one} ${other}`).toBe(true);
    expect(overlaps(other, one), `${other} ${one}`).toBe(true);
  }
  for (const [one, other] of [['src/pay', 'src/payments'], ['src/pay.ts', 'src/pay.test.ts'], ['src/pay', 'lib/src/pay'], ['a', 'b']] as const) expect(overlaps(one, other), `${one} ${other}`).toBe(false);
});

test('tickets are compared as a whole, and no ticket is not the same as no ticket', () => {
  expect(isSameTicket('PAY-1', ' pay-1 ')).toBe(true);
  expect(isSameTicket('PAY-1', 'PAY-10')).toBe(false);
  expect(isSameTicket(undefined, undefined)).toBe(false);
  expect(isSameTicket(null, '')).toBe(false);
});
